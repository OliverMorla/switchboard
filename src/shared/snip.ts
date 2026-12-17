/**
 * Screenshots (the camera button, its hotkey and `sb screenshot`): the parts with no Electron in
 * them, so they're tested where CI runs. Geometry is in physical pixels of the whole desktop: on
 * Windows every monitor has its own scale, so points (DIPs) don't line up across monitors, and
 * pixels do. A monitor left of or above the main one has negative coordinates; nothing here
 * assumes otherwise.
 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Point {
  x: number
  y: number
}

/** One monitor, as the desktop app sees it. */
export interface SnipDisplay {
  id: string
  /** The monitor's name ("Odyssey G7"), or "Screen 2". */
  label: string
  /** Where it is in points (Electron's `bounds`). */
  bounds: Rect
  scale: number
  /** Where it is in physical pixels (Windows: `screen.dipToScreenRect`). */
  px: Rect
  primary?: boolean
}

/** What to capture. `here`: the monitor with the pointer. `nth`: the Nth monitor from the left, from 1 (`sb --monitor N`). */
export type SnipTarget = { kind: 'area' } | { kind: 'here' } | { kind: 'display'; id: string } | { kind: 'nth'; n: number } | { kind: 'all' }

/** What the button, the hotkey and `sb screenshot` ask the desktop app for. */
export interface SnipRequest {
  target: SnipTarget
  /** Seconds to wait first, with Switchboard out of the way. */
  delay?: number
  /** Leave Switchboard's windows on screen. */
  include?: boolean
  /** A part of the picture the target gives, in its pixels (`sb screenshot --area`). */
  area?: Rect
  /** Put it on the clipboard (always from the button and the hotkey). */
  copy?: boolean
  /** `pictures`: Pictures\Switchboard. `temp`: a short-lived file `sb --out` moves. */
  save?: 'pictures' | 'temp'
  /** Say how it went in a small note on screen (not for `sb`). */
  toast?: boolean
}

export interface SnipResult {
  /** The saved file; absent when nothing was taken. */
  path?: string
  w?: number
  h?: number
  /** The person pressed Esc in the selection. */
  cancelled?: boolean
  error?: string
}

/** The delays the menu offers, in seconds. */
export const SNIP_DELAYS = [0, 3, 5, 10] as const
/** The longest delay `sb screenshot --delay` takes. */
export const MAX_DELAY = 60
/** The hotkey: Win+Shift+S is the Snipping Tool's, and Ctrl+Alt+letter types characters on many layouts. */
export const DEFAULT_SNIP_KEY = 'Control+Shift+Alt+S'
export const SNIP_KEYS = ['Control+Shift+Alt+S', 'Control+Shift+Alt+A', 'Control+PrintScreen'] as const

/** How an Electron accelerator reads: Ctrl+Shift+Alt+S, or ⌃⇧⌥S on a Mac. */
export function accelLabel(k: string, mac: boolean): string {
  const name = k.replace('PrintScreen', 'Print Screen')
  return mac ? name.replace('Control+', '⌃').replace('Shift+', '⇧').replace('Alt+', '⌥') : name.replace('Control', 'Ctrl')
}

/** Monitors left to right, then top to bottom: the order the menu lists and `--monitor N` counts. */
export function ordered<T extends { px: Rect }>(displays: T[]): T[] {
  return [...displays].sort((a, b) => a.px.x - b.px.x || a.px.y - b.px.y)
}

/** Where each monitor is in pixels, from its points. Windows says (`dipToScreenRect`); elsewhere points × the largest scale, so a Mac's monitors keep their layout. */
export function pixelRects(displays: Omit<SnipDisplay, 'px'>[], toPx?: (r: Rect) => Rect): SnipDisplay[] {
  const k = Math.max(1, ...displays.map((d) => d.scale))
  return displays.map((d) => ({ ...d, px: toPx ? toPx(d.bounds) : { x: Math.round(d.bounds.x * k), y: Math.round(d.bounds.y * k), w: Math.round(d.bounds.w * k), h: Math.round(d.bounds.h * k) } }))
}

/** The smallest rectangle around these. */
export function union(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  const r = Math.max(...rects.map((r) => r.x + r.w))
  const b = Math.max(...rects.map((r) => r.y + r.h))
  return { x, y, w: r - x, h: b - y }
}

export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const r = Math.min(a.x + a.w, b.x + b.w)
  const btm = Math.min(a.y + a.h, b.y + b.h)
  return r > x && btm > y ? { x, y, w: r - x, h: btm - y } : null
}

