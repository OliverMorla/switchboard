import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { Chats, type ChatRoot } from '../src/main/hub/chats'
import { ocLayout, ocParts } from '../src/main/hub/opencodeDb'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-opencode-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
const j = (o: unknown): string => JSON.stringify(o)

/**
 * OpenCode 2.4's tables as it creates them (only the columns Switchboard reads, and what NOT NULL
 * needs), with a real session: "Hi", a reasoning part and the reply. Paths and ids are made up.
 */
function openCode2(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'opencode.db'))
  db.exec(`
    CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL,
      cost real DEFAULT 0 NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
    CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL,
      PRIMARY KEY (message_id, ordinal));
  `)
  const s = 'ses_d5ba23377ffe3K56HXzIaVcsWs'
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, NULL)').run(s, 'prj', 'hi', 'C:/w/general', 'Greeting', '2.4.5', 1798053940365, 1798053944883)
  const msg = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)')
  const part = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, NULL, ?, ?, ?)')
  msg.run('msg_1', s, 'user', 4, 1798053940414, 1798053940414, j({ time: { created: 1798053940414 }, text: 'Hi', files: [], agents: [] }))
  msg.run('msg_2', s, 'assistant', 7, 1798053940430, 1798053944883, j({ time: { created: 1798053940430 }, agent: 'build', model: { id: 'kimi-k3.1-pro', providerID: 'opencode-go' }, content: [], finish: 'stop', cost: 0.25 }))
  part.run('msg_2', s, 0, 'reasoning', 1798053944342, 1798053944880, j({ type: 'reasoning', text: 'I need to respond to "Hi".' }))
  part.run('msg_2', s, 1, 'text', 1798053944880, 1798053944880, j({ type: 'text', text: 'Hi! What would you like to work on?' }))
  msg.run('msg_3', s, 'idle', 15, 1798053944888, 1798053944888, j({ time: { created: 1798053944888 }, outcome: 'succeeded' }))
  // A second turn: a shell command, then a reply that ran into a usage limit.
  msg.run('msg_4', s, 'user', 16, 1798053950000, 1798053950000, j({ time: { created: 1798053950000 }, text: 'What branch am I on?', files: [] }))
  msg.run('msg_5', s, 'system', 17, 1798053950001, 1798053950001, j({ metadata: { notice: 'instructions' }, text: 'The instructions changed.' }))
  msg.run('msg_6', s, 'assistant', 18, 1798053950002, 1798053951000,
    j({ time: { created: 1798053950002 }, content: [], finish: 'error', error: { type: 'provider.go-limit', message: 'OpenCode Go 5 hour usage limit reached.', status: 429 } }))
  part.run('msg_6', s, 0, 'tool', 1798053950100, 1798053950900,
    j({ type: 'tool', id: '1', name: 'shell', state: { status: 'completed', input: { command: 'git branch --show-current', workdir: 'C:\\w\\general' }, content: [{ type: 'text', text: 'main\r\n' }], metadata: { exit: 0 } } }))
  part.run('msg_6', s, 1, 'tool', 1798053950200, 1798053950950,
    j({ type: 'tool', id: '2', name: 'read', state: { status: 'completed', input: { path: 'C:\\w\\general\\README.md' }, content: [{ type: 'text', text: '# Readme' }] } }))
  db.close()
  return s
}

/** OpenCode 1's tables, which older installs still have. */
function openCode1(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'opencode.db'))
  db.exec(`
    CREATE TABLE session (id text PRIMARY KEY, parent_id text, directory text NOT NULL, title text, time_created integer, time_updated integer, time_archived integer);
    CREATE TABLE message (id text PRIMARY KEY, session_id text, time_created integer, data text);
    CREATE TABLE part (id text PRIMARY KEY, message_id text, session_id text, time_created integer, data text);
  `)
  const s = 'ses_old'
  db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?, ?, NULL)').run(s, '/w/old', 'Old chat', 1000, 3000)
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m1', s, 1000, j({ role: 'user' }))
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m2', s, 2000, j({ role: 'assistant', cost: 0.5 }))
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('p1', 'm1', s, 1000, j({ type: 'text', text: 'Tidy the CSS' }))
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('p2', 'm2', s, 2000, j({ type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'npm run build' }, output: 'built' } }))
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('p3', 'm2', s, 2001, j({ type: 'text', text: 'Tidied.' }))
  db.close()
  return s
}

