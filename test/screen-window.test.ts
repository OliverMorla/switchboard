import { describe, expect, it } from 'vitest'
import { cleanHubId, cleanSavedBounds, cleanScreenWindowOpen, homeMonitor, isTvLabel, monitorOf, placeScreenWindow, type Monitor } from '../src/shared/screen-window'

// The desktop as it is: the TV far left, two monitors, the Samsung primary at 0,0.
const mon = (label: string, x: number, y: number, width: number, height: number, primary = false): Monitor => ({ label, primary, bounds: { x, y, width, height }, workArea: { x, y, width, height: height - 48 } })
const TV = mon('HISENSE', -5760, 0, 3840, 2160)
const AOC = mon('AOC 24G1WG4', -1920, 1, 1920, 1080)
const SAM = mon('Odyssey G50SF', 0, 0, 2560, 1440, true)
const AUS = mon('VG259QM', 2560, 0, 1920, 1080)
const DESK = [TV, AOC, SAM, AUS]

describe('the TV', () => {
  it('is found by its name, not its place', () => {
    expect(isTvLabel('HISENSE')).toBe(true)
    expect(isTvLabel('Hisense 55U8')).toBe(true)
    expect(isTvLabel('HEC 4K')).toBe(true)
    expect(isTvLabel('LG TV SSCR2')).toBe(true)
    for (const l of ['Odyssey G50SF', 'AOC 24G1WG4', 'VG259QM', 'Generic PnP Monitor', 'DELL U2720Q', 'Built-in Retina Display', 'Hectic 27']) expect(isTvLabel(l)).toBe(false)
  })
  it('is never the home monitor, even when it is the primary one', () => {
    expect(homeMonitor(DESK)).toBe(SAM)
    const tvPrimary = [{ ...TV, primary: true }, { ...SAM, primary: false }, AUS]
    expect(homeMonitor(tvPrimary)!.label).toBe('Odyssey G50SF')
    // With nothing else plugged in there's nowhere else to go.
    expect(homeMonitor([TV])).toBe(TV)
    expect(homeMonitor([])).toBeNull()
  })
})

describe('where the screen window opens', () => {
  it('restores the last bounds on an ordinary monitor', () => {
    expect(placeScreenWindow({ x: 2700, y: 40, width: 1600, height: 900 }, DESK)).toEqual({ x: 2700, y: 40, width: 1600, height: 900, maximized: false })
    expect(placeScreenWindow({ x: -1800, y: 50, width: 1200, height: 700, maximized: true }, DESK)).toEqual({ x: -1800, y: 50, width: 1200, height: 700, maximized: true })
  })

  it('never opens on the TV: saved bounds there go to the primary monitor, with the same size', () => {
    const p = placeScreenWindow({ x: -5000, y: 100, width: 1600, height: 900 }, DESK)
    expect(monitorOf(p, DESK)).toBe(SAM)
    expect(p).toEqual({ x: 480, y: 246, width: 1600, height: 900, maximized: false })
  })

  it('a window mostly on the TV counts as on the TV, even with a corner on another monitor', () => {
    const p = placeScreenWindow({ x: -2600, y: 0, width: 1000, height: 800 }, DESK)
    expect(monitorOf(p, DESK)).toBe(SAM)
  })

  it('keeps a maximized window maximized, but on the primary monitor, when it was on the TV', () => {
    const p = placeScreenWindow({ x: -5760, y: 0, width: 3840, height: 2112, maximized: true }, DESK)
    expect(monitorOf(p, DESK)).toBe(SAM)
    expect(p.maximized).toBe(true)
    expect(p.width).toBeLessThanOrEqual(2560)
  })

  it('the TV as primary: still not there', () => {
    const desk = [{ ...TV, primary: true }, AOC, { ...SAM, primary: false }]
    expect(monitorOf(placeScreenWindow(null, desk), desk)).not.toBe(desk[0])
    expect(monitorOf(placeScreenWindow({ x: -5000, y: 10, width: 1280, height: 800 }, desk), desk)!.label).not.toBe('HISENSE')
  })

  it('a monitor that was unplugged: back to the primary one', () => {
    const p = placeScreenWindow({ x: 9000, y: 0, width: 1280, height: 800 }, DESK)
    expect(monitorOf(p, DESK)).toBe(SAM)
  })

  it('the first time: centred on the primary monitor at the default size', () => {
    expect(placeScreenWindow(undefined, DESK)).toEqual({ x: 640, y: 296, width: 1280, height: 800, maximized: false })
  })

  it('pulls a window hanging off its monitor back inside, so the title bar can be reached', () => {
    const p = placeScreenWindow({ x: 1800, y: -300, width: 1280, height: 800 }, DESK)
    expect(p).toEqual({ x: 1280, y: 0, width: 1280, height: 800, maximized: false })
  })

  it('shrinks to fit a smaller monitor', () => {
    const small = [mon('Laptop', 0, 0, 1366, 768, true)]
    const p = placeScreenWindow(undefined, small)
    expect(p.width).toBeLessThanOrEqual(1366 * 0.9 + 1)
    expect(p.height).toBeLessThanOrEqual((768 - 48) * 0.9 + 1)
  })

  it('treats nonsense saved bounds as none', () => {
    for (const bad of [null, 'x', { x: 'a', y: 0, width: 800, height: 600 }, { x: 0, y: 0, width: 10, height: 600 }, { x: Infinity, y: 0, width: 800, height: 600 }, { x: 0, y: 0, width: 800 }]) expect(cleanSavedBounds(bad)).toBeNull()
    expect(placeScreenWindow({ x: NaN, y: 0, width: 800, height: 600 } as never, DESK)).toEqual(placeScreenWindow(undefined, DESK))
  })

  it('no monitors at all (headless): a default window', () => {
    expect(placeScreenWindow(null, [])).toEqual({ x: 0, y: 0, width: 1280, height: 800, maximized: false })
  })
})

describe('what a page may ask for', () => {
  it('a saved hub, never this computer itself', () => {
    expect(cleanHubId('hub-m3x9q')).toBe('hub-m3x9q')
    for (const bad of ['local', 'origin', '', 'a'.repeat(65), '../x', 'hub id', 1, null, {}]) expect(cleanHubId(bad)).toBeNull()
  })

  it('cleans the open request', () => {
    expect(cleanScreenWindowOpen({ hub: 'hub-1', name: '  Rig  ', person: 'ab12cd34ef', ticket: 'Zm9v_YmFy-123' })).toEqual({ hub: 'hub-1', name: 'Rig', person: 'ab12cd34ef', ticket: 'Zm9v_YmFy-123' })
    expect(cleanScreenWindowOpen({ hub: 'hub-1' })).toEqual({ hub: 'hub-1', name: 'Remote computer' })
    // Control characters out of the title, a long name cut, odd sign-in values dropped.
    expect(cleanScreenWindowOpen({ hub: 'hub-1', name: 'Rig\n\u0007evil' + 'x'.repeat(100), person: '../../x', ticket: 'a b' })).toEqual({ hub: 'hub-1', name: ('Rigevil' + 'x'.repeat(100)).slice(0, 60) })
    expect(cleanScreenWindowOpen({ hub: 'hub-1', ticket: 'x'.repeat(513) })).toEqual({ hub: 'hub-1', name: 'Remote computer' })
    for (const bad of [null, undefined, 'hub-1', 42, [], { hub: 'local' }, { name: 'x' }, { hub: { toString: () => 'hub-1' } }]) expect(cleanScreenWindowOpen(bad)).toBeNull()
  })
})