/** The rectangle two corners make, whichever way the drag went, on whole pixels. */
export function fromCorners(a: Point, b: Point): Rect {
  const x = Math.round(Math.min(a.x, b.x))
  const y = Math.round(Math.min(a.y, b.y))
  return { x, y, w: Math.round(Math.max(a.x, b.x)) - x, h: Math.round(Math.max(a.y, b.y)) - y }
}

/** A point in a monitor's own points (its overlay window's CSS pixels) as desktop pixels. */
export function toDesktop(d: SnipDisplay, p: Point): Point {
  return { x: d.px.x + (p.x * d.px.w) / d.bounds.w, y: d.px.y + (p.y * d.px.h) / d.bounds.h }
}

/** A rectangle in desktop pixels as that monitor's own points, for its overlay to draw (may run off its edges). */
export function toLocal(d: SnipDisplay, r: Rect): Rect {
  const kx = d.bounds.w / d.px.w
  const ky = d.bounds.h / d.px.h
  return { x: (r.x - d.px.x) * kx, y: (r.y - d.px.y) * ky, w: r.w * kx, h: r.h * ky }
}

/** The monitor a desktop pixel is on, or the nearest one (a point in a gap between monitors). */
export function displayAt<T extends { px: Rect }>(displays: T[], p: Point): T | undefined {
  const dist = (r: Rect): number => Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.w - 1)), Math.max(r.y - p.y, 0, p.y - (r.y + r.h - 1)))
  return [...displays].sort((a, b) => dist(a.px) - dist(b.px))[0]
}

/** One copy into the output: `src` in that monitor's picture, to `(dx, dy)` in the output. */
export interface Piece {
  id: string
  src: Rect
  dx: number
  dy: number
}

/**
 * How to make the picture of `sel` (desktop pixels) from each monitor's own picture: what to copy
 * from which, and where it goes. Parts of `sel` on no monitor stay empty.
 */
export function piecesFor(sel: Rect, displays: SnipDisplay[]): Piece[] {
  const out: Piece[] = []
  for (const d of displays) {
    const i = intersect(sel, d.px)
    if (i) out.push({ id: d.id, src: { x: i.x - d.px.x, y: i.y - d.px.y, w: i.w, h: i.h }, dx: i.x - sel.x, dy: i.y - sel.y })
  }
  return out
}

/** A picture's pixels, 4 bytes each, rows one after another (Electron's `toBitmap()`). */
export interface Bitmap {
  data: Uint8Array
  w: number
  h: number
}

/** Copy the pieces into one picture, `w`×`h`; what no piece covers stays transparent. */
export function compose(pieces: { piece: Piece; from: Bitmap }[], w: number, h: number): Bitmap {
  const data = new Uint8Array(w * h * 4)
  for (const { piece: p, from } of pieces) {
    // Clip to both pictures, so a monitor that changed size since can't write outside either.
    const cw = Math.min(p.src.w, from.w - p.src.x, w - p.dx)
    const ch = Math.min(p.src.h, from.h - p.src.y, h - p.dy)
    if (cw <= 0 || ch <= 0 || p.src.x < 0 || p.src.y < 0 || p.dx < 0 || p.dy < 0) continue
    for (let row = 0; row < ch; row++) {
      const s = ((p.src.y + row) * from.w + p.src.x) * 4
      data.set(from.data.subarray(s, s + cw * 4), ((p.dy + row) * w + p.dx) * 4)
    }
  }
  return { data, w, h }
}

/** What a target covers, in desktop pixels. */
export function targetRect(t: SnipTarget, displays: SnipDisplay[], pointer: Point): { rect: Rect; ids: string[] } | null {
  if (!displays.length) return null
  if (t.kind === 'all' || t.kind === 'area') return { rect: union(displays.map((d) => d.px)), ids: displays.map((d) => d.id) }
  const d = t.kind === 'display' ? displays.find((x) => x.id === t.id) : t.kind === 'nth' ? ordered(displays)[t.n - 1] : displayAt(displays, pointer)
  return d ? { rect: d.px, ids: [d.id] } : null
}

/** `--area`, given in the target's own pixels, as desktop pixels; null when it isn't inside. */
export function areaIn(target: Rect, area: Rect): Rect | null {
  const r = { x: target.x + Math.round(area.x), y: target.y + Math.round(area.y), w: Math.round(area.w), h: Math.round(area.h) }
  return r.w > 0 && r.h > 0 && area.x >= 0 && area.y >= 0 && area.x + area.w <= target.w && area.y + area.h <= target.h ? r : null
}

