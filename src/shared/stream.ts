// Remote screen streaming: settings, SDP tuning, keyboard scancodes and gamepad state.
// Pure functions shared by the viewer, the hub and the computer being shared.

import type { PadState, ScreenInput, StreamSettings, StreamSignal } from './protocol'

/** Balanced suits desktop work; Gaming keeps the frame rate, sends sound and captures the mouse. */
export type StreamMode = StreamSettings['mode']

export const RESOLUTIONS = [0, -1, 2160, 1440, 1080, 720] as const
export const FRAME_RATES = [30, 60, 120] as const
export const CODECS = ['auto', 'h264', 'av1', 'vp9'] as const
/** Codecs that can carry 4:4:4 (VP9 profile 1, AV1 High), through WebCodecs. */
export const FULL_COLOR_CODECS = ['vp9', 'av1'] as const
/** Mbps; 0 = automatic. */
export const MAX_MBPS = 150
/** The bitrate choices offered in menus (Mbps; 0 = automatic). */
export const BITRATES = [0, 5, 10, 20, 30, 50, 80, 100, 150] as const

export const DEFAULT_SETTINGS: StreamSettings = { mode: 'balanced', color: '420', res: 0, fps: 60, mbps: 0, codec: 'auto', audio: false }

/** What picking a mode changes: Gaming turns sound on and wants at least 60 fps. */
export function modeDefaults(mode: StreamMode, now: Pick<StreamSettings, 'fps'> = DEFAULT_SETTINGS): Partial<StreamSettings> {
  if (mode === 'gaming') return { mode, fps: Math.max(60, now.fps), audio: true }
  return { mode }
}

/** What picking a color changes: 4:4:4 needs VP9 or AV1 (AV1 kept if chosen, else VP9). */
export function colorDefaults(color: StreamSettings['color'], now: Pick<StreamSettings, 'codec'> = DEFAULT_SETTINGS): Partial<StreamSettings> {
  if (color === '444') return { color, codec: now.codec === 'av1' ? 'av1' : 'vp9' }
  return { color }
}

export const fullColor = (s: Pick<StreamSettings, 'color'>): boolean => s.color === '444'

/** Settings from the wire or storage, with anything odd replaced by a default. */
export function cleanSettings(raw: unknown): StreamSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const d = DEFAULT_SETTINGS
  // Before color was its own setting, full color was a third mode, "sharp".
  const mode = r.mode === 'gaming' ? 'gaming' : d.mode
  const color = r.color === '444' || r.mode === 'sharp' ? '444' : '420'
  const res = (RESOLUTIONS as readonly number[]).includes(r.res as number) ? (r.res as number) : d.res
  const fps = (FRAME_RATES as readonly number[]).includes(r.fps as number) ? (r.fps as number) : d.fps
  const mbps = typeof r.mbps === 'number' && Number.isFinite(r.mbps) ? Math.max(0, Math.min(MAX_MBPS, Math.round(r.mbps))) : d.mbps
  let codec = (CODECS as readonly string[]).includes(r.codec as string) ? (r.codec as StreamSettings['codec']) : d.codec
  // 4:4:4 goes through WebCodecs as VP9 or AV1 only.
  if (color === '444' && codec !== 'av1') codec = 'vp9'
  const out: StreamSettings = { mode, color, res, fps, mbps, codec, audio: r.audio === true }
  const fit = r.fit as { w?: unknown; h?: unknown } | undefined
  if (fit && typeof fit.w === 'number' && typeof fit.h === 'number' && fit.w >= 320 && fit.h >= 240 && fit.w <= 16384 && fit.h <= 16384)
    out.fit = { w: Math.round(fit.w), h: Math.round(fit.h) }
  return out
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/**
 * The largest picture streamed, whatever the monitor: 3840×2160 (or 2160×3840 turned). Bigger
 * screens (a 5K Mac at 5120×2880) are past what hardware video handles: H.264 stops at 4096×2304
 * (level 5.2), so WebRTC falls back to software VP8 or H.264, and both ends burn CPU. Measured on
 * the Windows desktop (RTX 5070 Ti) for 5120×2880: VP8 decode took one whole core and VP9 4:4:4
 * took 3.4 cores, against 2% for hardware H.264 at 3840×2160.
 */
