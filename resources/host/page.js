// The sign-in screen page, served by the Switchboard Host service. Plain script, no build step:
// it has to work while nobody is signed in to the PC, so nothing of the app is running.
'use strict'

const $ = (id) => document.getElementById(id)
const gate = $('gate')
const canvas = $('screen')
const ctx = canvas.getContext('2d')
const bar = $('bar')
const params = new URLSearchParams(location.search)
const framed = window.top !== window
const TICKET = 'sbhost.ticket'

/** Set-1 scancodes by KeyboardEvent.code (the same table as the app's remote screen). */
const SC = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b,
  Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17,
  KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21,
  KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b,
  KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36,
  NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42,
  F9: 0x43, F10: 0x44, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c,
  Numpad6: 0x4d, NumpadAdd: 0x4e, Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56, F11: 0x57, F12: 0x58
}
const SC_EXT = {
  NumpadEnter: 0x1c, ControlRight: 0x1d, NumpadDivide: 0x35, PrintScreen: 0x37, AltRight: 0x38, NumLock: 0x45, Home: 0x47, ArrowUp: 0x48, PageUp: 0x49,
  ArrowLeft: 0x4b, ArrowRight: 0x4d, End: 0x4f, ArrowDown: 0x50, PageDown: 0x51, Insert: 0x52, Delete: 0x53, MetaLeft: 0x5b, MetaRight: 0x5c, ContextMenu: 0x5d
}
const scancode = (code) => (code in SC ? { sc: SC[code], ext: false } : code in SC_EXT ? { sc: SC_EXT[code], ext: true } : null)

let ws = null
let live = false
let denied = false
let retry = 1000
let state = { secure: true, signedIn: false, w: 0, h: 0 }
let img = { w: 0, h: 0 }

function say(text) {
  $('live').textContent = text
}

function showGate(title, text, mode) {
  live = false
  gate.hidden = false
  canvas.hidden = true
  bar.hidden = true
  $('gate-title').textContent = title
  $('gate-text').textContent = text
  $('wait').hidden = mode !== 'wait'
  $('pin-form').hidden = mode !== 'pin'
  if (mode === 'pin') $('pin').focus()
}

function deviceName() {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/Mac OS X/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows PC'
  return 'browser'
}

function send(m) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(m))
}

function connect() {
  if (denied) return
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
  ws.binaryType = 'blob'
  ws.onopen = () => {
    retry = 1000
    send({ t: 'hello', ticket: localStorage.getItem(TICKET) || undefined })
  }
  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return void draw(ev.data)
    const m = JSON.parse(ev.data)
    if (m.t === 'denied') {
      denied = true
      showGate('Can’t connect from here', m.message, '')
    } else if (m.t === 'pin') {
      localStorage.removeItem(TICKET)
      showGate('Enter your sign-in PIN', 'The PIN you chose when you turned on sign-in screen access in Switchboard.', 'pin')
      $('pin-error').textContent = m.error || ''
      lockFor(m.wait || 0)
    } else if (m.t === 'ok') {
      if (m.ticket) localStorage.setItem(TICKET, m.ticket)
      $('pin').value = ''
      $('pin-error').textContent = ''
    } else if (m.t === 'state') {
      state = m
      if (!live) startLive()
      describe()
    }
  }
  ws.onclose = () => {
    if (denied) return
    showGate('Reconnecting…', 'The PC may be restarting. This page keeps trying.', 'wait')
    setTimeout(connect, retry)
    retry = Math.min(retry * 2, 5000)
  }
}

/** Disables the PIN button while the PC makes you wait after wrong PINs. */
function lockFor(seconds) {
  const go = $('pin-go')
  if (seconds <= 0) {
    go.disabled = false
    go.textContent = 'Unlock'
    return
  }
  go.disabled = true
  const end = Date.now() + seconds * 1000
  const tick = () => {
    const left = Math.ceil((end - Date.now()) / 1000)
    if (left <= 0) return lockFor(0)
    go.textContent = `Try again in ${left} s`
    setTimeout(tick, 500)
  }
  tick()
}

$('pin-form').addEventListener('submit', (e) => {
  e.preventDefault()
  const pin = $('pin').value.trim()
  if (!/^\d{6,12}$/.test(pin)) {
    $('pin-error').textContent = 'The PIN is 6 to 12 digits.'
    return
  }
  $('pin-error').textContent = ''
  send({ t: 'pin', pin, remember: $('remember').checked, device: deviceName() })
})

