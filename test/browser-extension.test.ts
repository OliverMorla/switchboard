// The extension's service worker, run against a fake `chrome`: what it does when Chrome refuses the
// debugger on a tab because another extension has a frame in the page (a shopping, password or
// wallet helper), and that it still uses the debugger where Chrome allows it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { debuggerBlocked } from '../resources/browser-extension/lib/proto.js'

const REFUSED = 'Cannot access a chrome-extension:// URL of different extension'
// A 1×1 PNG, enough for the width and height the extension reads from its header.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

type Msg = Record<string, any>
const ev = () => {
  const fns: ((...a: any[]) => unknown)[] = []
  return { addListener: (f: (...a: any[]) => unknown) => fns.push(f), removeListener: (f: (...a: any[]) => unknown) => fns.splice(fns.indexOf(f), 1), fns }
}

interface Rig {
  sock: { sent: Msg[]; receive(m: Msg): void }
  call(tool: string, args?: Msg): Promise<Msg>
  page: Record<string, ReturnType<typeof vi.fn>>
  cdp: string[]
  dbg: { attach: ReturnType<typeof vi.fn>; sendCommand: ReturnType<typeof vi.fn> }
  win: { state: string }
  tabs: Map<number, Msg>
  capture: ReturnType<typeof vi.fn>
}