export const MAX_STREAM = { long: 3840, short: 2160 } as const

/**
 * The size to capture at: the monitor's own size, or smaller to fit the chosen height or the viewer's
 * screen, and never past `MAX_STREAM`. Never larger than the monitor.
 */
export function targetSize(native: { w: number; h: number }, s: Pick<StreamSettings, 'res' | 'fit'>): { w: number; h: number } {
  let scale = 1
  if (s.res > 0) scale = Math.min(1, s.res / native.h)
  else if (s.res === -1 && s.fit) scale = Math.min(1, s.fit.w / native.w, s.fit.h / native.h)
  const long = Math.max(native.w, native.h)
  const short = Math.min(native.w, native.h)
  scale = Math.min(scale, MAX_STREAM.long / long, MAX_STREAM.short / short)
  return { w: even(native.w * scale), h: even(native.h * scale) }
}

/** The bitrate to aim for, in Mbps: yours when set, else enough for the size and frame rate (about 0.12 bits a pixel). */
export function targetMbps(s: Pick<StreamSettings, 'mbps' | 'fps' | 'mode'>, size: { w: number; h: number }): number {
  if (s.mbps > 0) return s.mbps
  const bpp = s.mode === 'gaming' ? 0.12 : 0.09
  return Math.max(6, Math.min(80, Math.round((size.w * size.h * s.fps * bpp) / 1e6)))
}

/** `video/H264` → `h264`. */
export const codecKey = (mime: string): string => mime.split('/')[1]?.toLowerCase() ?? ''

/**
 * The sender's codecs in the order to offer them: the one you chose, then H.264 (hardware on
 * nearly every PC and phone), AV1, VP9, VP8. Only codecs the viewer said it can decode are put
 * first; the rest (and RTX, RED, FEC) follow so negotiation still works.
 */
export function orderCodecs<C extends { mimeType: string; sdpFmtpLine?: string }>(send: C[], pref: StreamSettings['codec'], viewerCan: string[]): C[] {
  const order = ['h264', 'av1', 'vp9', 'vp8']
  if (pref !== 'auto') order.splice(order.indexOf(pref), 1), order.unshift(pref)
  const can = new Set(viewerCan.map((m) => codecKey(m)))
  const rank = (c: C): number => {
    const k = codecKey(c.mimeType)
    const i = order.indexOf(k)
    if (i < 0) return 100 // rtx, red, ulpfec…
    // High and Main H.264 before Baseline: better pictures for the same bits.
    const h264 = k === 'h264' ? (/profile-level-id=(64|4d)/i.test(c.sdpFmtpLine ?? '') ? 0 : 0.5) : 0
    return (can.size && !can.has(k) ? 50 : 0) + i + h264
  }
  return [...send].sort((a, b) => rank(a) - rank(b))
}

/**
 * Tune the viewer's answer before the sender applies it: start the video at the target bitrate
 * instead of ramping up from 300 kbps, and send audio as high-quality stereo.
 */
