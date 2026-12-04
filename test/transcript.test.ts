import { describe, expect, it } from 'vitest'
import { patchFiles, pickTurns, TranscriptReader } from '../src/main/hub/transcript'

const j = (o: unknown): string => JSON.stringify(o)
const at = (m: number): string => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString()

describe('reading a Claude Code conversation back', () => {
  const r = new TranscriptReader('claude')
  for (const l of [
    j({ type: 'user', timestamp: at(0), message: { content: 'Write the launcher notes to docs/NOTES.md' } }),
    j({ type: 'user', isMeta: true, message: { content: 'Caveat: hidden' } }),
    j({ type: 'user', message: { content: '<task-notification>a helper finished</task-notification>' } }),
    j({ type: 'user', message: { content: '<system-reminder>ignore me</system-reminder>' } }),
    j({
      type: 'assistant',
      timestamp: at(1),
      message: {
        content: [
          { type: 'text', text: 'Writing them now.' },
          { type: 'tool_use', name: 'Write', input: { file_path: '/home/me/space-game/docs/NOTES.md', content: 'x' } },
          { type: 'tool_use', name: 'Read', input: { file_path: '/home/me/space-game/src/main.rs' } },
          { type: 'tool_use', name: 'Bash', input: { command: 'cargo test' } }
        ]
      }
    }),
    j({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    j({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'helper chatter' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/home/me/space-game/src/main.rs' } }] } }),
    j({ type: 'user', isCompactSummary: true, message: { content: 'Summary: notes written.' } }),
    j({ type: 'assistant', timestamp: at(2), message: { content: [{ type: 'text', text: 'Done: notes are in docs/NOTES.md.' }] } }),
    j({ type: 'assistant', timestamp: at(2), message: { content: [{ type: 'text', text: 'Done: notes are in docs/NOTES.md.' }] } }),
    j({ type: 'user', message: { content: '<pasted_content id="x1">\nerror: save failed\n</pasted_content id="x1">\n\nwhy?' } }),
    'not json',
    j({ type: 'ai-title', aiTitle: 'Launcher notes' })
  ])
    r.line(l)
  const out = r.result()

  it('keeps what you and the agent said, in order, without wrappers, helpers or repeats', () => {
    expect(out.turns.map((t) => [t.i, t.who, t.text])).toEqual([
      [0, 'you', 'Write the launcher notes to docs/NOTES.md'],
      [1, 'agent', 'Writing them now.'],
      [2, 'summary', 'Summary: notes written.'],
      [3, 'agent', 'Done: notes are in docs/NOTES.md.'],
      [4, 'you', '(pasted) error: save failed\n\nwhy?']
    ])
    expect(out.turns[0]!.at).toBe(Date.parse(at(0)))
  })

  it('lists the files it changed (a helper’s edits count) and read, and its commands', () => {
    expect(out.files).toEqual([
      { path: '/home/me/space-game/src/main.rs', changed: 1, read: 1 },
      { path: '/home/me/space-game/docs/NOTES.md', changed: 1, read: 0 }
    ])
    expect(out.commands).toEqual(['cargo test'])
  })
})

describe('reading a Codex conversation back', () => {
  it('takes what was said from its event messages, and files from patches and commands from shells', () => {
    const r = new TranscriptReader('codex')
    for (const l of [
      j({ type: 'session_meta', payload: { id: 'x', cwd: '/home/me/space-game' } }),
      j({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /home/me/space-game' }] } }),
      j({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the save bug' }] } }),
      j({ type: 'event_msg', timestamp: at(0), payload: { type: 'user_message', message: 'Fix the save bug' } }),
      j({ type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: j({ command: ['bash', '-lc', 'rg save src'] }) } }),
      j({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/save.rs\n@@\n-a\n+b\n*** Add File: docs/SAVES.md\n+hi\n*** End Patch' } }),
      j({ type: 'event_msg', payload: { type: 'patch_apply_begin', changes: { '/home/me/space-game/src/load.rs': {} } } }),
      j({ type: 'event_msg', timestamp: at(1), payload: { type: 'agent_message', message: 'Fixed; notes in docs/SAVES.md.' } }),
      j({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed; notes in docs/SAVES.md.' }] } })
    ])
      r.line(l)
    const out = r.result()
    expect(out.turns.map((t) => [t.who, t.text])).toEqual([
      ['you', 'Fix the save bug'],
      ['agent', 'Fixed; notes in docs/SAVES.md.']
    ])
    expect(out.files.map((f) => f.path).sort()).toEqual(['/home/me/space-game/src/load.rs', 'docs/SAVES.md', 'src/save.rs'])
    expect(out.commands).toEqual(['rg save src'])
  })

  it('reads the newer layout: completed items and code-mode tool calls', () => {
    const r = new TranscriptReader('codex')
    for (const l of [
      j({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Make a hero image' }] } } }),
      j({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'const r = await tools.exec_command({"cmd":"ls generated","workdir":"/x"})\nawait tools.apply_patch(`*** Begin Patch\n*** Add File: generated/README.md\n+x\n*** End Patch`)' } }),
      j({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: 'git status', exit_code: 0 } } }),
      j({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', changes: [{ path: 'generated/hero.png' }] } } }),
      j({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Extension', status: 'completed', savedPath: 'generated/hero-2.png' } } }),
      j({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'Saved generated/hero.png' }] } } }),
      // The same words as response items: not shown twice.
      j({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Saved generated/hero.png' }] } })
    ])
      r.line(l)
    const out = r.result()
    expect(out.turns.map((t) => t.text)).toEqual(['Make a hero image', 'Saved generated/hero.png'])
    expect(out.commands).toEqual(['ls generated', 'git status'])
    expect(out.files.map((f) => f.path).sort()).toEqual(['generated/README.md', 'generated/hero-2.png', 'generated/hero.png'])
  })
})

describe('reading an OpenCode conversation back', () => {
  it('uses text parts by role, and edit, write, read and bash tools', () => {
    const r = new TranscriptReader('opencode')
    r.openCodePart({ type: 'text', text: 'Tidy the CSS' }, 'user', 1)
    r.openCodePart({ type: 'text', text: 'system', synthetic: true }, 'user', 2)
    r.openCodePart({ type: 'tool', tool: 'read', state: { input: { filePath: '/w/a.css' } } }, 'assistant')
    r.openCodePart({ type: 'tool', tool: 'edit', state: { input: { filePath: '/w/a.css' } } }, 'assistant')
    r.openCodePart({ type: 'tool', tool: 'bash', state: { input: { command: 'npm run build' } } }, 'assistant')
    r.openCodePart({ type: 'patch', files: ['/w/b.css'] }, 'assistant')
    r.openCodePart({ type: 'text', text: 'Tidied.' }, 'assistant', 3)
    const out = r.result()
    expect(out.turns.map((t) => [t.who, t.text, t.at])).toEqual([
      ['you', 'Tidy the CSS', 1],
      ['agent', 'Tidied.', 3]
    ])
    expect(out.files).toEqual([
      { path: '/w/a.css', changed: 1, read: 1 },
      { path: '/w/b.css', changed: 1, read: 0 }
    ])
    expect(out.commands).toEqual(['npm run build'])
  })
})

describe('picking turns to show', () => {
  const turns = Array.from({ length: 50 }, (_, i) => ({ i, who: (i % 2 ? 'agent' : 'you') as 'you' | 'agent', text: i === 20 ? 'The ray tracing notes live in docs/RT.md' : i === 41 ? 'Updated RT notes again' : `turn ${i}` }))

  it('shows the end by default, and pages with from and count', () => {
    expect(pickTurns(turns, {}).turns.map((t) => t.i)).toEqual(Array.from({ length: 20 }, (_, k) => 30 + k))
    expect(pickTurns(turns, { from: 5, count: 3 }).turns.map((t) => t.i)).toEqual([5, 6, 7])
    expect(pickTurns(turns, { from: 48, count: 10 }).turns.map((t) => t.i)).toEqual([48, 49])
  })

  it('finds turns with every word, with neighbours either side', () => {
    const r = pickTurns(turns, { q: 'rt notes' })
    expect(r.matches).toBe(2)
    expect(r.turns.map((t) => t.i)).toEqual([19, 20, 21, 40, 41, 42])
    expect(pickTurns(turns, { q: '"ray tracing"', around: 0 }).turns.map((t) => t.i)).toEqual([20])
    expect(pickTurns(turns, { q: 'nowhere' })).toEqual({ turns: [], matches: 0 })
  })

  it('cuts long turns and says how much is left', () => {
    const long = [{ i: 0, who: 'agent' as const, text: 'x'.repeat(5000) }]
    const t = pickTurns(long, { chars: 300 }).turns[0]!.text
    expect(t.startsWith('x'.repeat(300))).toBe(true)
    expect(t).toMatch(/… \(4700 more characters\)$/)
  })

  it('reads patch file names', () => {
    expect(patchFiles('*** Begin Patch\n*** Update File: a.rs\n*** Move to: b.rs\n*** Delete File: c.rs\n*** End Patch')).toEqual(['a.rs', 'b.rs', 'c.rs'])
  })
})
