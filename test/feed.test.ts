import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CHAT_FIRST, ChatFeed, describeTool, FeedFile, glanceOf, lastOf, toolName, uploadId } from '../src/main/hub/feed'
import { plainText } from '../src/renderer/src/lib/plain'
import { screenMenu } from '../src/main/hub/menu'
import { cleanSpeechUrl, defaultSpeech, speechInfo, transcribe } from '../src/main/hub/speech'
import { composeMessage, splitMessage } from '../src/shared/say'

const claude = (...rows: object[]): ChatFeed => {
  const f = new ChatFeed('claude')
  for (const r of rows) f.line(JSON.stringify(r))
  return f
}
const codex = (...rows: object[]): ChatFeed => {
  const f = new ChatFeed('codex')
  for (const r of rows) f.line(JSON.stringify(r))
  return f
}
const at = '2026-12-12T10:00:00.000Z'

describe('a message and what goes with it', () => {
  it('comes apart the way it was put together', () => {
    const files = ['/data/up/0123456789ab-a.png', '/home/First Last/x.pdf']
    const raw = composeMessage('Look at this\n\nplease', files, { at: true, brief: true })
    expect(raw).toContain('- @/data/up/0123456789ab-a.png')
    expect(raw).toContain('- @"/home/First Last/x.pdf"')
    expect(splitMessage(raw)).toEqual({ text: 'Look at this\n\nplease', paths: files, voice: true })
    expect(splitMessage(composeMessage('', files.slice(0, 1)))).toEqual({ text: '', paths: files.slice(0, 1), voice: false })
    // Your own list isn't ours.
    expect(splitMessage('Attached:\nnothing')).toEqual({ text: 'Attached:\nnothing', paths: [], voice: false })
  })
})

describe('Claude Code’s conversation', () => {
  it('shows what was said and done, and updates a command when it ends', () => {
    const f = claude(
      { type: 'user', timestamp: at, message: { role: 'user', content: 'Run the tests' } },
      { type: 'assistant', timestamp: at, message: { content: [{ type: 'thinking', thinking: 'hm' }] } },
      { type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: 'Running **them**.' }] } },
      { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }] } }
    )
    expect(f.take().map((x) => [x.k, x.text, x.state])).toEqual([
      ['you', 'Run the tests', undefined],
      ['agent', 'Running **them**.', undefined],
      ['tool', 'Run tests', 'running']
    ])
    f.line(JSON.stringify({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: '\x1b[31m1 failed\x1b[0m' }] } }))
    expect(f.take()).toMatchObject([{ id: 2, state: 'failed', out: '1 failed', detail: 'npm test' }])
    expect(f.take()).toEqual([])
  })

  it('leaves out what nobody said, and keeps what you typed while it worked', () => {
    const f = claude(
      { type: 'user', isMeta: true, message: { content: 'Caveat: …' } },
      { type: 'user', message: { content: '<system-reminder>x</system-reminder>' } },
      { type: 'user', isSidechain: true, message: { content: 'helper prompt' } },
      { type: 'user', message: { content: '<command-name>/compact</command-name>\n<command-args>keep tests</command-args>' } },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: 'also fix the header', commandMode: 'prompt', origin: { kind: 'human' } } },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: 'done', commandMode: 'task-notification', origin: { kind: 'task-notification' } } },
      { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
      { type: 'user', message: { content: '<pasted_content id="1a">\nship it\n</pasted_content>' } }
    )
    expect(f.items.map((x) => [x.k, x.text])).toEqual([
      ['note', '/compact keep tests'],
      ['you', 'also fix the header'],
      ['note', 'You stopped it'],
      ['you', 'ship it']
    ])
  })

  it('shows an edit as its changed lines', () => {
    const f = claude(
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: '/p/src/a.ts', old_string: 'a', new_string: 'b\nc' } }] } },
      { type: 'user', toolUseResult: { structuredPatch: [{ lines: [' x', '-a', '+b', '+c'] }] }, message: { content: [{ type: 'tool_result', tool_use_id: 'e', content: 'ok' }] } }
    )
    expect(f.items[0]).toMatchObject({ tool: 'edit', text: 'a.ts', detail: '/p/src/a.ts', state: 'done', added: 2, removed: 1, diff: [' x', '-a', '+b', '+c'] })
    expect(f.items[0]!.out).toBeUndefined()
  })

  it('names files this line received, and only those', () => {
    const f = new ChatFeed('claude', uploadId('/data/uploads/line1'))
    f.line(JSON.stringify({ type: 'user', message: { content: composeMessage('See', ['/data/uploads/line1/0123456789ab-shot.png', '/data/uploads/line2/0123456789ab-x.png'], { at: true }) } }))
    expect(f.items[0]!.files).toEqual([
      { name: 'shot.png', image: true, id: '0123456789ab' },
      { name: 'x.png', image: true, id: undefined }
    ])
  })

  it('describes tools in a few words', () => {
    expect(toolName('mcp__switchboard__switchboard_send')).toBe('Switchboard: send')
    expect(describeTool('WebFetch', { url: 'https://www.example.com/a' })).toMatchObject({ tool: 'web', text: 'example.com/a' })
    expect(describeTool('Write', { file_path: 'C:\\p\\b.md', content: 'x\ny\n' })).toMatchObject({ tool: 'edit', text: 'b.md', added: 2, removed: 0 })
  })
})

