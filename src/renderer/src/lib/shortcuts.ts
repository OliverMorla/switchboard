import { isMac } from './platform'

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
  | { a: 'next' }
  | { a: 'prev' }
  | { a: 'profile'; n: number }
  | { a: 'goto'; n: number }
  | { a: 'help' }

export function matchShortcut(e: KeyboardEvent): Shortcut | null {
  if (e.type !== 'keydown') return null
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
    case 'KeyD': return { a: 'split' }
    case 'KeyW': return { a: 'closePane' }
  }
  return null
}

const MOD = isMac ? '⌘' : 'Ctrl'

/** Keycap labels for a shortcut, for display. */
export function keys(s: Shortcut): string[] {
  switch (s.a) {
    case 'new': return isMac ? [MOD, 'T'] : [MOD, '⇧', 'T']
    case 'general': return [MOD, '⇧', 'G']
    case 'research': return [MOD, '⇧', 'R']
    case 'duplicate': return s.fork ? [MOD, isMac ? '⌥' : 'Alt', '⇧', 'L'] : [MOD, '⇧', 'L']
    case 'palette': return isMac ? [MOD, 'K'] : [MOD, '⇧', 'P']
    case 'projects': return isMac ? [MOD, 'O'] : [MOD, '⇧', 'O']
    case 'editor': return isMac ? [MOD, 'E'] : [MOD, '⇧', 'E']
    case 'history': return [MOD, '⇧', 'F']
    case 'branch': return [MOD, '⇧', 'B']
    case 'handoff': return [MOD, '⇧', 'H']
    case 'mention': return [MOD, '⇧', 'M']
    case 'activity': return [MOD, '⇧', 'A']
    case 'window': return [MOD, '⇧', 'N']
    case 'split': return isMac ? [MOD, 'D'] : [MOD, '⇧', 'D']
    case 'closePane': return isMac ? [MOD, 'W'] : [MOD, '⇧', 'W']
    case 'settings': return [MOD, ',']
    case 'next': return ['Ctrl', 'Tab']
    case 'prev': return ['Ctrl', '⇧', 'Tab']
    case 'profile': return [MOD, '⇧', String(s.n)]
    case 'goto': return isMac ? [MOD, String(s.n)] : [MOD, 'Alt', String(s.n)]
    case 'help': return isMac ? [MOD, '/'] : [MOD, 'Alt', 'H']
  }
}
