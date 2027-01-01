import { describe, expect, it } from 'vitest'
import { macCommandsFor, macKeyOf, macNamedKey, SCROLL_PX } from '../src/shared/mac-keys'

// The remote screen's input on a Mac: what the Swift helper is told for each viewer event.

describe('macKeyOf: PC scancodes to Mac key codes', () => {
  it('maps letters, digits and punctuation by position', () => {
    expect(macKeyOf(0x1e)).toBe(0x00) // A
    expect(macKeyOf(0x2e)).toBe(0x08) // C
    expect(macKeyOf(0x2f)).toBe(0x09) // V
    expect(macKeyOf(0x10)).toBe(0x0c) // Q
    expect(macKeyOf(0x02)).toBe(0x12) // 1
    expect(macKeyOf(0x0b)).toBe(0x1d) // 0
    expect(macKeyOf(0x1c)).toBe(0x24) // Enter
    expect(macKeyOf(0x39)).toBe(0x31) // Space
    expect(macKeyOf(0x0e)).toBe(0x33) // Backspace
  })

  it('swaps the modifiers that do the same job: Ctrl is Command, Windows is Control, Alt is Option', () => {
    expect(macKeyOf(0x1d)).toBe(0x37) // left Ctrl → Command
    expect(macKeyOf(0x1d, true)).toBe(0x36) // right Ctrl → right Command
    expect(macKeyOf(0x5b, true)).toBe(0x3b) // Windows → Control
    expect(macKeyOf(0x38)).toBe(0x3a) // Alt → Option
    expect(macKeyOf(0x2a)).toBe(0x38) // Shift stays Shift
  })

  it('tells the E0 keys from the keypad', () => {
    expect(macKeyOf(0x48, true)).toBe(0x7e) // Up arrow
    expect(macKeyOf(0x48)).toBe(0x5b) // keypad 8
    expect(macKeyOf(0x53, true)).toBe(0x75) // Delete → forward delete
    expect(macKeyOf(0x1c, true)).toBe(0x4c) // keypad Enter
  })

  it('has no match for keys a Mac lacks', () => {
    expect(macKeyOf(0x46)).toBeNull() // Scroll Lock
    expect(macKeyOf(0x5d, true)).toBeNull() // Menu
    expect(macKeyOf(0x7f)).toBeNull()
  })
})

describe('macNamedKey', () => {
  it('names the quick keys', () => {
    expect(macNamedKey('Enter')).toBe(0x24)
    expect(macNamedKey('ArrowLeft')).toBe(0x7b)
    expect(macNamedKey('F5')).toBe(0x60)
    expect(macNamedKey('F12')).toBe(0x6f)
    expect(macNamedKey('c')).toBe(0x08)
    expect(macNamedKey('V')).toBe(0x09)
    expect(macNamedKey('7')).toBe(0x1a)
    expect(macNamedKey('F13')).toBeNull()
    expect(macNamedKey('Menu')).toBeNull()
  })
})

describe('macCommandsFor', () => {
  it('moves, presses and clicks', () => {
    expect(macCommandsFor({ k: 'move', dx: 3.4, dy: -2 })).toEqual(['move 3 -2'])
    expect(macCommandsFor({ k: 'move', dx: 1e9, dy: 0 })).toEqual(['move 4000 0'])
    expect(macCommandsFor({ k: 'button', b: 'left', down: true })).toEqual(['btn left 1'])
    expect(macCommandsFor({ k: 'button', b: 'back', down: false })).toEqual(['btn back 0'])
    expect(macCommandsFor({ k: 'click', b: 'right' })).toEqual(['click right 1'])
    expect(macCommandsFor({ k: 'click', b: 'left', double: true })).toEqual(['click left 2'])
  })

  it('scrolls the right way: the viewer’s down is the Mac’s negative wheel', () => {
    expect(macCommandsFor({ k: 'scroll', dy: 3 })).toEqual([`scroll ${-3 * SCROLL_PX} 0`])
    expect(macCommandsFor({ k: 'scroll', dy: -1, dx: 2 })).toEqual([`scroll ${SCROLL_PX} ${-2 * SCROLL_PX}`])
    expect(macCommandsFor({ k: 'scroll', dy: 0 })).toEqual([])
    expect(macCommandsFor({ k: 'scroll', dy: 1e6 })).toEqual([`scroll ${-50 * SCROLL_PX} 0`])
  })

  it('types text as base64, so spaces and any script survive', () => {
    const [line] = macCommandsFor({ k: 'text', s: 'héllo wörld 👋' })
    expect(line).toMatch(/^text \S+$/)
    expect(Buffer.from(line!.slice(5), 'base64').toString('utf8')).toBe('héllo wörld 👋')
    expect(macCommandsFor({ k: 'text', s: '' })).toEqual([])
  })

  it('turns Ctrl+C into ⌘C, holding the modifier around the key', () => {
    expect(macCommandsFor({ k: 'key', key: 'c', mods: ['ctrl'] })).toEqual(['key 55 1', 'key 8 1', 'key 8 0', 'key 55 0'])
    expect(macCommandsFor({ k: 'key', key: 'ArrowLeft', mods: ['shift', 'alt'] })).toEqual(['key 56 1', 'key 58 1', 'key 123 1', 'key 123 0', 'key 58 0', 'key 56 0'])
    expect(macCommandsFor({ k: 'key', key: 'Nope' })).toEqual([])
  })

  it('passes physical keys through by scancode, and drops ones a Mac lacks', () => {
    expect(macCommandsFor({ k: 'kb', sc: 0x1e, down: true })).toEqual(['key 0 1'])
    expect(macCommandsFor({ k: 'kb', sc: 0x48, ext: true, down: false })).toEqual(['key 126 0'])
    expect(macCommandsFor({ k: 'kb', sc: 0x46, down: true })).toEqual([])
  })

  it('leaves placing the pointer and letting go to the screen share', () => {
    expect(macCommandsFor({ k: 'to', x: 0.5, y: 0.5 })).toEqual([])
    expect(macCommandsFor({ k: 'release' })).toEqual([])
    expect(macCommandsFor({ k: 'cursor', hide: true })).toEqual([])
  })
})
