import type { ScreenInput } from './protocol'

/**
 * The remote screen's input on a Mac: viewer events → lines for the Swift helper
 * (resources/mac/sb-input.swift). Pure, so it's tested anywhere.
 *
 * Viewers send keys as a PC keyboard has them (set-1 scancodes) and shortcuts with PC modifiers.
 * On a Mac the keys that do the same job swap places, as in other remote desktops: Ctrl is ⌘
 * Command (Ctrl+C copies), the Windows key is ⌃ Control, Alt is ⌥ Option.
 */

const COMMAND = 0x37
const RIGHT_COMMAND = 0x36
const SHIFT = 0x38
const RIGHT_SHIFT = 0x3c
const OPTION = 0x3a
const RIGHT_OPTION = 0x3d
const CONTROL = 0x3b
const RIGHT_CONTROL = 0x3e

/** Set-1 scancode (no E0 prefix) → macOS virtual key code (ANSI layout positions). */
const PLAIN: Record<number, number> = {
  0x01: 0x35, // Escape
  0x02: 0x12, 0x03: 0x13, 0x04: 0x14, 0x05: 0x15, 0x06: 0x17, 0x07: 0x16, 0x08: 0x1a, 0x09: 0x1c, 0x0a: 0x19, 0x0b: 0x1d, // 1-0
  0x0c: 0x1b, // -
  0x0d: 0x18, // =
  0x0e: 0x33, // Backspace
  0x0f: 0x30, // Tab
  0x10: 0x0c, 0x11: 0x0d, 0x12: 0x0e, 0x13: 0x0f, 0x14: 0x11, 0x15: 0x10, 0x16: 0x20, 0x17: 0x22, 0x18: 0x1f, 0x19: 0x23, // Q-P
  0x1a: 0x21, // [
  0x1b: 0x1e, // ]
  0x1c: 0x24, // Enter
  0x1d: COMMAND, // left Ctrl
  0x1e: 0x00, 0x1f: 0x01, 0x20: 0x02, 0x21: 0x03, 0x22: 0x05, 0x23: 0x04, 0x24: 0x26, 0x25: 0x28, 0x26: 0x25, // A-L
  0x27: 0x29, // ;
  0x28: 0x27, // '
  0x29: 0x32, // `
  0x2a: SHIFT,
  0x2b: 0x2a, // \
  0x2c: 0x06, 0x2d: 0x07, 0x2e: 0x08, 0x2f: 0x09, 0x30: 0x0b, 0x31: 0x2d, 0x32: 0x2e, // Z-M
  0x33: 0x2b, // ,
  0x34: 0x2f, // .
  0x35: 0x2c, // /
  0x36: RIGHT_SHIFT,
  0x37: 0x43, // keypad *
  0x38: OPTION, // left Alt
  0x39: 0x31, // Space
  0x3a: 0x39, // Caps Lock
  0x3b: 0x7a, 0x3c: 0x78, 0x3d: 0x63, 0x3e: 0x76, 0x3f: 0x60, 0x40: 0x61, 0x41: 0x62, 0x42: 0x64, 0x43: 0x65, 0x44: 0x6d, // F1-F10
  0x45: 0x47, // Num Lock: keypad Clear
  0x47: 0x59, 0x48: 0x5b, 0x49: 0x5c, // keypad 7 8 9
  0x4a: 0x4e, // keypad -
  0x4b: 0x56, 0x4c: 0x57, 0x4d: 0x58, // keypad 4 5 6
  0x4e: 0x45, // keypad +
  0x4f: 0x53, 0x50: 0x54, 0x51: 0x55, // keypad 1 2 3
  0x52: 0x52, // keypad 0
  0x53: 0x41, // keypad .
  0x56: 0x0a, // the extra key next to left Shift on ISO keyboards
  0x57: 0x67, // F11
  0x58: 0x6f // F12
}

/** Set-1 scancodes with the E0 prefix. */
const EXTENDED: Record<number, number> = {
  0x1c: 0x4c, // keypad Enter
  0x1d: RIGHT_COMMAND, // right Ctrl
  0x35: 0x4b, // keypad /
  0x37: 0x69, // Print Screen: F13
  0x38: RIGHT_OPTION, // right Alt
  0x47: 0x73, // Home
  0x48: 0x7e, // Up
  0x49: 0x74, // Page Up
  0x4b: 0x7b, // Left
  0x4d: 0x7c, // Right
  0x4f: 0x77, // End
  0x50: 0x7d, // Down
  0x51: 0x79, // Page Down
  0x52: 0x72, // Insert: Help
  0x53: 0x75, // Delete: forward delete
  0x5b: CONTROL, // left Windows key
  0x5c: RIGHT_CONTROL // right Windows key
}

