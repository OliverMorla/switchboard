import { create } from 'zustand'

/**
 * What this window shows beside what: the sidebar, the lines, the file editor and the browser panel.
 * No imports from the store here: it calls `showLines` when a line is opened.
 */
interface View {
  /** The sidebar is hidden. */
  rail: boolean
  /** The lines are hidden, so the panels beside them have the width. Only while a panel is open. */
  lines: boolean
  /** The panel opened last: the one that stays when there's only room for one. */
  front: 'editor' | 'browser'
}

const KEY = 'sb.view'
function saved(): View {
  let v: Partial<View> | null = null
  try {
    v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
  } catch {
    /* start fresh */
  }
  return { rail: v?.rail === true, lines: v?.lines === true, front: v?.front === 'browser' ? 'browser' : 'editor' }
}

export const useView = create<View>(saved)

export function setView(p: Partial<View>): void {
  useView.setState(p)
  localStorage.setItem(KEY, JSON.stringify(useView.getState()))
}

/** A line was opened or picked: it has to be on screen. */
export const showLines = (): void => void (useView.getState().lines && setView({ lines: false }))

export const LINES_MIN = 320
export const EDITOR = { min: 340, initial: 560 }
export const BROWSER_MIN = 320
const GAP = 8

export interface Shares {
  lines: boolean
  /** Widths in px; null when that panel isn't shown. */
  editor: number | null
  browser: number | null
  /** How far each may be dragged. */
  editorMax: number
  browserMax: number
}

/**
 * Who gets which part of the window. Panels keep the width you chose while the lines have at least
 * 320px; then both give way, down to their smallest. With no room for all, the lines step aside, and
 * with no room for two panels, the one you opened last stays.
 */
export function shareRoom(room: number, want: { editor: number | null; browser: number | null; hideLines: boolean; front: 'editor' | 'browser' }): Shares {
  let { editor: e, browser: b } = want
  if (e !== null && b !== null && room < EDITOR.min + GAP + BROWSER_MIN) {
    if (want.front === 'browser') e = null
    else b = null
  }
  const none = { lines: true, editor: null, browser: null, editorMax: 0, browserMax: 0 }
  if (e === null && b === null) return none
  const avail = room - LINES_MIN - GAP * (Number(e !== null) + Number(b !== null))
  const least = (e === null ? 0 : EDITOR.min) + (b === null ? 0 : BROWSER_MIN)

  if (want.hideLines || avail < least) {
    if (e === null) return { ...none, lines: false, browser: room, browserMax: room }
    if (b === null) return { ...none, lines: false, editor: room, editorMax: room }
    const browserMax = room - GAP - EDITOR.min
    const browser = Math.min(browserMax, Math.max(BROWSER_MIN, b))
    return { lines: false, editor: room - GAP - browser, browser, editorMax: room - GAP - BROWSER_MIN, browserMax }
  }

  if (e !== null) e = Math.max(EDITOR.min, e)
  if (b !== null) b = Math.max(BROWSER_MIN, b)
  const over = (e ?? 0) + (b ?? 0) - avail
  if (over > 0) {
    const [se, sb] = [e === null ? 0 : e - EDITOR.min, b === null ? 0 : b - BROWSER_MIN]
    const fromE = Math.round((over * se) / (se + sb))
    if (e !== null) e -= fromE
    if (b !== null) b -= over - fromE
  }
  return { lines: true, editor: e, browser: b, editorMax: avail - (b ?? 0), browserMax: avail - (e ?? 0) }
}
