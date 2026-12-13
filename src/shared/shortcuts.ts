// macOS: ⌘ shortcuts never collide with the terminal.
// Windows/Linux: Ctrl+Shift, the Windows Terminal convention, so Ctrl+C/D/K/W/T reach the agent.
export type Shortcut =
  | { a: 'new' }
  | { a: 'general' }
  | { a: 'research' }
  | { a: 'duplicate'; fork: boolean }
  | { a: 'palette' }
  | { a: 'projects' }
  | { a: 'editor' }
  | { a: 'history' }
  | { a: 'branch' }
  | { a: 'handoff' }
  | { a: 'mention' }
  | { a: 'activity' }
  | { a: 'window' }
  | { a: 'split' }
  | { a: 'closePane' }
  | { a: 'settings' }
  | { a: 'browser' }
  /** The file editor beside the lines. */
  | { a: 'files' }
  /** Hide or show the sidebar, and the lines (so the panels have the full width). */
  | { a: 'rail' }
  | { a: 'wide' }
  | { a: 'next' }
  | { a: 'prev' }
  | { a: 'profile'; n: number }
  | { a: 'goto'; n: number }
  | { a: 'help' }

/** The parts of a key press that matter, as a KeyboardEvent or Electron's own input event has them. */
export interface KeyPress {
  code: string
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export function shortcutFor(e: KeyPress, isMac: boolean): Shortcut | null {
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1]

  if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab') return { a: e.shiftKey ? 'prev' : 'next' }
  // F1 on its own: help, on every platform. (Ctrl+H is Backspace in a terminal, so it stays with the agent.)
  if (e.code === 'F1' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) return { a: 'help' }

  if (isMac) {
    if (!e.metaKey || e.ctrlKey || (e.altKey && !(e.shiftKey && e.code === 'KeyL'))) return null
    if (digit) return e.shiftKey ? { a: 'profile', n: +digit } : { a: 'goto', n: +digit }
    if (e.shiftKey && e.code === 'KeyL') return { a: 'duplicate', fork: e.altKey }
    if (e.code === 'Slash') return { a: 'help' }
    if (e.shiftKey) {
      switch (e.code) {
        case 'KeyF': return { a: 'history' }
        case 'KeyB': return { a: 'branch' }
        case 'KeyH': return { a: 'handoff' }
        case 'KeyM': return { a: 'mention' }
        case 'KeyA': return { a: 'activity' }
        case 'KeyN': return { a: 'window' }
        case 'KeyG': return { a: 'general' }
        case 'KeyR': return { a: 'research' }
        case 'KeyU': return { a: 'browser' }
        case 'KeyI': return { a: 'files' }
        case 'KeyS': return { a: 'rail' }
        case 'KeyX': return { a: 'wide' }
      }
      return null
    }
    switch (e.code) {
      case 'KeyT': return { a: 'new' }
      case 'KeyK': return { a: 'palette' }
      case 'KeyO': return { a: 'projects' }
      case 'KeyE': return { a: 'editor' }
      case 'KeyD': return { a: 'split' }
      case 'KeyW': return { a: 'closePane' }
      case 'Comma': return { a: 'settings' }
    }
    return null
  }

  if (!e.ctrlKey || e.metaKey) return null
  if (digit && e.altKey && !e.shiftKey) return { a: 'goto', n: +digit }
  if (e.shiftKey && e.code === 'KeyL') return { a: 'duplicate', fork: e.altKey }
  if (e.altKey && !e.shiftKey && e.code === 'KeyH') return { a: 'help' }
  if (e.altKey) return null
  if (!e.shiftKey && e.code === 'Comma') return { a: 'settings' }
  if (!e.shiftKey) return null
  if (digit) return { a: 'profile', n: +digit }
  switch (e.code) {
    case 'KeyT': return { a: 'new' }
    case 'KeyP': return { a: 'palette' }
    case 'KeyK': return { a: 'palette' }
    case 'KeyO': return { a: 'projects' }
    case 'KeyE': return { a: 'editor' }
    case 'KeyF': return { a: 'history' }
    case 'KeyB': return { a: 'branch' }
    case 'KeyH': return { a: 'handoff' }
    case 'KeyM': return { a: 'mention' }
    case 'KeyA': return { a: 'activity' }
    case 'KeyN': return { a: 'window' }
    case 'KeyG': return { a: 'general' }
    case 'KeyR': return { a: 'research' }
    case 'KeyU': return { a: 'browser' }
    case 'KeyI': return { a: 'files' }
    case 'KeyS': return { a: 'rail' }
    case 'KeyX': return { a: 'wide' }
    case 'KeyD': return { a: 'split' }
    case 'KeyW': return { a: 'closePane' }
  }
  return null
}