async function load(o: { attach?: () => Promise<void>; send?: (method: string) => Promise<unknown> } = {}): Promise<Rig> {
  vi.resetModules()
  const store: Msg = { port: 47317, browserId: 'b1', token: 'tok' }
  const sessionStore: Msg = {}
  const tabs = new Map<number, Msg>()
  let next = 100
  const win = { state: 'minimized' }
  const cdp: string[] = []
  const dbg = {
    attach: vi.fn(o.attach ?? (async () => {})),
    sendCommand: vi.fn(async (_t: unknown, method: string) => {
      cdp.push(method)
      if (o.send) return o.send(method)
      if (method === 'Page.getLayoutMetrics') return { cssLayoutViewport: { clientWidth: 1, clientHeight: 1 }, cssVisualViewport: { clientWidth: 1, clientHeight: 1, pageX: 0, pageY: 0 } }
      if (method === 'Page.captureScreenshot') return { data: PNG }
      return {}
    }),
    detach: vi.fn(async () => {}),
    onDetach: ev()
  }
  const capture = vi.fn(async () => `data:image/png;base64,${PNG}`)
  const g = globalThis as Msg
  g.chrome = {
    runtime: { id: 'ext', getManifest: () => ({ version: '0.1.0' }), getURL: (p = '') => `chrome-extension://ext/${p}`, onMessage: ev(), onStartup: ev(), onInstalled: ev(), sendMessage: vi.fn() },
    storage: {
      local: { get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])), set: async (v: Msg) => Object.assign(store, v), remove: async () => {} },
      session: { get: async () => ({ ...sessionStore }), set: async (v: Msg) => Object.assign(sessionStore, v) }
    },
    alarms: { create: () => {}, onAlarm: ev() },
    action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    commands: { onCommand: ev() },
    windows: { get: async (id: number) => ({ id, state: win.state, incognito: false }), getLastFocused: async () => ({ id: 1, incognito: false }), create: async () => ({ id: 1 }), update: async () => {} },
    tabs: {
      get: async (id: number) => {
        const t = tabs.get(id)
        if (!t) throw new Error(`No tab with id: ${id}.`)
        return { ...t }
      },
      create: async (p: Msg) => {
        const t = { id: next++, url: p.url, title: '', status: 'complete', active: !!p.active, windowId: p.windowId, groupId: -1 }
        tabs.set(t.id, t)
        return { ...t }
      },
      update: async (id: number, p: Msg) => {
        const t = tabs.get(id)!
        if (p.url) Object.assign(t, { url: p.url, title: 'Webshop' })
        if (p.active) t.active = true
        return { ...t }
      },
      query: async (q: Msg) => [...tabs.values()].filter((t) => (q.active === undefined || t.active === q.active) && (q.windowId === undefined || t.windowId === q.windowId)),
      group: async () => 7,
      remove: async (id: number) => tabs.delete(id),
      captureVisibleTab: capture,
      onUpdated: ev(),
      onRemoved: ev(),
      onCreated: ev()
    },
    tabGroups: { get: async (id: number) => (id === 7 ? { id: 7, windowId: 1 } : Promise.reject(new Error('No group'))), update: async () => {} },
    scripting: { executeScript: async (p: Msg) => (p.files ? [{}] : [{ result: await p.func(...(p.args ?? [])) }]) },
    debugger: dbg
  }
  // What the page scripts answer (page.js and indicator.js run in the page; here they are stand-ins).
  const page = {
    snapshot: vi.fn(() => ({ tree: '- button "Add to cart" [ref_5]', truncated: false, count: 1 })),
    text: vi.fn(() => ({ text: 'Webshop', truncated: false })),
    locate: vi.fn(() => ({ ok: true, x: 40, y: 80, label: 'button “Add to cart”', covered: '' })),
    focus: vi.fn(() => ({ ok: true })),
    armLinks: vi.fn(() => true),
    domClick: vi.fn(() => ({ ok: true })),
    domType: vi.fn(() => ({ ok: true })),
    domKey: vi.fn(() => ({ ok: true })),
    scrollInfo: vi.fn(() => ({ y: 0, height: 2000, canScroll: true })),
    scrollBy: vi.fn(() => true),
    ratio: vi.fn(() => 1)
  }
  g.__sbPage = page
  g.__sbIndicator = { show: vi.fn(), hide: vi.fn(), ghost: vi.fn() }
  let ws: Msg | undefined
  g.WebSocket = class {
    static CONNECTING = 0
    static OPEN = 1
    readyState = 0
    sent: Msg[] = []
    onopen?: () => void
    onmessage?: (e: { data: string }) => void
    onclose?: (e: { code: number }) => void
    constructor() {
      ws = this as unknown as Msg
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()
      }, 0)
    }
    send(s: string): void {
      this.sent.push(JSON.parse(s))
    }
    close(): void {}
  }
  await import('../resources/browser-extension/background.js')
  for (let i = 0; i < 100 && !ws?.sent.length; i++) await new Promise((r) => setTimeout(r, 5))
  const sock = { sent: ws!.sent as Msg[], receive: (m: Msg) => ws!.onmessage({ data: JSON.stringify(m) }) }
  let id = 0
  const call = async (tool: string, args: Msg = {}): Promise<Msg> => {
    const n = ++id
    sock.receive({ t: 'call', id: n, tool, args, allow: ['https://shop.example'], session: { id: 'L1', name: 'codex', color: '#3b82f6' } })
    for (let i = 0; i < 400; i++) {
      const r = sock.sent.find((m) => m.t === 'result' && m.id === n)
      if (r) return r
      await new Promise((res) => setTimeout(res, 5))
    }
    throw new Error(`no result for ${tool}`)
  }
  return { sock, call, page, cdp, dbg, win, tabs, capture }
}

beforeEach(() => vi.useRealTimers())
afterEach(() => {
  const g = globalThis as Msg
  delete g.chrome
  delete g.__sbPage
  delete g.__sbIndicator
})

