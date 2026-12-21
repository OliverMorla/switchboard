// Real browser input through the Chrome DevTools Protocol: the events reach the page the way a
// person's do (trusted, in the order a mouse and keyboard make them). The short, fixed gaps are
// there for the page: menus, autocompletes and input masks that work on each event can keep up.
import { debuggerBlocked } from './mode.js'
import { keyEvent, modifierBits } from './proto.js'

const MOVE_MS = 20
const HOLD_MS = 40
const AGAIN_MS = 70
const KEY_MS = 12
const WHEEL_MS = 16
/** A page that draws slowly or not at all answers each notch late: after one this slow, the rest goes as one turn. */
const SLOW_NOTCH_MS = 250
/** One notch of a mouse wheel, in CSS pixels. */
export const NOTCH = 100
/** Longer text goes in at once, like a paste; so does what is left when typing takes this long. */
export const TYPE_KEYS = 400
const TYPE_MS = 12_000

/** The debugger went away after some input had reached the page: doing it again could do it twice. */
export class Interrupted extends Error {
  constructor(done = 0) {
    super('Chrome let go of the page partway.')
    this.done = done
  }
}

const SHIFTED = '~!@#$%^&*()_+{}|:"<>?'
const PLAIN = "`1234567890-=[]\\;',./"
const CODES = {
  '`': ['Backquote', 192],
  '-': ['Minus', 189],
  '=': ['Equal', 187],
  '[': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  ';': ['Semicolon', 186],
  "'": ['Quote', 222],
  ',': ['Comma', 188],
  '.': ['Period', 190],
  '/': ['Slash', 191]
}

/**
 * The key a US keyboard types `ch` with, and whether Shift is down. Null for anything it has no key
 * for (é, 日, an emoji), and for new lines and tabs: as keys those would send a form or a message,
 * or leave the field.
 */
export function charKey(ch) {
  if (ch === ' ') return { ...keyEvent('space'), shift: false }
  const at = SHIFTED.indexOf(ch)
  const shift = at >= 0 || /^[A-Z]$/.test(ch)
  const base = at >= 0 ? PLAIN[at] : ch
  if (/^[a-z0-9]$/i.test(base)) return { ...keyEvent(base), key: ch, text: ch, shift }
  const c = CODES[base]
  return c ? { key: ch, code: c[0], keyCode: c[1], text: ch, shift } : null
}

/**
 * Mouse, keyboard and wheel for one browser. `cdp(tabId, method, params)` sends a DevTools command;
 * `sleep(ms)` waits. An error that says the debugger is gone comes out as it is while the page has
 * seen nothing yet (safe to do another way), and as Interrupted once it may have.
 */
/**
 * On a Mac, Chrome's text fields take Cmd+A, C, V, X and Z from the menu, not the key: a key sent
 * through the DevTools protocol needs the editing command with it (as Puppeteer sends it).
 */
const MAC_COMMANDS = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' }
export function macCommands(key, modifiers) {
  if (!(modifiers & 4) || modifiers & 3) return undefined
  const k = String(key).toLowerCase()
  if (k === 'z' && modifiers & 8) return ['redo']
  return MAC_COMMANDS[k] && !(modifiers & 8) ? [MAC_COMMANDS[k]] : undefined
}

export function createInput({ cdp, sleep, now = Date.now, mac = false }) {
  /** Runs one step. `begun`: the page has already had part of this action. */
  const step = async (tabId, method, params, begun, done = 0) => {
    try {
      return await cdp(tabId, method, params)
    } catch (e) {
      const msg = String(e?.message ?? e)
      if (debuggerBlocked(msg) && (begun || /Detached while handling/i.test(msg))) throw new Interrupted(done)
      throw e
    }
  }
  const mouse = (tabId, params, begun) => step(tabId, 'Input.dispatchMouseEvent', params, begun)

  const move = (tabId, x, y) => cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })

  async function click(tabId, x, y, button = 'left', count = 1) {
    await move(tabId, x, y)
    await sleep(MOVE_MS)
    const buttons = button === 'right' ? 2 : button === 'middle' ? 4 : 1
    for (let i = 1; i <= count; i++) {
      if (i > 1) await sleep(AGAIN_MS)
      await mouse(tabId, { type: 'mousePressed', x, y, button, buttons, clickCount: i }, i > 1)
      await sleep(HOLD_MS)
      await mouse(tabId, { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: i }, true)
    }
  }

  async function stroke(tabId, k, modifiers, begun, done) {
    // With Ctrl, Alt or Meta held, a key is a shortcut and types nothing.
    const text = modifiers & 7 ? undefined : k.text
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers }
    const commands = mac ? macCommands(k.key, modifiers) : undefined
    await step(tabId, 'Input.dispatchKeyEvent', { ...base, type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text, ...(commands ? { commands } : {}) }, begun, done)
    await step(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, true, done)
  }

  /** One named key with modifiers, e.g. `Enter`, or `a` with ctrl. `begun`: it ends something longer. */
  async function press(tabId, name, mods = [], begun = false) {
    const k = keyEvent(name)
    if (!k) throw new Error(`Unknown key “${name}”.`)
    await stroke(tabId, k, modifierBits(mods), begun, 0)
  }

  /** Text into whatever has focus, key by key where there is a key for it. */
  async function type(tabId, text) {
    const chars = [...text]
    if (chars.length > TYPE_KEYS) return void (await step(tabId, 'Input.insertText', { text }, false))
    const start = now()
    for (let i = 0; i < chars.length; i++) {
      if (now() - start > TYPE_MS) return void (await step(tabId, 'Input.insertText', { text: chars.slice(i).join('') }, true, i))
      const k = charKey(chars[i])
      if (k) await stroke(tabId, k, k.shift ? 8 : 0, i > 0, i)
      else await step(tabId, 'Input.insertText', { text: chars[i] }, i > 0, i)
      await sleep(KEY_MS)
    }
  }

  /** Turns the wheel over x,y by `pixels` (down is positive), a notch at a time. */
  async function wheel(tabId, x, y, pixels) {
    await move(tabId, x, y)
    let left = Math.abs(pixels)
    let turn = NOTCH
    for (let begun = false; left > 0; begun = true) {
      const by = Math.min(turn, left)
      const at = now()
      await mouse(tabId, { type: 'mouseWheel', x, y, deltaX: 0, deltaY: Math.sign(pixels) * by }, begun)
      left -= by
      if (now() - at > SLOW_NOTCH_MS) turn = left
      await sleep(WHEEL_MS)
    }
    // Chrome holds the last notch until the next event or frame: this lets it through.
    await mouse(tabId, { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }, true)
  }

  return { click, press, type, wheel }
}
