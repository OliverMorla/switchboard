import type { ChatRef, SessionInfo } from '@shared/protocol'

type Line = Pick<SessionInfo, 'kind' | 'chatId' | 'side' | 'ssh'>

/** The chat in a line, when it's one that can be deleted for good: Claude Code's and Codex's. */
export const chatOfLine = (s: Line): ChatRef | null =>
  s.chatId && !s.ssh && (s.kind === 'claude' || s.kind === 'codex') ? { agent: s.kind, where: s.side ?? 'local', id: s.chatId } : null

/** The running line that has this chat open. */
export const openIn = (lines: Iterable<SessionInfo>, c: ChatRef): SessionInfo | undefined => {
  for (const s of lines) {
    const mine = s.state !== 'exited' && chatOfLine(s)
    if (mine && mine.id === c.id && mine.agent === c.agent && mine.where === c.where) return s
  }
  return undefined
}