function startLive() {
  live = true
  gate.hidden = true
  canvas.hidden = false
  bar.hidden = false
  const dpr = window.devicePixelRatio || 1
  send({ t: 'view', w: Math.min(3840, Math.round(Math.max(screen.width, screen.height) * dpr)), q: 70 })
  canvas.focus({ preventScroll: true })
  quietSoon()
}

function describe() {
  const where = state.secure ? (state.signedIn ? 'Lock screen or admin prompt' : 'Sign-in screen') : 'Desktop'
  $('where').textContent = where
  say(`${where} on this PC`)
  // Signed in and back on the desktop: the full Switchboard stream is faster, with sound.
  const hub = params.get('hub')
  const go = $('go')
  go.hidden = framed || !hub || state.secure || !state.signedIn
  if (hub) go.href = hub
  const note = $('note')
  note.hidden = state.ready !== false
  note.textContent = 'Waiting for the screen…'
}

async function draw(blob) {
  try {
    const bmp = await createImageBitmap(blob)
    if (bmp.width !== img.w || bmp.height !== img.h) {
      img = { w: bmp.width, h: bmp.height }
      canvas.width = bmp.width
      canvas.height = bmp.height
      fit()
    }
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
  } catch {
    /* a frame that didn't decode: skip it */
  }
  send({ t: 'next' })
}

/** Shows the whole screen as large as it fits, keeping its shape. */
function fit() {
  if (!img.w) return
  const s = Math.min(innerWidth / img.w, innerHeight / img.h)
  canvas.style.width = `${Math.floor(img.w * s)}px`
  canvas.style.height = `${Math.floor(img.h * s)}px`
}
addEventListener('resize', fit)

// ── Mouse and touch: absolute, so a tap lands where you tapped ──────────────

function point(e) {
  const r = canvas.getBoundingClientRect()
  return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }
}

// One move per animation frame, with the latest position.
let pending = null
function move(e) {
  const first = !pending
  pending = point(e)
  if (!first) return
  requestAnimationFrame(() => {
    send({ t: 'in', e: { k: 'move', x: pending.x, y: pending.y } })
    pending = null
  })
}

canvas.addEventListener('pointermove', move)
canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault()
  canvas.setPointerCapture(e.pointerId)
  const p = point(e)
  send({ t: 'in', e: { k: 'move', x: p.x, y: p.y } })
  send({ t: 'in', e: { k: 'down', b: e.button === 2 ? 2 : e.button === 1 ? 1 : 0 } })
})
canvas.addEventListener('pointerup', (e) => {
  send({ t: 'in', e: { k: 'up', b: e.button === 2 ? 2 : e.button === 1 ? 1 : 0 } })
})
canvas.addEventListener('contextmenu', (e) => e.preventDefault())
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1.2
    send({ t: 'in', e: { k: 'wheel', dy: Math.round(e.deltaY * unit), dx: Math.round(e.deltaX * unit) } })
  },
  { passive: false }
)

// ── Keyboard: physical keys from a real keyboard, text from a phone's ──────────

const kbd = $('kbd')
function key(e, up) {
  if (!live) return
  // Typing into the phone keyboard's box: characters arrive as text, only named keys go as keys.
  if (e.target === kbd && e.key.length === 1) return
  const k = scancode(e.code)
  if (!k) return
  e.preventDefault()
  send({ t: 'in', e: { k: 'key', sc: k.sc, ext: k.ext, up } })
}
addEventListener('keydown', (e) => key(e, false))
addEventListener('keyup', (e) => key(e, true))

kbd.addEventListener('input', () => {
  const text = kbd.value
  kbd.value = ''
  if (text) send({ t: 'in', e: { k: 'text', s: text } })
})
kbd.addEventListener('beforeinput', (e) => {
  const tap = (sc) => {
    send({ t: 'in', e: { k: 'key', sc, ext: false, up: false } })
    send({ t: 'in', e: { k: 'key', sc, ext: false, up: true } })
  }
  if (e.inputType === 'deleteContentBackward') {
    e.preventDefault()
    tap(0x0e)
  } else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
    e.preventDefault()
    tap(0x1c)
  }
})

$('kb').addEventListener('click', () => kbd.focus())
$('kb').hidden = !matchMedia('(pointer: coarse)').matches
$('cad').addEventListener('click', () => {
  send({ t: 'sas' })
  say('Sent Ctrl+Alt+Del')
})

// The bar steps back while you work on the screen, and comes back when you reach for it.
let quietTimer = 0
function quietSoon() {
  bar.classList.remove('quiet')
  clearTimeout(quietTimer)
  quietTimer = setTimeout(() => bar.classList.add('quiet'), 4000)
}
bar.addEventListener('pointerenter', quietSoon)

connect()
