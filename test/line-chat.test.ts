import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '../src/shared/protocol'
import { chatOfLine, openIn } from '../src/renderer/src/lib/lineChat'

const line = (o: Partial<SessionInfo>): SessionInfo => ({ id: 'l1', name: 'claude', kind: 'claude', chatId: 'c1', state: 'idle', ...o }) as SessionInfo

describe('the chat in a line', () => {
  it('is named by agent, side and id for Claude Code and Codex', () => {
    expect(chatOfLine(line({}))).toEqual({ agent: 'claude', where: 'local', id: 'c1' })
    expect(chatOfLine(line({ kind: 'codex', side: 'wsl' }))).toEqual({ agent: 'codex', where: 'wsl', id: 'c1' })
  })

  it('isn’t offered where it can’t be deleted', () => {
    for (const s of [line({ chatId: undefined }), line({ kind: 'opencode' }), line({ kind: 'gemini' }), line({ kind: 'shell' }), line({ ssh: { host: 'box', agents: false } })]) expect(chatOfLine(s)).toBeNull()
  })

  it('finds the running line that has it open, on the same side only', () => {
    const c = { agent: 'claude', where: 'local', id: 'c1' } as const
    const open = line({ id: 'l2', state: 'working' })
    expect(openIn([line({ state: 'exited' }), line({ id: 'l3', side: 'wsl' }), open], c)).toBe(open)
    expect(openIn([line({ state: 'exited' })], c)).toBeUndefined()
  })
})
