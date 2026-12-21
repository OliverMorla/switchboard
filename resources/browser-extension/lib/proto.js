// Pure helpers shared by the extension's service worker and Switchboard's tests. No chrome.* here.

/** Bumped when the hub and the extension stop understanding each other. */
export const PROTOCOL = 1

/** What the extension proves itself with on every connection: HMAC-SHA256(token, label + nonce), hex. */
export async function macFor(token, nonce) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`sb-browser-v1:${nonce}`)))
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** `https://shop.example:8443` for a web page; null for about:blank and anything without a web origin. */
export function originOf(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  return u.origin
}

const BLOCKED_SCHEMES = /^(?:chrome|chrome-extension|chrome-untrusted|edge|brave|opera|vivaldi|devtools|view-source|file|javascript|data|blob|filesystem|about):/i
/** Places agents never go, whatever the person allows: the browser's own pages, the extension store, sign-in. */
const BLOCKED_HOSTS = [/^chromewebstore\.google\.com$/i, /^chrome\.google\.com$/i, /^microsoftedge\.microsoft\.com$/i, /^accounts\.google\.com$/i, /^passwords\.google\.com$/i, /^myaccount\.google\.com$/i]

/** Why agents may not use this URL, or null when they may (after the person approves its site). */
export function blockedReason(url) {
  if (url === 'about:blank') return null
  if (BLOCKED_SCHEMES.test(url)) return 'Agents can’t use browser pages, local files or script URLs.'
  let u
  try {
    u = new URL(url)
  } catch {
    return 'That isn’t a web address.'
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http and https pages.'
  if (u.username || u.password) return 'No passwords in the address.'
  if (BLOCKED_HOSTS.some((re) => re.test(u.hostname))) return 'Agents can’t use the extension store or Google sign-in pages.'
  return null
}

const NAMED = {
  enter: ['Enter', 'Enter', 13, '\r'],
  return: ['Enter', 'Enter', 13, '\r'],
  tab: ['Tab', 'Tab', 9],
  escape: ['Escape', 'Escape', 27],
  esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8],
  delete: ['Delete', 'Delete', 46],
  space: [' ', 'Space', 32, ' '],
  arrowup: ['ArrowUp', 'ArrowUp', 38],
  up: ['ArrowUp', 'ArrowUp', 38],
  arrowdown: ['ArrowDown', 'ArrowDown', 40],
  down: ['ArrowDown', 'ArrowDown', 40],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37],
  left: ['ArrowLeft', 'ArrowLeft', 37],
  arrowright: ['ArrowRight', 'ArrowRight', 39],
  right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36],
  end: ['End', 'End', 35],
  pageup: ['PageUp', 'PageUp', 33],
  pagedown: ['PageDown', 'PageDown', 34]
}

/**
 * The CDP fields for one key: `Enter`, `Escape`, `ArrowDown`, `F5`, `a`, `7`. Null for a name it
 * doesn't know. `text` is what the key types, when it types something.
 */
export function keyEvent(name) {
  const raw = String(name ?? '')
  const n = NAMED[raw.toLowerCase()]
  if (n) return { key: n[0], code: n[1], keyCode: n[2], ...(n[3] ? { text: n[3] } : {}) }
  const f = /^f([1-9]|1[0-2])$/i.exec(raw)
  if (f) return { key: `F${f[1]}`, code: `F${f[1]}`, keyCode: 111 + Number(f[1]) }
  if (raw.length === 1) {
    if (/[a-z]/i.test(raw)) return { key: raw, code: `Key${raw.toUpperCase()}`, keyCode: raw.toUpperCase().charCodeAt(0), text: raw }
    if (/\d/.test(raw)) return { key: raw, code: `Digit${raw}`, keyCode: raw.charCodeAt(0), text: raw }
    return { key: raw, code: '', keyCode: 0, text: raw }
  }
  return null
}

const MOD_NAMES = { ctrl: 'ctrl', control: 'ctrl', ctl: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift', meta: 'meta', cmd: 'meta', command: 'meta', win: 'meta', super: 'meta' }

/** `ctrl`, `alt`, `shift` or `meta` for a modifier's name in any of its spellings; null for anything else. */
export const modName = (m) => MOD_NAMES[String(m ?? '').trim().toLowerCase()] ?? null

/**
 * One key and its modifiers, from what an agent writes: `Control+a`, `Ctrl+A`, `Shift+Tab`,
 * `Meta+Enter`, or a key with `mods` beside it. A letter with Ctrl, Alt or Meta is the lower-case
 * key (Ctrl+A is the a key with Ctrl, as a keyboard sends it). `+` on its own, and `Ctrl++`, is the plus key.
 */
export function splitKey(name, mods = []) {
  const raw = String(name ?? '').trim()
  const parts = raw.length > 1 && raw.includes('+') ? raw.split('+') : [raw]
  // "Ctrl++": the last part is empty, and the key is "+".
  if (parts.length > 1 && parts.at(-1) === '' && parts.at(-2) === '') parts.splice(-2, 2, '+')
  let key = parts.pop() ?? ''
  const out = new Set((Array.isArray(mods) ? mods : []).map(modName).filter(Boolean))
  for (const p of parts) {
    const m = modName(p)
    if (!m) return { key: raw, mods: [...out], bad: p }
    out.add(m)
  }
  if (/^[A-Z]$/.test(key) && (out.has('ctrl') || out.has('alt') || out.has('meta'))) key = key.toLowerCase()
  return { key, mods: [...out] }
}

/** `a` is a later version than `b` (`0.6.1` > `0.6.0` > `0.5.12`); false when either isn't a version. */
export function newerVersion(a, b) {
  const re = /^\d{1,5}(\.\d{1,5}){0,3}$/
  if (!re.test(String(a ?? '')) || !re.test(String(b ?? ''))) return false
  const x = String(a).split('.').map(Number)
  const y = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

/** CDP's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8. */
export function modifierBits(mods) {
  let b = 0
  for (const m of Array.isArray(mods) ? mods : []) {
    const k = modName(m)
    if (k === 'alt') b |= 1
    else if (k === 'ctrl') b |= 2
    else if (k === 'meta') b |= 4
    else if (k === 'shift') b |= 8
  }
  return b
}

const GROUP_COLORS = [
  ['red', 0],
  ['orange', 28],
  ['yellow', 55],
  ['green', 120],
  ['cyan', 185],
  ['blue', 220],
  ['purple', 270],
  ['pink', 320]
]

/** The Chrome tab-group colour nearest a line's colour (`#E8875D` → orange). */
export function groupColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''))
  if (!m) return 'grey'
  const v = parseInt(m[1], 16)
  const r = ((v >> 16) & 255) / 255
  const g = ((v >> 8) & 255) / 255
  const b = (v & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max - min < 0.08) return 'grey'
  let h
  if (max === r) h = ((g - b) / (max - min)) % 6
  else if (max === g) h = (b - r) / (max - min) + 2
  else h = (r - g) / (max - min) + 4
  h = (h * 60 + 360) % 360
  let best = 'grey'
  let gap = Infinity
  for (const [name, at] of GROUP_COLORS) {
    const d = Math.min(Math.abs(h - at), 360 - Math.abs(h - at))
    if (d < gap) {
      gap = d
      best = name
    }
  }
  return best
}
