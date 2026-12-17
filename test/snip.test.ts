import { describe, expect, it } from 'vitest'
import {
  areaIn,
  attachText,
  cleanSnipRequest,
  compose,
  displayAt,
  fromCorners,
  nudge,
  ordered,
  piecesFor,
  pixelRects,
  snipGate,
  snipName,
  targetRect,
  toDesktop,
  toLocal,
  union,
  type SnipDisplay
} from '../src/shared/snip'
// @ts-expect-error: plain JavaScript beside sb.mjs, no types
import { parseSnipArgs } from '../resources/cli/snip.mjs'

/**
 * The desktop in the brief: a TV far left at 100%, a 4K main monitor at 150% (its points are
 * 2560×1440), a 1440p one at 100% to its right, and one above the main one. Windows lays out
 * pixels; points don't line up across scales, which is why everything here works in pixels.
 */
const DESK: SnipDisplay[] = [
  { id: 'main', label: 'Samsung', bounds: { x: 0, y: 0, w: 2560, h: 1440 }, scale: 1.5, px: { x: 0, y: 0, w: 3840, h: 2160 }, primary: true },
  { id: 'right', label: 'Right', bounds: { x: 2560, y: 0, w: 2560, h: 1440 }, scale: 1, px: { x: 3840, y: 0, w: 2560, h: 1440 } },
  { id: 'tv', label: 'TV', bounds: { x: -1920, y: 0, w: 1920, h: 1080 }, scale: 1, px: { x: -1920, y: 0, w: 1920, h: 1080 } },
  { id: 'top', label: 'Top', bounds: { x: 0, y: -1080, w: 1920, h: 1080 }, scale: 1, px: { x: 0, y: -1080, w: 1920, h: 1080 } }
]
const by = (id: string): SnipDisplay => DESK.find((d) => d.id === id)!