describe('Codex’s conversation', () => {
  const user = (t: string): object => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: t }] } } })
  const userR = (t: string): object => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } })
  const agent = (t: string): object => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: t }] } } })
  const agentR = (t: string): object => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t }] } })

  it('says each thing once, however many ways it’s written down', () => {
    const f = codex(userR('# AGENTS.md instructions for /p'), userR('yes'), user('yes'), agent('Done.'), agentR('Done.'), user('yes'), userR('yes'), agentR('Done.'), agent('Done.'))
    expect(f.items.map((x) => `${x.k}:${x.text}`)).toEqual(['you:yes', 'agent:Done.', 'you:yes', 'agent:Done.'])
  })

  it('shows a command from its start to its exit code', () => {
    const f = codex({ type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c', arguments: '{"command":["bash","-lc","npm test"]}' } })
    expect(f.items).toMatchObject([{ text: 'npm test', state: 'running' }])
    f.line(JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['bash', '-lc', 'npm test'], aggregated_output: 'bad', exit_code: 1 } } }))
    expect(f.items).toMatchObject([{ text: 'npm test', state: 'failed', out: 'bad' }])
  })
})

describe('following a file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-feed-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
  const row = (t: string): string => `${JSON.stringify({ type: 'user', message: { content: t } })}\n`

  it('reads only what’s new, whole lines at a time, and starts over when the file shrinks', async () => {
    const file = path.join(dir, 'a.jsonl')
    fs.writeFileSync(file, row('one'))
    const f = new FeedFile('claude', file)
    expect(await f.poll()).toMatchObject({ reset: true, more: false, items: [{ text: 'one' }] })
    expect(await f.poll()).toBeNull()
    // Cut in the middle of a character: nothing yet, then the whole line.
    const b = Buffer.from(row('naïve ✓'))
    const cut = b.indexOf(0xc3) + 1
    fs.appendFileSync(file, b.subarray(0, cut))
    expect(await f.poll()).toBeNull()
    fs.appendFileSync(file, b.subarray(cut))
    expect(await f.poll()).toMatchObject({ reset: false, items: [{ id: 1, text: 'naïve ✓' }] })
    fs.writeFileSync(file, row('new'))
    expect(await f.poll()).toMatchObject({ reset: true, items: [{ id: 0, text: 'new' }] })
  })

  it('starts a long conversation near its end, and goes back when asked', async () => {
    const file = path.join(dir, 'b.jsonl')
    fs.writeFileSync(file, Array.from({ length: 500 }, (_, i) => row(`m${i}`)).join(''))
    const f = new FeedFile('claude', file, undefined, 8000)
    const a = (await f.poll())!
    expect(a.more).toBe(true)
    expect(a.items.at(-1)!.text).toBe('m499')
    f.earlier()
    expect((await f.poll())!.items.length).toBeGreaterThan(a.items.length)
  })
})