export function tuneAnswer(sdp: string, o: { startKbps: number; minKbps?: number; maxKbps?: number; stereo?: boolean }): string {
  const nl = sdp.includes('\r\n') ? '\r\n' : '\n'
  const lines = sdp.split(/\r?\n/)
  const out: string[] = []
  let media = ''
  let pending: string[] = []
  const video = new Map<string, boolean>() // payload type → has fmtp
  const opus = new Set<string>()
  const xg = `x-google-start-bitrate=${Math.round(o.startKbps)};x-google-min-bitrate=${Math.round(o.minKbps ?? 1500)};x-google-max-bitrate=${Math.round(o.maxKbps ?? 250_000)}`
  const flush = (): void => {
    // Video codecs that had no fmtp line (VP8) get one.
    if (media === 'video') for (const [pt, has] of video) if (!has) pending.push(`a=fmtp:${pt} ${xg}`)
    out.push(...pending)
    pending = []
    video.clear()
  }
  for (const line of lines) {
    if (line.startsWith('m=')) {
      flush()
      media = line.slice(2).split(' ')[0] ?? ''
      out.push(line)
      continue
    }
    if (media === 'video') {
      const rtp = /^a=rtpmap:(\d+) (H264|VP8|VP9|AV1)\//i.exec(line)
      if (rtp) video.set(rtp[1]!, video.get(rtp[1]!) ?? false)
      const fmtp = /^a=fmtp:(\d+) (.*)$/.exec(line)
      if (fmtp && video.has(fmtp[1]!) && !/apt=/.test(fmtp[2]!)) {
        video.set(fmtp[1]!, true)
        const kept = fmtp[2]!.split(';').filter((p) => p && !/^x-google-(start|min|max)-bitrate=/.test(p.trim()))
        out.push(`a=fmtp:${fmtp[1]} ${[...kept, xg].join(';')}`)
        continue
      }
    }
    if (media === 'audio' && o.stereo) {
      const rtp = /^a=rtpmap:(\d+) opus\//i.exec(line)
      if (rtp) opus.add(rtp[1]!)
      const fmtp = /^a=fmtp:(\d+) (.*)$/.exec(line)
      if (fmtp && opus.has(fmtp[1]!) && !/stereo=1/.test(fmtp[2]!)) {
        out.push(`a=fmtp:${fmtp[1]} ${fmtp[2]};stereo=1;sprop-stereo=1;maxaveragebitrate=256000`)
        continue
      }
    }
    // A blank last line must stay last, after anything added above.
    if (line === '' && out.length && lines[lines.length - 1] === line) continue
    out.push(line)
  }
  flush()
  return out.join(nl) + (sdp.endsWith(nl) ? nl : '')
}

// ── Keyboard ──────────────────────────────────────────────────────────────────

/**
 * Set-1 scancodes by KeyboardEvent.code, with the E0 (extended) flag. Games read scancodes,
 * so keys go to the computer as physical keys, not characters.
 */
const SC: Record<string, number> = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b,
  Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17,
  KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21,
  KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b,
  KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36,
  NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42,
  F9: 0x43, F10: 0x44, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c,
  Numpad6: 0x4d, NumpadAdd: 0x4e, Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56, F11: 0x57, F12: 0x58
}
const SC_EXT: Record<string, number> = {
  NumpadEnter: 0x1c, ControlRight: 0x1d, NumpadDivide: 0x35, PrintScreen: 0x37, AltRight: 0x38, NumLock: 0x45, Home: 0x47, ArrowUp: 0x48, PageUp: 0x49,
  ArrowLeft: 0x4b, ArrowRight: 0x4d, End: 0x4f, ArrowDown: 0x50, PageDown: 0x51, Insert: 0x52, Delete: 0x53, MetaLeft: 0x5b, MetaRight: 0x5c, ContextMenu: 0x5d
}

/** The physical key for a KeyboardEvent.code, or null for keys the computer can't be sent. */
export function scancodeOf(code: string): { sc: number; ext: boolean } | null {
  if (code in SC) return { sc: SC[code]!, ext: false }
  if (code in SC_EXT) return { sc: SC_EXT[code]!, ext: true }
  return null
}

// ── Gamepads ──────────────────────────────────────────────────────────────────

/** XInput button bits. */
export const XB = {
  up: 0x0001, down: 0x0002, left: 0x0004, right: 0x0008, start: 0x0010, back: 0x0020, ls: 0x0040, rs: 0x0080,
  lb: 0x0100, rb: 0x0200, guide: 0x0400, a: 0x1000, b: 0x2000, x: 0x4000, y: 0x8000
} as const
/** The browser's standard layout, button by button. */
const STANDARD = [XB.a, XB.b, XB.x, XB.y, XB.lb, XB.rb, 0, 0, XB.back, XB.start, XB.ls, XB.rs, XB.up, XB.down, XB.left, XB.right, XB.guide]

interface GamepadLike {
  index: number
  mapping: string
  buttons: readonly { pressed: boolean; value: number }[]
  axes: readonly number[]
}