describe('screenshot geometry across monitors and scales', () => {
  it('numbers monitors left to right, negative coordinates first', () => {
    expect(ordered(DESK).map((d) => d.id)).toEqual(['tv', 'top', 'main', 'right'])
  })

  it('maps an overlay point to desktop pixels with that monitor’s own scale', () => {
    // 150%: a point is 1.5 pixels.
    expect(toDesktop(by('main'), { x: 100, y: 200 })).toEqual({ x: 150, y: 300 })
    expect(toDesktop(by('main'), { x: 2560, y: 1440 })).toEqual({ x: 3840, y: 2160 })
    // 100% and left of the main one: negative pixels.
    expect(toDesktop(by('tv'), { x: 0, y: 0 })).toEqual({ x: -1920, y: 0 })
    expect(toDesktop(by('tv'), { x: 1919, y: 10 })).toEqual({ x: -1, y: 10 })
    expect(toDesktop(by('top'), { x: 5, y: 5 })).toEqual({ x: 5, y: -1075 })
  })

  it('draws a selection back on each overlay in that overlay’s points', () => {
    const sel = { x: -100, y: 100, w: 400, h: 300 }
    // On the TV it runs off the right edge; on the main monitor it starts left of it.
    expect(toLocal(by('tv'), sel)).toEqual({ x: 1820, y: 100, w: 400, h: 300 })
    const m = toLocal(by('main'), sel)
    expect(m.x).toBeCloseTo(-66.667, 2)
    expect(m.y).toBeCloseTo(66.667, 2)
    expect(m.w).toBeCloseTo(266.667, 2)
    // And back again: what an overlay draws is where the pixels are.
    const corner = toDesktop(by('main'), { x: m.x + m.w, y: m.y + m.h })
    expect(corner.x).toBeCloseTo(300, 6)
    expect(corner.y).toBeCloseTo(400, 6)
  })

  it('makes a rectangle from a drag in any direction', () => {
    expect(fromCorners({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 40, h: 60 })
    expect(fromCorners({ x: -10.4, y: 0 }, { x: 10.6, y: 5 })).toEqual({ x: -10, y: 0, w: 21, h: 5 })
  })

  it('cuts a selection that spans a 100% and a 150% monitor from both pictures', () => {
    const sel = { x: -200, y: 1000, w: 500, h: 300 }
    const pieces = piecesFor(sel, DESK)
    expect(pieces).toEqual([
      { id: 'main', src: { x: 0, y: 1000, w: 300, h: 300 }, dx: 200, dy: 0 },
      // The TV is 1080 tall: only 80 rows of it.
      { id: 'tv', src: { x: 1720, y: 1000, w: 200, h: 80 }, dx: 0, dy: 0 }
    ])
  })

  it('puts the pieces together, leaving what no monitor covers empty', () => {
    const a = { data: new Uint8Array(2 * 2 * 4).fill(1), w: 2, h: 2 }
    const b = { data: new Uint8Array(2 * 2 * 4).fill(2), w: 2, h: 2 }
    const out = compose(
      [
        { piece: { id: 'a', src: { x: 0, y: 0, w: 2, h: 2 }, dx: 0, dy: 0 }, from: a },
        { piece: { id: 'b', src: { x: 1, y: 0, w: 1, h: 1 }, dx: 3, dy: 0 }, from: b }
      ],
      4,
      3
    )
    const px = (x: number, y: number): number => out.data[(y * 4 + x) * 4]!
    expect([px(0, 0), px(1, 1), px(2, 0), px(3, 0), px(3, 1), px(0, 2)]).toEqual([1, 1, 0, 2, 0, 0])
    // A piece that would run past either picture is clipped, never written outside.
    const clipped = compose([{ piece: { id: 'a', src: { x: 1, y: 1, w: 5, h: 5 }, dx: 0, dy: 0 }, from: a }], 2, 2)
    expect([...clipped.data.slice(0, 4)]).toEqual([1, 1, 1, 1])
    expect([...clipped.data.slice(4, 8)]).toEqual([0, 0, 0, 0])
  })

  it('finds the monitor under a point, or the nearest one in a gap', () => {
    expect(displayAt(DESK, { x: -5, y: 5 })?.id).toBe('tv')
    expect(displayAt(DESK, { x: 3840, y: 5 })?.id).toBe('right')
    // Below the TV (it's shorter than the main monitor): the TV is nearest.
    expect(displayAt(DESK, { x: -1800, y: 1500 })?.id).toBe('tv')
  })

  it('works out what each target covers', () => {
    const p = { x: 4000, y: 100 }
    expect(targetRect({ kind: 'here' }, DESK, p)).toEqual({ rect: by('right').px, ids: ['right'] })
    expect(targetRect({ kind: 'nth', n: 1 }, DESK, p)?.ids).toEqual(['tv'])
    expect(targetRect({ kind: 'nth', n: 3 }, DESK, p)?.ids).toEqual(['main'])
    expect(targetRect({ kind: 'nth', n: 9 }, DESK, p)).toBeNull()
    expect(targetRect({ kind: 'display', id: 'top' }, DESK, p)?.rect).toEqual(by('top').px)
    expect(targetRect({ kind: 'all' }, DESK, p)?.rect).toEqual({ x: -1920, y: -1080, w: 8320, h: 3240 })
    expect(union([])).toEqual({ x: 0, y: 0, w: 0, h: 0 })
  })

  it('reads --area in the target picture’s own pixels', () => {
    const all = union(DESK.map((d) => d.px))
    expect(areaIn(all, { x: 0, y: 0, w: 100, h: 100 })).toEqual({ x: -1920, y: -1080, w: 100, h: 100 })
    expect(areaIn(by('main').px, { x: 3740, y: 2060, w: 100, h: 100 })).toEqual({ x: 3740, y: 2060, w: 100, h: 100 })
    expect(areaIn(by('main').px, { x: 3741, y: 0, w: 100, h: 100 })).toBeNull()
  })

  it('lays out a Mac’s monitors at the largest scale', () => {
    const mac = pixelRects([
      { id: 'a', label: 'Built-in', bounds: { x: 0, y: 0, w: 1512, h: 982 }, scale: 2 },
      { id: 'b', label: 'External', bounds: { x: 1512, y: 0, w: 1920, h: 1080 }, scale: 1 }
    ])
    expect(mac.map((d) => d.px)).toEqual([
      { x: 0, y: 0, w: 3024, h: 1964 },
      { x: 3024, y: 0, w: 3840, h: 2160 }
    ])
  })

  it('moves and resizes with the keyboard, staying on the desktop', () => {
    const within = { x: -100, y: 0, w: 1000, h: 1000 }
    expect(nudge({ x: -100, y: 0, w: 10, h: 10 }, 'ArrowLeft', {}, within)).toEqual({ x: -100, y: 0, w: 10, h: 10 })
    expect(nudge({ x: 0, y: 0, w: 10, h: 10 }, 'ArrowRight', { ctrl: true }, within)).toEqual({ x: 10, y: 0, w: 10, h: 10 })
    expect(nudge({ x: 0, y: 0, w: 10, h: 10 }, 'ArrowDown', { shift: true }, within)).toEqual({ x: 0, y: 0, w: 10, h: 11 })
    expect(nudge({ x: 0, y: 0, w: 1, h: 1 }, 'ArrowLeft', { shift: true }, within)).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  })
})

describe('sb screenshot', () => {
  it('takes the screen with the pointer by default, saved in Pictures', () => {
    expect(parseSnipArgs([])).toEqual({ req: { target: { kind: 'here' }, delay: 0, include: false, area: undefined, copy: false, save: 'pictures' }, out: undefined, json: false })
  })

  it('reads every option', () => {
    const r = parseSnipArgs(['--monitor', '2', '--area=10,20,300,200', '--delay', '3', '--out', 'shots/a.png', '--copy', '--include-switchboard', '--json'])
    expect(r).toEqual({
      req: { target: { kind: 'nth', n: 2 }, delay: 3, include: true, area: { x: 10, y: 20, w: 300, h: 200 }, copy: true, save: 'temp' },
      out: 'shots/a.png',
      json: true
    })
    expect(parseSnipArgs(['--all']).req.target).toEqual({ kind: 'all' })
    expect(parseSnipArgs(['--select']).req.target).toEqual({ kind: 'area' })
    expect(parseSnipArgs(['--list'])).toEqual({ list: true, json: false })
    expect(parseSnipArgs(['--help'])).toEqual({ help: true })
  })

  it('says what’s wrong with bad arguments', () => {
    for (const bad of [
      ['--monitor', '0'],
      ['--monitor', 'x'],
      ['--monitor'],
      ['--all', '--monitor', '1'],
      ['--select', '--area', '0,0,1,1'],
      ['--area', '0,0,0,10'],
      ['--area', '1,2,3'],
      ['--area', '-1,0,5,5'],
      ['--delay', '61'],
      ['--delay', '-1'],
      ['--out', 'a.jpg'],
      ['--frobnicate']
    ])
      expect(parseSnipArgs(bad).error, bad.join(' ')).toMatch(/\w/)
  })

  it('needs the screen switch inside a line, and not in your own terminal', () => {
    expect(snipGate({ fromLine: true, desktopControl: false, remote: false })).toMatch(/Let agents see and use the screen/)
    expect(snipGate({ fromLine: true, desktopControl: true, remote: false })).toBeNull()
    expect(snipGate({ fromLine: false, desktopControl: false, remote: false })).toBeNull()
    // Never from another computer, whatever the switch says.
    expect(snipGate({ fromLine: false, desktopControl: true, remote: true })).toMatch(/computer itself/)
  })

  it('keeps only a sensible request from a message', () => {
    expect(cleanSnipRequest({ target: { kind: 'nth', n: 2 }, delay: 999, save: 'elsewhere', toast: true, area: { x: 1, y: 2, w: 3, h: 4 } })).toEqual({
      target: { kind: 'nth', n: 2 },
      delay: 60,
      include: false,
      area: { x: 1, y: 2, w: 3, h: 4 },
      copy: false,
      save: 'pictures',
      toast: false
    })
    expect(cleanSnipRequest({ target: { kind: 'file', path: 'C:\\x' } })).toBeNull()
    expect(cleanSnipRequest({ target: { kind: 'all' }, area: { x: 0, y: 0, w: 0, h: 5 } })).toBeNull()
    expect(cleanSnipRequest(null)).toBeNull()
  })
})

describe('attaching a screenshot to a line', () => {
  const file = 'C:\\Users\\me\\Pictures\\Switchboard\\screenshot-2026-12-17-140501.png'
  it('mentions it for agents that read @paths, with the WSL path inside WSL', () => {
    expect(attachText(file, { kind: 'claude', side: 'wsl' })).toBe('@/mnt/c/Users/me/Pictures/Switchboard/screenshot-2026-12-17-140501.png ')
    expect(attachText(file, { kind: 'gemini', side: 'local' })).toBe(`@${file} `)
    expect(attachText('C:\\Users\\Jo Doe\\a.png', { kind: 'claude' })).toBe('@"C:\\Users\\Jo Doe\\a.png" ')
  })
  it('pastes the bare path for Codex and terminals', () => {
    expect(attachText(file, { kind: 'codex', side: 'local' })).toBe(`${file} `)
    expect(attachText(file, { kind: 'shell' })).toBe(`${file} `)
  })
  it('names files so they sort and need no quotes', () => {
    expect(snipName(new Date(2026, 11, 7, 9, 5, 3))).toBe('screenshot-2026-12-07-090503.png')
    expect(snipName(new Date(2026, 11, 7, 9, 5, 3), 1)).toBe('screenshot-2026-12-07-090503-2.png')
  })
})