describe('when another extension’s frame keeps the debugger out', () => {
  it('still navigates, reads, clicks, types, presses keys and scrolls, through page scripts', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error(REFUSED)) })
    expect(r.sock.sent[0]).toMatchObject({ t: 'hello' })
    const nav = await r.call('navigate', { url: 'https://shop.example/' })
    expect(nav).toMatchObject({ ok: true, data: { url: 'https://shop.example/', title: 'Webshop' } })
    const snap = await r.call('snapshot')
    expect(snap).toMatchObject({ ok: true, data: { tree: '- button "Add to cart" [ref_5]' } })
    expect((await r.call('text')).ok).toBe(true)
    // Reading never needed the debugger.
    expect(r.dbg.attach).not.toHaveBeenCalled()

    const click = await r.call('click', { ref: 'ref_5' })
    expect(click.ok).toBe(true)
    expect(click.data.note).toMatch(/Another extension has a frame in this page/)
    expect(r.page.domClick).toHaveBeenCalledWith('ref_5', 40, 80, 'left', false)

    const type = await r.call('type', { ref: 'ref_9', text: 'kettle', submit: true, clear: true })
    expect(type.ok).toBe(true)
    expect(r.page.domType).toHaveBeenCalledWith('ref_9', 'kettle', true)
    expect(r.page.domKey).toHaveBeenCalledWith(expect.objectContaining({ key: 'Enter' }), 0)

    expect((await r.call('press_key', { key: 'a', mods: ['ctrl'] })).ok).toBe(true)
    expect(r.page.domKey).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'a', code: 'KeyA' }), 2)

    expect((await r.call('scroll', { amount: 3 })).ok).toBe(true)
    expect(r.page.scrollBy).toHaveBeenCalledWith(null, 300)

    // Nothing went through the DevTools protocol.
    expect(r.cdp).toEqual([])
  })

  it('takes a screenshot only of a tab on screen, and says what to use instead when it is in the background', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error(REFUSED)) })
    await r.call('navigate', { url: 'https://shop.example/' })
    const hidden = await r.call('screenshot')
    expect(hidden).toMatchObject({ ok: false, error: { code: 'debugger_blocked' } })
    expect(hidden.error.message).toMatch(/switchboard_browser_snapshot/)
    expect(r.capture).not.toHaveBeenCalled()
    // Brought forward by the person, it can be pictured.
    for (const t of r.tabs.values()) t.active = true
    r.win.state = 'normal'
    const shown = await r.call('screenshot')
    expect(shown).toMatchObject({ ok: true, data: { width: 1, height: 1 } })
    expect(r.capture).toHaveBeenCalledTimes(1)
  })

  it('falls back when Chrome drops the debugger in the middle (such a frame loaded later)', async () => {
    const r = await load({
      send: async (method) => {
        if (method.startsWith('Input.')) throw new Error('Debugger is not attached to the tab with id: 100.')
        return {}
      }
    })
    await r.call('navigate', { url: 'https://shop.example/' })
    const click = await r.call('click', { ref: 'ref_5' })
    expect(click.ok).toBe(true)
    expect(r.cdp).toContain('Input.dispatchMouseEvent')
    expect(r.page.domClick).toHaveBeenCalledTimes(1)
  })

  it('still refuses other debugger errors instead of hiding them', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error('Cannot attach to this target.')) })
    await r.call('navigate', { url: 'https://shop.example/' })
    const click = await r.call('click', { ref: 'ref_5' })
    expect(click).toMatchObject({ ok: false, error: { code: 'failed' } })
    expect(click.error.message).toMatch(/Cannot attach to this target/)
    expect(r.page.domClick).not.toHaveBeenCalled()
  })
})

describe('where Chrome allows the debugger', () => {
  it('uses real input through it, with focus emulation, and no page-script events', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const click = await r.call('click', { ref: 'ref_5' })
    expect(click.ok).toBe(true)
    expect(click.data.note ?? '').not.toMatch(/page script/)
    expect(r.cdp).toEqual(expect.arrayContaining(['Emulation.setFocusEmulationEnabled', 'Input.dispatchMouseEvent']))
    expect(r.page.domClick).not.toHaveBeenCalled()
    await r.call('type', { ref: 'ref_9', text: 'kettle' })
    expect(r.cdp).toContain('Input.insertText')
    expect(r.page.domType).not.toHaveBeenCalled()
  })
})

describe('recognising the refusal', () => {
  it('knows Chrome’s messages for it, and nothing else', () => {
    expect(debuggerBlocked(REFUSED)).toBe(true)
    expect(debuggerBlocked('Debugger is not attached to the tab with id: 12.')).toBe(true)
    expect(debuggerBlocked('Detached while handling command.')).toBe(true)
    expect(debuggerBlocked('Another debugger is already attached to the tab with id: 12.')).toBe(false)
    expect(debuggerBlocked('No tab with id: 12.')).toBe(false)
    expect(debuggerBlocked(undefined)).toBe(false)
  })
})
