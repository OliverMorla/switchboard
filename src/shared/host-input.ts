// The remote screen's input, put into Switchboard Host's words (resources/host: the page's `in`
// messages), for windows the shared computer's own input can't reach: an app running as
// administrator, or the UAC / sign-in / lock screen. Host's helper runs as SYSTEM, so Windows lets
// its mouse and keys through. Pure, so it is tested without Windows.

import type { ScreenInput } from './protocol'
import { scancodeOf } from './stream'

/** What Host's WebSocket takes inside `{ t: 'in', e }`. */
export type HostEvent =
  /** 0–1 across the whole virtual screen (every monitor). */
  | { k: 'move'; x: number; y: number }
  /** 0 left, 1 middle, 2 right. */
  | { k: 'down' | 'up'; b: 0 | 1 | 2 }
  /** Wheel units (120 a notch); positive dy scrolls down, positive dx right. */
  | { k: 'wheel'; dy: number; dx: number }
  | { k: 'key'; sc: number; ext: boolean; up: boolean }
  | { k: 'text'; s: string }

/** A rectangle as fractions of the virtual screen. */
export interface VirtRect {
  x: number
  y: number
  w: number
  h: number
}

export interface HostPointer {
  /** Where the shared monitor sits on the virtual screen. The whole of it when Host's own picture is shown. */
  rect: VirtRect
  /** The pointer, as fractions of the shared monitor (kept up to date here, for relative moves). */
  at: { x: number; y: number }
  /** The shared monitor in physical pixels, to turn relative moves into fractions. */
  px: { w: number; h: number }
}

const BUTTON = { left: 0, middle: 1, right: 2 } as const
const MOD_CODE = { ctrl: 'ControlLeft', alt: 'AltLeft', shift: 'ShiftLeft', win: 'MetaLeft' } as const
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n))
const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0)

/** KeyboardEvent.code for a key name the viewer sends (`key` events): Enter, ArrowUp, F5, a, 7. */
export function codeOfKeyName(key: string): string | null {
  if (key === ' ' || key === 'Space') return 'Space'
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  if (/^F([1-9]|1[0-2])$/.test(key)) return key
  return scancodeOf(key) ? key : null
}

/** A point on the shared monitor (fractions) as a point on the virtual screen (fractions). */
export function toVirtual(rect: VirtRect, x: number, y: number): { x: number; y: number } {
  const r = (n: number): number => Math.round(n * 1e5) / 1e5
  return { x: r(clamp01(rect.x + clamp01(x) * rect.w)), y: r(clamp01(rect.y + clamp01(y) * rect.h)) }
}

const key = (code: string, up: boolean): HostEvent | null => {
  const s = scancodeOf(code)
  return s ? { k: 'key', sc: s.sc, ext: s.ext, up } : null
}

/**
 * One viewer input as Host events, updating `p.at` for moves. `release`, `cursor` and the X buttons
 * (back, forward) have no Host form and give nothing: whoever routes input lets go of what it holds.
 */
export function toHostEvents(e: ScreenInput, p: HostPointer): HostEvent[] {
  switch (e.k) {
    case 'to': {
      p.at = { x: clamp01(finite(e.x)), y: clamp01(finite(e.y)) }
      return [{ k: 'move', ...toVirtual(p.rect, p.at.x, p.at.y) }]
    }
    case 'move': {
      const dx = Math.max(-4000, Math.min(4000, finite(e.dx)))
      const dy = Math.max(-4000, Math.min(4000, finite(e.dy)))
      p.at = { x: clamp01(p.at.x + dx / Math.max(1, p.px.w)), y: clamp01(p.at.y + dy / Math.max(1, p.px.h)) }
      return [{ k: 'move', ...toVirtual(p.rect, p.at.x, p.at.y) }]
    }
    case 'button': {
      if (!(e.b in BUTTON)) return []
      return [{ k: e.down ? 'down' : 'up', b: BUTTON[e.b as keyof typeof BUTTON] }]
    }
    case 'click': {
      const b = e.b === 'right' ? 2 : 0
      const one: HostEvent[] = [
        { k: 'down', b },
        { k: 'up', b }
      ]
      return e.double ? [...one, ...one] : one
    }
    case 'scroll': {
      // A unit is a third of a notch, as in input.ts.
      const wheel = (n: unknown): number => Math.round(Math.max(-50, Math.min(50, finite(n))) * 40)
      const dy = wheel(e.dy)
      const dx = wheel(e.dx)
      return dy || dx ? [{ k: 'wheel', dy, dx }] : []
    }
    case 'text':
      return e.s ? [{ k: 'text', s: String(e.s).slice(0, 4000) }] : []
    case 'kb': {
      const sc = Math.round(finite(e.sc))
      return sc >= 1 && sc <= 0x7f ? [{ k: 'key', sc, ext: !!e.ext, up: !e.down }] : []
    }
    case 'key': {
      const code = codeOfKeyName(e.key)
      const main = code ? [key(code, false), key(code, true)] : []
      if (!main.length || main.includes(null)) return []
      const mods = [...new Set(e.mods ?? [])].map((m) => MOD_CODE[m]).filter(Boolean)
      const down = mods.map((m) => key(m, false)!)
      const up = [...mods].reverse().map((m) => key(m, true)!)
      return [...down, ...(main as HostEvent[]), ...up]
    }
  }
  return []
}

/**
 * Where each monitor sits on the virtual screen, from their bounds in physical pixels: what Host's
 * absolute moves are measured against (MOUSEEVENTF_VIRTUALDESK spans every monitor).
 */
export function virtualRects<T extends { x: number; y: number; width: number; height: number }>(screens: T[]): VirtRect[] {
  if (!screens.length) return []
  const left = Math.min(...screens.map((s) => s.x))
  const top = Math.min(...screens.map((s) => s.y))
  const W = Math.max(...screens.map((s) => s.x + s.width)) - left
  const H = Math.max(...screens.map((s) => s.y + s.height)) - top
  const r = (n: number): number => Math.round(n * 1e6) / 1e6
  return screens.map((s) => ({ x: r((s.x - left) / W), y: r((s.y - top) / H), w: r(s.width / W), h: r(s.height / H) }))
}

/** Is this a usable rectangle from the wire? */
export function isVirtRect(v: unknown): v is VirtRect {
  const r = v as VirtRect
  return !!r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n)) && r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001
}
