import { later } from '@/lib/later'

/** What a phone needs only inside a line: formatted replies, and the terminal. */
export const Markdown = later(() => import('./Markdown').then((m) => m.default))
export const TerminalView = later(() => import('../TerminalView').then((m) => m.TerminalView))

/** Fetch both before a line is opened. One that fails is fetched when it's needed. */
export function loadPhoneParts(): void {
  for (const part of [Markdown, TerminalView]) part.load().catch(() => {})
}
