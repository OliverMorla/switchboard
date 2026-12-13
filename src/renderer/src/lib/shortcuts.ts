import { shortcutFor, type Shortcut } from '@shared/shortcuts'
import { isDesktop, isMac } from './platform'

export type { Shortcut }

export function matchShortcut(e: KeyboardEvent): Shortcut | null {
  const s = e.type === 'keydown' ? shortcutFor(e, isMac) : null
  // The browser panel is the desktop app's; elsewhere its keys stay with the agent.
  return s?.a === 'browser' && !isDesktop ? null : s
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
    case 'browser': return [MOD, '⇧', 'U']
    case 'files': return [MOD, '⇧', 'I']
    case 'rail': return [MOD, '⇧', 'S']
    case 'wide': return [MOD, '⇧', 'X']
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