/** macOS key code for a set-1 scancode, or null for a key a Mac has no match for. */
export function macKeyOf(sc: number, ext = false): number | null {
  return (ext ? EXTENDED : PLAIN)[sc] ?? null
}

/** Key names the viewer sends with `key` (shortcuts and the quick keys). */
const NAMED: Record<string, number> = {
  Enter: 0x24, Backspace: 0x33, Tab: 0x30, Escape: 0x35, Space: 0x31, Delete: 0x75, Insert: 0x72,
  Home: 0x73, End: 0x77, PageUp: 0x74, PageDown: 0x79, ArrowLeft: 0x7b, ArrowUp: 0x7e, ArrowRight: 0x7c, ArrowDown: 0x7d
}
const F_KEYS = [0x7a, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6d, 0x67, 0x6f]
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const LETTER_KEYS = [0x00, 0x0b, 0x08, 0x02, 0x0e, 0x03, 0x05, 0x04, 0x22, 0x26, 0x28, 0x25, 0x2e, 0x2d, 0x1f, 0x23, 0x0c, 0x0f, 0x01, 0x11, 0x20, 0x09, 0x0d, 0x07, 0x10, 0x06]
const DIGIT_KEYS = [0x1d, 0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1a, 0x1c, 0x19]
const MODS: Record<string, number> = { ctrl: COMMAND, alt: OPTION, shift: SHIFT, win: CONTROL }
const BUTTONS = { left: 1, right: 1, middle: 1, back: 1, forward: 1 }

/** macOS key code for a key name: Enter, ArrowUp, F5, a, 7… */
export function macNamedKey(key: string): number | null {
  if (key in NAMED) return NAMED[key]!
  const f = /^F([1-9]|1[0-2])$/.exec(key)
  if (f) return F_KEYS[Number(f[1]) - 1]!
  if (/^[a-z]$/i.test(key)) return LETTER_KEYS[LETTERS.indexOf(key.toLowerCase())]!
  if (/^[0-9]$/.test(key)) return DIGIT_KEYS[Number(key)]!
  return null
}

/** Pixels a Mac scrolls for a third of a wheel notch (a browser on Windows moves about 100 px a notch). */
export const SCROLL_PX = 32

/** Lines the Mac helper understands for one input event. */
export function macCommandsFor(e: ScreenInput): string[] {
  const clamp = (n: number, m: number): number => Math.max(-m, Math.min(m, Math.round(Number(n) || 0)))
  switch (e.k) {
    case 'move':
      return [`move ${clamp(e.dx, 4000)} ${clamp(e.dy, 4000)}`]
    case 'to':
    case 'release':
    case 'cursor':
      return [] // ScreenShare places the pointer and lets go of what it pressed
    case 'button':
      return [`btn ${e.b in BUTTONS ? e.b : 'left'} ${e.down ? 1 : 0}`]
    case 'click':
      return [`click ${e.b === 'right' ? 'right' : 'left'} ${e.double ? 2 : 1}`]
    case 'scroll': {
      // The viewer's dy is down-positive (as on the web); the Mac's wheel is up-positive, its dx left-positive.
      const px = (n: number | undefined): number => -Math.round(Math.max(-50, Math.min(50, Number(n) || 0)) * SCROLL_PX)
      const dy = px(e.dy)
      const dx = px(e.dx)
      return dy || dx ? [`scroll ${dy} ${dx}`] : []
    }
    case 'text':
      return e.s ? [`text ${Buffer.from(String(e.s).slice(0, 4000), 'utf8').toString('base64')}`] : []
    case 'key': {
      const code = macNamedKey(e.key)
      if (code === null) return []
      const mods = [...new Set((e.mods ?? []).map((m) => MODS[m]).filter((m): m is number => m !== undefined))]
      return [...mods.map((m) => `key ${m} 1`), `key ${code} 1`, `key ${code} 0`, ...mods.reverse().map((m) => `key ${m} 0`)]
    }
    case 'kb': {
      const code = macKeyOf(Math.round(Number(e.sc)), e.ext === true)
      return code === null ? [] : [`key ${code} ${e.down ? 1 : 0}`]
    }
  }
  return []
}