describe('OpenCode 2 conversations (session_v2, session_message, session_part)', () => {
  const dir = path.join(tmp, 'v2', 'opencode')
  const id = openCode2(dir)
  const root: ChatRoot = { agent: 'opencode', where: 'local', dir }
  const chats = new Chats(path.join(tmp, 'v2-copies'))

  it('lists the session, with what you typed', async () => {
    const list = await chats.list([root])
    expect(list).toMatchObject([{ id, agent: 'opencode', title: 'Greeting', prompt: 'Hi', last: 'What branch am I on?', cwd: 'C:/w/general', messages: 2 }])
    expect(await chats.locate('opencode', [root], id)).toEqual({ file: path.join(dir, 'opencode.db'), dir, db: true })
  })

  it('feeds the phone the agent’s replies, not only what you typed', async () => {
    const feed = chats.openCodeFeed(dir, id, () => undefined)
    const u = await feed.poll()
    expect(u?.reset).toBe(true)
    expect(u!.items.map(({ k, text, tool, state, out }) => ({ k, text, ...(tool ? { tool, state } : {}), ...(out ? { out } : {}) }))).toEqual([
      { k: 'you', text: 'Hi' },
      { k: 'agent', text: 'Hi! What would you like to work on?' },
      { k: 'you', text: 'What branch am I on?' },
      { k: 'tool', tool: 'run', state: 'done', text: 'git branch --show-current', out: 'main' },
      { k: 'tool', tool: 'read', state: 'done', text: 'README.md' },
      { k: 'note', text: 'OpenCode Go 5 hour usage limit reached.' }
    ])
    // Nothing changed: nothing to send.
    expect(await feed.poll()).toBeNull()
  })

  it('sends a reply that arrives later as a change', async () => {
    const d2 = path.join(tmp, 'v2-live', 'opencode')
    const s = openCode2(d2)
    const feed = chats.openCodeFeed(d2, s, () => undefined)
    const first = await feed.poll()
    const db = new DatabaseSync(path.join(d2, 'opencode.db'))
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_7', s, 'user', 30, 1798053960000, 1798053960000, j({ text: 'Thanks' }))
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_8', s, 'assistant', 31, 1798053960001, 1798053960001, j({ content: [] }))
    db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, NULL, ?, ?, ?)').run('msg_8', s, 0, 'text', 1798053960500, 1798053960500, j({ type: 'text', text: 'You’re welcome.' }))
    db.close()
    // The file's time must move for the hub to look again.
    fs.utimesSync(path.join(d2, 'opencode.db'), new Date(), new Date(Date.now() + 5000))
    const next = await feed.poll()
    expect(next?.reset).toBe(false)
    expect(next!.items.map((x) => [x.k, x.text])).toEqual([
      ['you', 'Thanks'],
      ['agent', 'You’re welcome.']
    ])
    expect(feed.all().items).toHaveLength(first!.items.length + 2)
  })

  it('reads the conversation back for agents, with its files and commands', async () => {
    const [c] = await chats.list([root])
    const r = await chats.read(c!)
    expect(r.turns.map((t) => [t.who, t.text])).toEqual([
      ['you', 'Hi'],
      ['agent', 'Hi! What would you like to work on?'],
      ['you', 'What branch am I on?']
    ])
    expect(r.commands).toEqual(['git branch --show-current'])
    expect(r.files.map((f) => f.path)).toEqual(['C:\\w\\general\\README.md'])
  })

  it('finds words said by either side, and counts what replies cost', async () => {
    const list = await chats.list([root])
    expect((await chats.searchText(list, 'work on')).hits.get(`opencode:local:${id}`)).toMatch(/work on/)
    expect((await chats.searchText(list, 'branch')).hits.get(`opencode:local:${id}`)).toMatch(/branch/)
    expect(await chats.openCodeCost(dir, 'local', 0)).toBe(0.25)
  })
})

describe('OpenCode 1 conversations still read the same', () => {
  const dir = path.join(tmp, 'v1', 'opencode')
  const id = openCode1(dir)
  const chats = new Chats(path.join(tmp, 'v1-copies'))

  it('lists, feeds and costs as before', async () => {
    expect(await chats.list([{ agent: 'opencode', where: 'local', dir }])).toMatchObject([{ id, title: 'Old chat', prompt: 'Tidy the CSS' }])
    const u = await chats.openCodeFeed(dir, id, () => undefined).poll()
    expect(u!.items.map((x) => [x.k, x.text])).toEqual([
      ['you', 'Tidy the CSS'],
      ['tool', 'npm run build'],
      ['agent', 'Tidied.']
    ])
    expect(await chats.openCodeCost(dir, 'local', 0)).toBe(0.5)
  })

  it('tells the layouts apart, and reads neither from a database that isn’t OpenCode’s', () => {
    const v1 = new DatabaseSync(path.join(dir, 'opencode.db'))
    const v2 = new DatabaseSync(path.join(tmp, 'v2', 'opencode', 'opencode.db'))
    const other = new DatabaseSync(':memory:')
    expect([ocLayout(v1), ocLayout(v2), ocLayout(other)]).toEqual([1, 2, null])
    expect(ocParts(v2, 'nope')).toEqual([])
    for (const d of [v1, v2, other]) d.close()
  })
})
