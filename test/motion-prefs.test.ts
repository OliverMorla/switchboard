import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyMotion, MOTION_DEFAULTS, MOTION_GROUPS, motionAttrs, resolveMotion, systemReduced, watchSystemMotion, type MotionPrefs } from '../src/renderer/src/lib/motion'

const prefs = (p: Partial<MotionPrefs> = {}): MotionPrefs => ({ ...MOTION_DEFAULTS, ...p })

/** An element that remembers its attributes, like <html>. */
function fakeRoot() {
  const attrs = new Map<string, string>()
  return { attrs, setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k) }
}

describe('motion preferences', () => {
  it('animates everything by default', () => {
    const m = resolveMotion(MOTION_DEFAULTS, false)
    expect(m.all).toBe(true)
    expect(m.heldBySystem).toBe(false)
    expect(Object.values(m.groups).every(Boolean)).toBe(true)
    expect(Object.keys(m.groups).sort()).toEqual(MOTION_GROUPS.map((g) => g.id).sort())
  })

  it('turns everything off when the system asks for reduced motion', () => {
    const m = resolveMotion(MOTION_DEFAULTS, true)
    expect(m.all).toBe(false)
    expect(m.reduced).toBe(true)
    expect(m.heldBySystem).toBe(true)
    expect(Object.values(m.groups).some(Boolean)).toBe(false)
  })

  it('lets the user override the system setting', () => {
    const m = resolveMotion(prefs({ motionSystem: false }), true)
    expect(m.all).toBe(true)
    expect(m.heldBySystem).toBe(false)
    expect(m.groups.overlays).toBe(true)
    // …and the per-group switches still apply.
    expect(resolveMotion(prefs({ motionSystem: false, motionTooltips: false }), true).groups.tooltips).toBe(false)
  })

  it('the master switch stops every group, and isn’t blamed on the system', () => {
    const m = resolveMotion(prefs({ motion: false }), true)
    expect(m.all).toBe(false)
    expect(m.heldBySystem).toBe(false)
    expect(Object.values(m.groups).some(Boolean)).toBe(false)
  })

  it('a group switch stops only that group', () => {
    const m = resolveMotion(prefs({ motionLists: false }), false)
    expect(m.all).toBe(true)
    expect(m.groups).toEqual({ overlays: true, tooltips: true, lists: false, panels: true, screen: true })
  })

  it('says it on <html>: data-motion, and one attribute per group that is off', () => {
    expect(motionAttrs(resolveMotion(MOTION_DEFAULTS, false))).toEqual({
      'data-motion': 'on',
      'data-motion-overlays': undefined,
      'data-motion-tooltips': undefined,
      'data-motion-lists': undefined,
      'data-motion-panels': undefined,
      'data-motion-screen': undefined
    })
    const off = motionAttrs(resolveMotion(prefs({ motionScreen: false, motionOverlays: false }), false))
    expect(off['data-motion']).toBe('on')
    expect(off['data-motion-screen']).toBe('off')
    expect(off['data-motion-overlays']).toBe('off')
    expect(off['data-motion-lists']).toBeUndefined()
    const reduced = motionAttrs(resolveMotion(MOTION_DEFAULTS, true))
    expect(reduced['data-motion']).toBe('off')
    expect(MOTION_GROUPS.every((g) => reduced[`data-motion-${g.id}`] === 'off')).toBe(true)
  })

  it('applies to an element and takes attributes away again', () => {
    const root = fakeRoot()
    applyMotion(prefs({ motionPanels: false }), false, root)
    expect(root.attrs.get('data-motion')).toBe('on')
    expect(root.attrs.get('data-motion-panels')).toBe('off')
    applyMotion(prefs(), false, root)
    expect(root.attrs.has('data-motion-panels')).toBe(false)
    applyMotion(prefs(), true, root)
    expect(root.attrs.get('data-motion')).toBe('off')
    expect(root.attrs.get('data-motion-tooltips')).toBe('off')
  })

  it('reads and follows the system setting', () => {
    const listeners = new Set<() => void>()
    const q = { matches: true, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) }
    vi.stubGlobal('matchMedia', (query: string) => (query === '(prefers-reduced-motion: reduce)' ? q : { matches: false }))
    expect(systemReduced()).toBe(true)
    const cb = vi.fn()
    const stop = watchSystemMotion(cb)
    for (const f of listeners) f()
    expect(cb).toHaveBeenCalledTimes(1)
    stop()
    expect(listeners.size).toBe(0)
    vi.unstubAllGlobals()
  })

  it('without matchMedia (a test, an old browser) nothing is reduced', () => {
    expect(systemReduced()).toBe(false)
    expect(watchSystemMotion(() => {})).toBeTypeOf('function')
  })
})

describe('motion preferences are kept like the other interface preferences', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  async function boot(stored: Record<string, string>) {
    const data = new Map(Object.entries(stored))
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) }
    const root = { ...fakeRoot(), dataset: {}, style: {}, classList: { toggle: () => {} } }
    const on = { addEventListener: () => {}, removeEventListener: () => {} }
    const win = { ...on, matchMedia: () => ({ matches: false, ...on }), localStorage: store, sessionStorage: store, document: { ...on, hidden: false, hasFocus: () => true, documentElement: root }, location: { hash: '', search: '', pathname: '/', hostname: 'pc' } }
    for (const [k, v] of Object.entries({ ...win, window: win })) vi.stubGlobal(k, v)
    const { useStore, setUi } = await import('../src/renderer/src/lib/store')
    return { useStore, setUi, data, root }
  }

  it('starts with every animation on', async () => {
    const { useStore } = await boot({})
    const ui = useStore.getState().ui
    expect(ui.motion && ui.motionSystem && ui.motionOverlays && ui.motionTooltips && ui.motionLists && ui.motionPanels && ui.motionScreen).toBe(true)
  })

  it('saves a change, says it on <html>, and loads it back', async () => {
    const first = await boot({})
    first.setUi({ motionLists: false })
    expect(JSON.parse(first.data.get('sb.ui')!).motionLists).toBe(false)
    expect(first.root.attrs.get('data-motion-lists')).toBe('off')
    expect(first.root.attrs.get('data-motion')).toBe('on')
    const saved = first.data.get('sb.ui')!
    vi.unstubAllGlobals()
    vi.resetModules()
    const again = await boot({ 'sb.ui': saved })
    expect(again.useStore.getState().ui.motionLists).toBe(false)
    expect(again.useStore.getState().ui.motionOverlays).toBe(true)
  })

  it('an older device’s “animations off” still holds, with the new switches at their defaults', async () => {
    const { useStore } = await boot({ 'sb.ui': JSON.stringify({ motion: false, lampMotion: false }) })
    const ui = useStore.getState().ui
    expect(ui.motion).toBe(false)
    expect(ui.motionSystem).toBe(true)
    expect(ui.motionTooltips).toBe(true)
    expect(resolveMotion(ui, false).all).toBe(false)
  })
})