/** Arrow keys in the selection: move it, or with Shift make it bigger or smaller, by 1 pixel (10 with Ctrl), inside `within`. */
export function nudge(sel: Rect, key: string, o: { shift?: boolean; ctrl?: boolean }, within: Rect): Rect {
  const step = o.ctrl ? 10 : 1
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0
  const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0
  if (o.shift) {
    const w = Math.max(1, Math.min(within.x + within.w - sel.x, sel.w + dx))
    const h = Math.max(1, Math.min(within.y + within.h - sel.y, sel.h + dy))
    return { ...sel, w, h }
  }
  return {
    ...sel,
    x: Math.max(within.x, Math.min(within.x + within.w - sel.w, sel.x + dx)),
    y: Math.max(within.y, Math.min(within.y + within.h - sel.h, sel.y + dy))
  }
}

/** A file name that sorts by time and has no spaces, so an agent can take the path as it is. */
export function snipName(d: Date, n = 0): string {
  const p = (v: number): string => String(v).padStart(2, '0')
  const base = `screenshot-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  return `${base}${n ? `-${n + 1}` : ''}.png`
}

/** `C:\Users\me\x.png` as a line inside WSL sees it. */
export function wslPath(p: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p)
  return m ? `/mnt/${m[1]!.toLowerCase()}/${m[2]!.replace(/\\/g, '/')}` : p
}

/**
 * What to type into a line to attach a picture without sending: Codex attaches a pasted path, a
 * terminal just gets the path, and Claude Code, Gemini and OpenCode read what follows an @ (the same
 * as messages with files, shared/say.ts). Ends in a space so the next word starts clean.
 */
export function attachText(file: string, line: { kind: string; side?: 'local' | 'wsl' }): string {
  const p = line.side === 'wsl' ? wslPath(file) : file
  const quoted = /\s/.test(p) ? `"${p}"` : p
  if (line.kind === 'codex' || line.kind === 'shell' || line.kind === 'wsl' || line.kind === 'custom') return `${quoted} `
  return `@${quoted} `
}

/**
 * Whether `sb screenshot` may run. From a line (an agent) it needs the same switch as the agent
 * screen tools; from your own terminal it just works. `null` means yes, else why not.
 */
export function snipGate(o: { fromLine: boolean; desktopControl: boolean; remote: boolean }): string | null {
  if (o.remote) return 'Screenshots can only be taken from the computer itself.'
  if (o.fromLine && !o.desktopControl) return 'Agents can’t take screenshots: “Let agents see and use the screen” is off. Turn it on in Switchboard → Settings → Setup, or run sb screenshot from your own terminal.'
  return null
}

/** A request from a message, with anything odd left out; null when it can't be one. */
export function cleanSnipRequest(v: unknown): SnipRequest | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const t = r.target as Record<string, unknown> | undefined
  let target: SnipTarget
  if (t?.kind === 'area' || t?.kind === 'here' || t?.kind === 'all') target = { kind: t.kind }
  else if (t?.kind === 'display' && typeof t.id === 'string' && t.id.length <= 40) target = { kind: 'display', id: t.id }
  else if (t?.kind === 'nth' && Number.isInteger(t.n) && (t.n as number) >= 1 && (t.n as number) <= 16) target = { kind: 'nth', n: t.n as number }
  else return null
  const a = r.area as Record<string, unknown> | undefined
  const nums = a && [a.x, a.y, a.w, a.h].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 100_000)
  const area = a && nums ? { x: Math.round(a.x as number), y: Math.round(a.y as number), w: Math.round(a.w as number), h: Math.round(a.h as number) } : undefined
  if (a && (!area || area.w < 1 || area.h < 1)) return null
  const delay = typeof r.delay === 'number' && Number.isFinite(r.delay) ? Math.min(MAX_DELAY, Math.max(0, r.delay)) : 0
  return { target, delay, include: r.include === true, area, copy: r.copy === true, save: r.save === 'temp' ? 'temp' : 'pictures', toast: false }
}

/** How the target reads in Activity and in replies. */
export function targetName(t: SnipTarget, displays: { id: string; label: string }[]): string {
  if (t.kind === 'all') return 'all screens'
  if (t.kind === 'area') return 'an area'
  if (t.kind === 'here') return 'the screen with the pointer'
  if (t.kind === 'nth') return `screen ${t.n}`
  return displays.find((d) => d.id === t.id)?.label ?? 'a screen'
}