describe('where a paused line left off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-glance-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
  const you = (t: string): object => ({ type: 'user', timestamp: at, message: { role: 'user', content: t } })
  const said = (t: string): object => ({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: t }] } })
  const ran = (n: number, out = ''): object => ({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: `echo ${n}${out}` } }] } })

  it('is your last message and the reply after it, with what was done in between', () => {
    const g = glanceOf(claude(you('first'), said('old answer'), you('Fix the login bug'), ran(1), ran(2), said('Fixed: the token expired early. ' + 'x'.repeat(2000))).items)!
    expect(g.you).toEqual({ text: 'Fix the login bug', at: Date.parse(at) })
    expect(g.answered).toBe(true)
    expect(g.tools).toBe(2)
    expect(g.agent!.text.startsWith('Fixed: the token expired early.')).toBe(true)
    expect(g.agent!.text.length).toBeLessThanOrEqual(1501)
    expect(g.agent!.text.endsWith('…')).toBe(true)
  })

  it('says when it was stopped before replying, and is nothing for an empty conversation', () => {
    const g = glanceOf(claude(you('first'), said('old answer'), you('Now deploy it'), ran(1)).items)!
    expect([g.you!.text, g.answered, g.tools]).toEqual(['Now deploy it', false, 1])
    expect(glanceOf([])).toBeNull()
  })

  it('reads only the end of a long transcript, going back only until both turn up', async () => {
    const file = path.join(dir, 'long.jsonl')
    const pad = ` ${'y'.repeat(1000)}`
    const rows = [you('the very first message'), said('hello'), you('Refactor the parser'), ...Array.from({ length: 400 }, (_, i) => ran(i, pad)), said('Done: the parser is split in three.')]
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const g = (await new FeedFile('claude', file, undefined, 4000).glance())!
    expect([g.you!.text, g.agent!.text, g.answered, g.tools]).toEqual(['Refactor the parser', 'Done: the parser is split in three.', true, 400])
  })
})

