import { describe, expect, it } from 'vitest'
import { codeOfKeyName, isVirtRect, toHostEvents, toVirtual, virtualRects, type HostPointer } from '../src/shared/host-input'

const ptr = (o: Partial<HostPointer> = {}): HostPointer => ({ rect: { x: 0, y: 0, w: 1, h: 1 }, at: { x: 0.5, y: 0.5 }, px: { w: 2560, h: 1600 }, ...o })

describe('Switchboard Host input', () => {
  it('places the shared monitor on the virtual screen', () => {
    // Two 1920×1080 monitors side by side, the second one shared.
    const [a, b] = virtualRects([
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 1920, height: 1080 }
    ])
    expect(a).toEqual({ x: 0, y: 0, w: 0.5, h: 1 })
    expect(b).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 })
    // The middle of the second monitor is three quarters across the virtual screen.
    expect(toVirtual(b!, 0.5, 0.5)).toEqual({ x: 0.75, y: 0.5 })
    // A monitor left of the primary one (negative x) and a taller one: measured from the far corner.
    const [l, p] = virtualRects([
      { x: -2560, y: 0, width: 2560, height: 1440 },
      { x: 0, y: -360, width: 3840, height: 2160 }
    ])
    expect(l).toEqual({ x: 0, y: 0.166667, w: 0.4, h: 0.666667 })
    expect(p).toEqual({ x: 0.4, y: 0, w: 0.6, h: 1 })
    expect(virtualRects([])).toEqual([])
  })

  it('turns pointer moves into absolute spots, relative ones included, never off the screen', () => {
    const p = ptr({ rect: { x: 0.5, y: 0, w: 0.5, h: 1 } })
    expect(toHostEvents({ k: 'to', x: 0, y: 1 }, p)).toEqual([{ k: 'move', x: 0.5, y: 1 }])
    expect(p.at).toEqual({ x: 0, y: 1 })
    // Captured mouse: 256 px right on a 2560 px monitor is a tenth of it.
    expect(toHostEvents({ k: 'move', dx: 256, dy: -160 }, p)).toEqual([{ k: 'move', x: 0.55, y: 0.9 }])
    expect(toHostEvents({ k: 'to', x: 7, y: -3 }, p)).toEqual([{ k: 'move', x: 1, y: 0 }])
    expect(toHostEvents({ k: 'to', x: Number.NaN, y: 0.5 }, p)).toEqual([{ k: 'move', x: 0.5, y: 0.5 }])
  })

  it('maps buttons, clicks and the wheel the way the computer’s own input does', () => {
    const p = ptr()
    expect(toHostEvents({ k: 'button', b: 'right', down: true }, p)).toEqual([{ k: 'down', b: 2 }])
    expect(toHostEvents({ k: 'button', b: 'middle', down: false }, p)).toEqual([{ k: 'up', b: 1 }])
    // Host has no X buttons.
    expect(toHostEvents({ k: 'button', b: 'back', down: true }, p)).toEqual([])
    expect(toHostEvents({ k: 'click', b: 'left', double: true }, p)).toEqual([
      { k: 'down', b: 0 },
      { k: 'up', b: 0 },
      { k: 'down', b: 0 },
      { k: 'up', b: 0 }
    ])
    // A third of a notch is 40 of 120; down is positive, as in input.ts.
    expect(toHostEvents({ k: 'scroll', dy: 3, dx: -1.5 }, p)).toEqual([{ k: 'wheel', dy: 120, dx: -60 }])
    expect(toHostEvents({ k: 'scroll', dy: 0 }, p)).toEqual([])
    expect(toHostEvents({ k: 'scroll', dy: 1e9 }, p)).toEqual([{ k: 'wheel', dy: 2000, dx: 0 }])
  })

  it('sends keys as scancodes, shortcuts wrapped in their modifiers', () => {
    const p = ptr()
    expect(toHostEvents({ k: 'kb', sc: 0x1c, down: true }, p)).toEqual([{ k: 'key', sc: 0x1c, ext: false, up: false }])
    expect(toHostEvents({ k: 'kb', sc: 0x4b, ext: true, down: false }, p)).toEqual([{ k: 'key', sc: 0x4b, ext: true, up: true }])
    expect(toHostEvents({ k: 'kb', sc: 0x1ff, down: true }, p)).toEqual([])
    // Ctrl+V: Ctrl down, V down and up, Ctrl up.
    expect(toHostEvents({ k: 'key', key: 'v', mods: ['ctrl'] }, p)).toEqual([
      { k: 'key', sc: 0x1d, ext: false, up: false },
      { k: 'key', sc: 0x2f, ext: false, up: false },
      { k: 'key', sc: 0x2f, ext: false, up: true },
      { k: 'key', sc: 0x1d, ext: false, up: true }
    ])
    // Alt+Tab, and a key with no scancode gives nothing (not a stuck Alt).
    expect(toHostEvents({ k: 'key', key: 'Tab', mods: ['alt', 'alt'] }, p)).toHaveLength(4)
    expect(toHostEvents({ k: 'key', key: 'MediaPlay', mods: ['alt'] }, p)).toEqual([])
    expect(toHostEvents({ k: 'text', s: 'Yes' }, p)).toEqual([{ k: 'text', s: 'Yes' }])
    expect(toHostEvents({ k: 'text', s: '' }, p)).toEqual([])
    expect(codeOfKeyName('ArrowUp')).toBe('ArrowUp')
    expect(codeOfKeyName('F11')).toBe('F11')
    expect(codeOfKeyName('7')).toBe('Digit7')
    expect(codeOfKeyName(' ')).toBe('Space')
    expect(codeOfKeyName('ü')).toBeNull()
  })

  it('has no Host form for release and the pointer’s look', () => {
    expect(toHostEvents({ k: 'release' }, ptr())).toEqual([])
    expect(toHostEvents({ k: 'cursor', hide: true }, ptr())).toEqual([])
  })

  it('takes only sane rectangles from the wire', () => {
    expect(isVirtRect({ x: 0.5, y: 0, w: 0.5, h: 1 })).toBe(true)
    expect(isVirtRect({ x: 0.6, y: 0, w: 0.5, h: 1 })).toBe(false)
    expect(isVirtRect({ x: 0, y: 0, w: 0, h: 1 })).toBe(false)
    expect(isVirtRect({ x: '0', y: 0, w: 1, h: 1 })).toBe(false)
    expect(isVirtRect(null)).toBe(false)
  })
})
