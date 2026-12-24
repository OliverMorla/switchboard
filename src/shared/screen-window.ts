/**
 * The remote screen in its own window (desktop app): where that window opens, and what its pages may
 * ask the main process for. Pure, so it's tested without Electron (test/screen-window.test.ts).
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** A monitor on this computer, as Electron's `screen` describes it. */
export interface Monitor {
  label: string
  bounds: Rect
  workArea: Rect
  primary: boolean
}

/** Where the window was when it last closed. */
export interface SavedBounds extends Rect {
  maximized?: boolean
}

/** What a main window asks for: the screen of the hub it's connected to. */
export interface ScreenWindowOpen {
  /** The hub's id in this app's saved hubs (lib/hubs.ts). */
  hub: string
  /** The computer's name, for the window's title. */
  name: string
  /** The profile the main window is signed in as, and its sign-in ticket: the new window signs in the same. */
  person?: string
  ticket?: string
}

/**
 * The TV plugged into the desktop (a Hisense, far left): test and helper windows never open there.
 * Found by the monitor's own name (Electron's `label`, from its EDID), never its number, which
 * changes when screens are plugged in. "HEC" is Hisense's EDID maker code.
 */
export const isTvLabel = (label: string): boolean => /hisense|\bhec\b|\btv\b/i.test(label)

export const DEFAULT_SIZE = { width: 1280, height: 800 }
export const MIN_SIZE = { width: 480, height: 320 }

const area = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/** The monitor most of a rectangle is on (as Windows decides which screen a window belongs to); null when it's on none. */
export function monitorOf(r: Rect, mons: Monitor[]): Monitor | null {
  let best: Monitor | null = null
  let most = 0
  for (const m of mons) {
    const a = area(r, m.bounds)
    if (a > most) (most = a), (best = m)
  }
  return best
}

/** The monitor a new window goes on: the primary one, unless that's the TV. */
export function homeMonitor(mons: Monitor[]): Monitor | null {
  const ok = mons.filter((m) => !isTvLabel(m.label))
  return ok.find((m) => m.primary) ?? ok[0] ?? mons.find((m) => m.primary) ?? mons[0] ?? null
}

/** Centred in the work area, as big as `want` where it fits (and no bigger than 90% of it). */
function centred(m: Monitor, want: { width: number; height: number }): Rect {
  const w = m.workArea
  const width = Math.round(Math.max(Math.min(MIN_SIZE.width, w.width), Math.min(want.width, w.width * 0.9)))
  const height = Math.round(Math.max(Math.min(MIN_SIZE.height, w.height), Math.min(want.height, w.height * 0.9)))
  return { x: Math.round(w.x + (w.width - width) / 2), y: Math.round(w.y + (w.height - height) / 2), width, height }
}

/** Kept inside the monitor's work area, so the title bar is always reachable. */
function inside(r: Rect, m: Monitor): Rect {
  const w = m.workArea
  const width = Math.min(r.width, w.width)
  const height = Math.min(r.height, w.height)
  return { x: Math.min(Math.max(r.x, w.x), w.x + w.width - width), y: Math.min(Math.max(r.y, w.y), w.y + w.height - height), width, height }
}

/**
 * Where the screen window opens: where it was last time, kept on its monitor, unless that monitor is
 * the TV or isn't plugged in any more; then centred on the primary monitor (or another that isn't the TV).
 */
export function placeScreenWindow(saved: SavedBounds | null | undefined, mons: Monitor[]): Rect & { maximized: boolean } {
  const s = cleanSavedBounds(saved)
  const on = s ? monitorOf(s, mons) : null
  if (s && on && !isTvLabel(on.label)) return { ...inside(s, on), maximized: !!s.maximized }
  const home = homeMonitor(mons)
  if (!home) return { x: 0, y: 0, ...DEFAULT_SIZE, maximized: false }
  return { ...centred(home, s ?? DEFAULT_SIZE), maximized: !!s?.maximized }
}

const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null)

/** Saved bounds as read back from the prefs file: anything odd is no bounds at all. */
export function cleanSavedBounds(raw: unknown): SavedBounds | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const x = num(r.x, -50_000, 50_000)
  const y = num(r.y, -50_000, 50_000)
  const width = num(r.width, MIN_SIZE.width, 20_000)
  const height = num(r.height, MIN_SIZE.height, 20_000)
  if (x === null || y === null || width === null || height === null) return null
  return { x, y, width, height, ...(r.maximized === true ? { maximized: true } : {}) }
}

/** A saved hub's id (lib/hubs.ts makes them): short, plain characters. Not this computer's own hub. */
export const cleanHubId = (v: unknown): string | null => (typeof v === 'string' && /^[\w.:-]{1,64}$/.test(v) && v !== 'local' && v !== 'origin' ? v : null)

/** A page's request to open a screen window, checked in the main process; null when it doesn't make sense. */
export function cleanScreenWindowOpen(raw: unknown): ScreenWindowOpen | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const hub = cleanHubId(r.hub)
  if (!hub) return null
  // A title: one line, no control characters.
  const name = typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : ''
  const person = typeof r.person === 'string' && /^[\w-]{1,64}$/.test(r.person) ? r.person : undefined
  const ticket = typeof r.ticket === 'string' && /^[\w.~+/=-]{1,512}$/.test(r.ticket) ? r.ticket : undefined
  return { hub, name: name || 'Remote computer', ...(person ? { person } : {}), ...(ticket ? { ticket } : {}) }
}