describe('a message as a line of preview', () => {
  it('drops Markdown, code and line breaks', () => {
    expect(plainText('## Done\n\n**Fixed** the `login` bug, see [the PR](https://x.y/1).\n\n```ts\nconst a = 1\n```\n- one\n- two')).toBe('Done Fixed the login bug, see the PR. [code] one two')
    expect(plainText('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('| a | b | | 1 | 2 |')
  })
})

describe('a question on the screen', () => {
  it('reads Claude Code’s permission menu with its command', () => {
    const m = screenMenu(`● I'll push it.
────────────────────────────────────────
 Bash command

   git push origin main
   Push to the remote

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for git push commands in
      /home/me/app
   3. No, and tell Claude what to do differently (esc)

 Esc to cancel · Tab to amend`.split('\n'))
    expect(m).toMatchObject({ question: 'Do you want to proceed?', at: 0, numbered: true })
    expect(m!.options.map((o) => o.label)).toEqual(['Yes', "Yes, and don't ask again for git push commands in", 'No, and tell Claude what to do differently (esc)'])
    expect(m!.options[1]!.desc).toBe('/home/me/app')
    expect(m!.context).toContain('git push origin main')
    expect(m!.context).not.toContain("I'll push it")
  })

  it('reads a question with descriptions and a rule before its last option', () => {
    const m = screenMenu(`──────────────────────────
 ☐ Library

Which date library?

  1. date-fns
     Small, functions only
❯ 2. Temporal
     Built in
  3. Type something.
──────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel`.split('\n'))
    expect(m).toMatchObject({ question: 'Which date library?', at: 1 })
    expect(m!.options).toEqual([{ label: 'date-fns', desc: 'Small, functions only' }, { label: 'Temporal', desc: 'Built in' }, { label: 'Type something.' }, { label: 'Chat about this' }])
  })

  it('reads a boxed Codex question and a menu without numbers', () => {
    expect(screenMenu('  Would you like to run the following command?\n\n  $ npm i\n\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel'.split('\n'))).toMatchObject({ options: [{ label: 'Yes, proceed (y)' }, { label: /No, and/ }] as never })
    const trust = screenMenu(' Is this a project you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel'.split('\n'))
    expect(trust).toMatchObject({ question: 'Is this a project you trust?', at: 0, numbered: false, options: [{ label: 'No, exit' }, { label: 'Yes, I trust this folder' }] })
  })

  it('reads Codex’s question, which comes before the command', () => {
    // As Codex 0.177.3 draws it.
    const m = screenMenu(
      `• I’ll run the requested command.

    ▸ 2 tool calls · Running touch a.txt

  Would you like to run the following command?

  Environment: local

  Reason: May I create a.txt?

  $ touch a.txt

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`touch a.txt\` (p)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel`.split('\n')
    )
    expect(m?.question).toBe('Would you like to run the following command?')
    expect(m?.context).toBe('Environment: local\n\nReason: May I create a.txt?\n\n$ touch a.txt')
    expect(m?.options).toHaveLength(3)
  })

  it('reads the command between dashed lines, and a choice that takes two rows', () => {
    // As Claude Code 2.1.346 draws it.
    const solid = '─'.repeat(64)
    const dashed = '╌'.repeat(64)
    const m = screenMenu(
      `● Bash(git push)
  ⎿  Waiting…
${solid}
 Bash command
 Send the branch
${dashed}
 git push origin main --force
${dashed}
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to /home/someone/projects/sto
      refront from this project
   3. No
 tab to amend · esc to cancel`.split('\n')
    )
    expect(m?.context).toContain('git push origin main --force')
    expect(m?.context).toContain('Send the branch')
    expect(m?.context).not.toContain('Waiting')
    expect(m?.options.map((o) => o.label)).toEqual(['Yes', 'Yes, and always allow access to /home/someone/projects/storefront from this project', 'No'])
  })

  it('marks tick boxes as more than one tap can answer', () => {
    expect(screenMenu('Which ones?\n\n❯ 1. [ ] A\n  2. [✓] B\n\nEnter to select · Esc to cancel'.split('\n'))?.multi).toBe(true)
  })

  it('isn’t fooled by lists in a reply or text being typed', () => {
    // A reply that ends in a question, with the empty input box below.
    expect(screenMenu('● Which one?\n\n  1. A\n  2. B\n\n──────────\n❯ \n──────────\n  ? for shortcuts'.split('\n'))).toBeNull()
    // A list typed into the input box.
    expect(screenMenu('● Done?\n\n──────────────\n❯ 1. do this\n  2. do that\n──────────────\n  ? for shortcuts'.split('\n'))).toBeNull()
    // Your message further up, the agent at work below it.
    expect(screenMenu('❯ 1. do this\n  2. do that\n\n● On it.\n\n✻ Working… (esc to interrupt)\n\n────────\n❯ \n────────'.split('\n'))).toBeNull()
    expect(screenMenu([])).toBeNull()
  })
})

describe('speech to text', () => {
  it('cleans the server address and never tells the key', () => {
    expect(cleanSpeechUrl('')).toBe('https://api.openai.com/v1')
    expect(cleanSpeechUrl('mac-studio:8000')).toBe('http://mac-studio:8000/v1')
    expect(cleanSpeechUrl('https://api.groq.com/openai/v1/')).toBe('https://api.groq.com/openai/v1')
    expect(cleanSpeechUrl('https://me:pw@host')).toBeNull()
    expect(speechInfo(defaultSpeech())).toEqual({ url: 'https://api.openai.com/v1', hasKey: false, ready: false, model: 'gpt-transcribe' })
    expect(JSON.stringify(speechInfo({ ...defaultSpeech(), key: 'sk-secret' }))).not.toContain('sk-secret')
    // Your own server needs no key.
    expect(speechInfo({ ...defaultSpeech(), url: 'http://mac:8000/v1' }).ready).toBe(true)
  })

  it('sends the recording and explains a refusal', async () => {
    let sent: { url: string; form: FormData; auth?: string } | undefined
    const go = (async (url: string, init: RequestInit) => {
      sent = { url, form: init.body as FormData, auth: (init.headers as Record<string, string>).Authorization }
      return new Response('{"text":" hello "}')
    }) as unknown as typeof fetch
    expect(await transcribe({ ...defaultSpeech(), key: 'k' }, Buffer.from('x'), 'audio/mp4', go)).toBe('hello')
    expect(sent).toMatchObject({ url: 'https://api.openai.com/v1/audio/transcriptions', auth: 'Bearer k' })
    expect(sent!.form.get('model')).toBe('gpt-transcribe')
    expect((sent!.form.get('file') as File).name).toBe('speech.m4a')
    const no = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
    await expect(transcribe({ ...defaultSpeech(), key: 'k' }, Buffer.from('x'), 'audio/webm', no)).rejects.toThrow(/didn’t accept the key/)
  })
})

describe('lastOf', () => {
  const items = (n: number) => Array.from({ length: n }, (_, id) => ({ id, k: 'agent' as const, text: `reply ${id}` }))
  it('sends the newest entries of a long conversation, and says there are more', () => {
    const u = lastOf({ reset: true, items: items(2038), more: false }, CHAT_FIRST)
    expect(u.items).toHaveLength(CHAT_FIRST)
    expect(u.items[0]!.id).toBe(2038 - CHAT_FIRST)
    expect(u.more).toBe(true)
  })
  it('leaves short conversations and new entries alone', () => {
    const short = { reset: true, items: items(12), more: false }
    expect(lastOf(short, CHAT_FIRST)).toBe(short)
    const fresh = { reset: false, items: items(900), more: false }
    expect(lastOf(fresh, CHAT_FIRST)).toBe(fresh)
  })
})