const axis = (v: number | undefined): number => {
  const x = Number.isFinite(v) ? Math.max(-1, Math.min(1, v!)) : 0
  return Math.round(x * (x < 0 ? 32768 : 32767))
}
const trigger = (b?: { pressed: boolean; value: number }): number => (b ? Math.round(Math.max(0, Math.min(1, b.value || (b.pressed ? 1 : 0))) * 255) : 0)

/** A browser gamepad as an Xbox controller report. XInput's Y axes point up, the browser's down. */
export function padFromGamepad(g: GamepadLike, slot: number): PadState {
  let b = 0
  STANDARD.forEach((bit, i) => {
    if (bit && g.buttons[i]?.pressed) b |= bit
  })
  return { i: slot, b, lt: trigger(g.buttons[6]), rt: trigger(g.buttons[7]), lx: axis(g.axes[0]), ly: -axis(g.axes[1]), rx: axis(g.axes[2]), ry: -axis(g.axes[3]) }
}

export const samePad = (a: PadState | undefined, b: PadState): boolean =>
  !!a && a.b === b.b && a.lt === b.lt && a.rt === b.rt && a.lx === b.lx && a.ly === b.ly && a.rx === b.rx && a.ry === b.ry

export const MAX_PADS = 4

const int = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi

export function isPadState(p: unknown): p is PadState {
  const x = p as PadState | null
  return (
    !!x &&
    int(x.i, 0, MAX_PADS - 1) &&
    int(x.b, 0, 0xffff) &&
    int(x.lt, 0, 255) &&
    int(x.rt, 0, 255) &&
    [x.lx, x.ly, x.rx, x.ry].every((v) => int(v, -32768, 32767))
  )
}

// ── Validation ────────────────────────────────────────────────────────────────

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const BUTTONS = ['left', 'right', 'middle', 'back', 'forward']

/** An input event from a viewer, checked field by field (it may come straight from a peer connection). */
export function isScreenInput(e: unknown): e is ScreenInput {
  const x = e as Record<string, unknown> | null
  if (!x || typeof x.k !== 'string') return false
  switch (x.k) {
    case 'move':
      return num(x.dx) && num(x.dy)
    case 'to':
      return num(x.x) && num(x.y)
    case 'button':
      return BUTTONS.includes(x.b as string) && typeof x.down === 'boolean'
    case 'click':
      return (x.b === 'left' || x.b === 'right') && (x.double === undefined || typeof x.double === 'boolean')
    case 'scroll':
      return num(x.dy) && (x.dx === undefined || num(x.dx))
    case 'text':
      return typeof x.s === 'string'
    case 'key':
      return typeof x.key === 'string' && (x.mods === undefined || (Array.isArray(x.mods) && x.mods.every((m) => ['ctrl', 'alt', 'shift', 'win'].includes(m as string))))
    case 'kb':
      return int(x.sc, 1, 0x7f) && typeof x.down === 'boolean' && (x.ext === undefined || typeof x.ext === 'boolean')
    case 'release':
      return true
    case 'cursor':
      return typeof x.hide === 'boolean'
  }
  return false
}

/** A signalling message for the peer connection, with sizes bounded. Null when it isn't one. */
export function cleanSignal(s: unknown): StreamSignal | null {
  const x = s as Record<string, unknown> | null
  if (!x) return null
  if ((x.kind === 'offer' || x.kind === 'answer') && typeof x.sdp === 'string' && x.sdp.length < 64_000) return { kind: x.kind, sdp: x.sdp }
  if (x.kind === 'ice') {
    if (x.c === null) return { kind: 'ice', c: null }
    const c = x.c as Record<string, unknown> | undefined
    if (!c || typeof c.candidate !== 'string' || c.candidate.length > 1000) return null
    return {
      kind: 'ice',
      c: {
        candidate: c.candidate,
        sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid.slice(0, 32) : null,
        sdpMLineIndex: int(c.sdpMLineIndex, 0, 64) ? c.sdpMLineIndex : null
      }
    }
  }
  if (x.kind === 'fallback') return { kind: 'fallback', reason: typeof x.reason === 'string' ? x.reason.slice(0, 200) : undefined }
  return null
}
