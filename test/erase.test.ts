// Deleting chats for good (erase.ts, storage.ts, claude-traces.ts). Made-up chats in temporary folders only.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Chats } from '../src/main/hub/chats'
import { forgetPrompts, runningClaude } from '../src/main/hub/claude-traces'
import { cleanRef, Eraser, type EraseLine } from '../src/main/hub/erase'
import { Family } from '../src/main/hub/family'
import { History } from '../src/main/hub/history'
import { Removed } from '../src/main/hub/removed'
import { chatsOf, deleteChats, measureChats } from '../src/main/hub/storage'
import { LineStore } from '../src/main/hub/store'

const tmp = (n: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `sb-${n}-`))
const put = (f: string, text = 'x', ageMin = 0): string => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, text)
  const t = Date.now() / 1000 - ageMin * 60
  fs.utimesSync(f, t, t)
  return f
}
const uuid = (n: number): string => `${String(n).repeat(8).slice(0, 8)}-1111-4222-8333-444444444444`
const here = (f: string): boolean => fs.existsSync(f)

/** A `~/.claude` with made-up chats. */
function claudeHome() {
  const dir = path.join(tmp('claude'), '.claude')
  const slug = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')
  const chat = (id: string, cwd: string, o: { title?: string; ageMin?: number; more?: string; sdk?: boolean } = {}): string => {
    const line = { type: 'user', cwd, sessionId: id, ...(o.sdk && { entrypoint: 'sdk-cli' }), message: { role: 'user', content: o.title ?? `Chat ${id.slice(0, 4)}` }, timestamp: '2026-11-01T10:00:00.000Z' }
    return put(path.join(dir, 'projects', slug(cwd), `${id}.jsonl`), `${JSON.stringify(line)}\n${o.more ?? ''}`, o.ageMin ?? 60)
  }
  const prompt = (id: string, project: string, display: string, hash?: string): string => JSON.stringify({ display, pastedContents: hash ? { 1: { id: 1, type: 'text', contentHash: hash } } : {}, timestamp: 1, project, sessionId: id })
  const history = (...l: string[]): void => void put(path.join(dir, 'history.jsonl'), l.map((x) => `${x}\n`).join(''))
  const recall = (): string[] => fs.readFileSync(path.join(dir, 'history.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { display: string }).display)
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true })
  return { dir, slug, chat, prompt, history, recall }
}

/** An Eraser over one home, with these lines; what it dropped is in `dropped`. */
function eraser(dir: string, lines: EraseLine[] = [], o: { codex?: string; codexOk?: boolean } = {}) {
  const roots = [{ agent: 'claude' as const, where: 'local' as const, dir }, ...(o.codex ? [{ agent: 'codex' as const, where: 'local' as const, dir: o.codex }] : [])]
  const dropped: string[] = []
  const asked: string[] = []
  const places: string[] = []
  const e = new Eraser({
    folders: async () => roots.map((r) => ({ ...r, label: r.agent === 'claude' ? 'Claude Code' : 'Codex', canDelete: true })),
    roots: async () => roots,
    chats: new Chats(tmp('db')),
    lines: () => lines,
    codexDelete: async (f) => async (id) => {
      asked.push(id)
      if (o.codexOk === false) return false
      for (const c of await chatsOf(f)) if (c.id === id) fs.rmSync(c.file)
      return true
    },
    dropLines: (_p, ids) => void dropped.push(...ids),
    dropPlace: async (_p, _w, d) => void places.push(d)
  })
  return { e, dropped, asked, places }
}
const line = (o: Partial<EraseLine> & { id: string; chats: string[] }): EraseLine => ({ personId: 'me', name: o.id, title: o.id, kind: 'claude', where: 'local', alive: false, ...o })
const ref = (id: string, more = {}) => ({ agent: 'claude', where: 'local', id, ...more })

describe('what belongs to a Claude Code chat', () => {
  it('takes everything kept under its id, and never memory or another chat’s', async () => {
    const h = claudeHome()
    const [a, b] = [uuid(1), uuid(2)]
    const p = path.join(h.dir, 'projects', h.slug('/w/shop'))
    h.chat(a, '/w/shop')
    h.chat(b, '/w/shop')
    const mine = [
      put(path.join(p, a, 'subagents', 'agent-1.jsonl')),
      ...['file-history', 'tasks', 'uploads', 'session-env', 'image-cache', 'dev-mods'].map((d) => put(path.join(h.dir, d, a, '1'))),
      put(path.join(h.dir, 'debug', `${a}.txt`)),
      put(path.join(h.dir, 'usage-data', 'session-meta', `${a}.json`)),
      put(path.join(h.dir, 'todos', `${a}-agent-${a}.json`)),
      put(path.join(p, `${a}.orphaned-1-x.jsonl`)),
      put(path.join(p, `${a}.jsonl.superseded-1`)),
      put(path.join(p, 'agent-abc.jsonl'), JSON.stringify({ isSidechain: true, sessionId: a, type: 'user' }))
    ]
    const others = [put(path.join(p, 'memory', 'MEMORY.md'), 'keep'), put(path.join(h.dir, 'file-history', b, '1')), put(path.join(h.dir, 'debug', `${b}.txt`)), put(path.join(p, 'agent-def.jsonl'), JSON.stringify({ sessionId: b, type: 'user' }))]
    const f = { agent: 'claude' as const, where: 'local' as const, dir: h.dir }
    expect((await measureChats(f)).count).toBe(2)
    const { e } = eraser(h.dir)
    const plan = await e.plan('me', ref(a))
    expect(plan).toMatchObject({ count: 1, chats: [{ id: a, title: 'Chat 1111' }], kept: [], lines: [] })
    expect(mine.every(here)).toBe(true) // looking changes nothing
    const r = await e.run('me', plan.id)
    expect(r).toMatchObject({ count: 1, failed: [], kept: [] })
    expect(mine.filter(here)).toEqual([])
    expect(here(path.join(p, `${a}.jsonl`))).toBe(false)
    expect(others.every(here)).toBe(true)
    expect(here(path.join(p, `${b}.jsonl`))).toBe(true)
  })

  it('never takes a name for a folder it isn’t: memory.jsonl, ..jsonl', async () => {
    const dir = path.join(tmp('claude'), '.claude')
    const p = path.join(dir, 'projects', '-w')
    const keep = put(path.join(p, 'memory', 'MEMORY.md'))
    put(path.join(p, 'memory.jsonl'), 'x', 99999)
    put(path.join(p, '..jsonl'), 'x', 99999)
    put(path.join(p, '...jsonl'), 'x', 99999)
    await deleteChats({ agent: 'claude', where: 'local', dir }, 30, new Set())
    expect(here(keep)).toBe(true)
  })

  it('only takes ids, and only ones the hub finds itself', async () => {
    for (const v of [null, 'x', {}, ref('../../etc'), ref('a/b'), ref(''), { ...ref(uuid(1)), agent: 'shell' }, { ...ref(uuid(1)), where: '/tmp' }]) expect(cleanRef(v)).toBeNull()
    const h = claudeHome()
    h.chat(uuid(1), '/w/shop')
    const { e } = eraser(h.dir)
    await expect(e.plan('me', ref('../memory'))).rejects.toThrow(/isn’t a chat/)
    await expect(e.plan('me', ref(uuid(9)))).rejects.toThrow(/isn’t on this computer/)
    const plan = await e.plan('me', ref(uuid(1)))
    // A plan belongs to who asked for it.
    await expect(e.run('someone-else', plan.id)).rejects.toThrow(/Look at what would be deleted again/)
    await expect(e.run('me', 'made-up')).rejects.toThrow()
    expect(here(path.join(h.dir, 'projects', '-w-shop', `${uuid(1)}.jsonl`))).toBe(true)
  })
})

describe('chats that are open', () => {
  it('stay while a line has them open; ended and removed lines on them go with them', async () => {
    const h = claudeHome()
    const a = uuid(1)
    h.chat(a, '/w/shop', { ageMin: 0 })
    const lines = [line({ id: 'open', chats: [a], alive: true })]
    const { e, dropped } = eraser(h.dir, lines)
    const no = await e.plan('me', ref(a))
    expect(no).toMatchObject({ count: 0, kept: [{ id: a, why: 'It’s open in @open. Pause or end that line first.' }] })
    await expect(e.run('me', no.id)).rejects.toThrow(/open in @open/)

    // Paused: it can go, and takes the line that could no longer resume it.
    lines[0]!.alive = false
    lines.push(line({ id: 'gone', chats: [a], removed: true }), line({ id: 'other', chats: [uuid(5)] }), line({ id: 'codex', kind: 'codex', chats: [a] }))
    const plan = await e.plan('me', ref(a))
    expect(plan.count).toBe(1)
    expect(plan.lines.map((l) => l.id)).toEqual(['open', 'gone'])
    // Resumed between looking and deleting: it stays.
    lines[0]!.alive = true
    await expect(e.run('me', plan.id)).rejects.toThrow(/open in @open/)
    expect(dropped).toEqual([])
    lines[0]!.alive = false
    expect(await e.run('me', plan.id)).toMatchObject({ count: 1, lines: 2 })
    expect(dropped).toEqual(['open', 'gone'])
  })

  it('stay when another profile’s line has them, or a script may be writing them', async () => {
    const h = claudeHome()
    h.chat(uuid(1), '/w/shop')
    h.chat(uuid(2), '/w/shop', { sdk: true, ageMin: 2 })
    const { e } = eraser(h.dir, [line({ id: 'x', personId: 'you', chats: [uuid(1)] })])
    expect((await e.plan('me', ref(uuid(1)))).kept[0]!.why).toMatch(/another profile/)
    expect((await e.plan('me', ref(uuid(2)))).kept[0]!.why).toMatch(/last few minutes.*8 min/)
  })

  it.runIf(process.platform === 'linux')('stay while a Claude Code outside Switchboard has them, and not because of one that crashed', async () => {
    const h = claudeHome()
    for (const i of [1, 2, 3]) h.chat(uuid(i), '/w/shop', { ageMin: 0 })
    const child = spawn('sleep', ['60'])
    try {
      const start = fs.readFileSync(`/proc/${child.pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[19]
      const reg = (pid: number, sessionId: string, procStart?: string): void => void put(path.join(h.dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, procStart }))
      reg(child.pid!, uuid(1), start)
      reg(process.pid, uuid(2), '1') // the number was used again by another program
      reg(99999999, uuid(3), '1')
      expect([...(await runningClaude(h.dir))!]).toEqual([uuid(1)])
      const { e } = eraser(h.dir)
      expect((await e.plan('me', ref(uuid(1)))).kept[0]!.why).toMatch(/outside Switchboard/)
      // Written a moment ago, but certainly closed: no need to wait.
      expect((await e.plan('me', ref(uuid(2)))).count).toBe(1)
    } finally {
      child.kill()
    }
  })
})

describe('a project’s chats', () => {
  it('takes the ones that ran in that folder; inside ones only when asked; nothing beside it', async () => {
    const h = claudeHome()
    h.chat(uuid(1), '/w/shop', { title: 'One' })
    h.chat(uuid(2), '/w/shop')
    h.chat(uuid(3), '/w/shop/api')
    h.chat(uuid(4), '/w/shop-two')
    // Same folder name for Claude Code (`-w-shop-api`), another folder.
    h.chat(uuid(5), '/w/shop-api')
    h.chat(uuid(6), '/w/shop')
    // Nothing said in it: not in any list, still this project's.
    const silent = put(path.join(h.dir, 'projects', '-w-shop', `${uuid(7)}.jsonl`), `${JSON.stringify({ type: 'attachment', cwd: '/w/shop', sessionId: uuid(7) })}\n`, 60)
    h.history(
      h.prompt(uuid(1), '/w/shop', 'one', 'aaaaaaaaaaaaaaaa'),
      h.prompt(uuid(6), '/w/shop', 'still open'),
      h.prompt(uuid(9), '/w/shop', 'its chat was cleaned up long ago', 'bbbbbbbbbbbbbbbb'),
      h.prompt(uuid(3), '/w/shop/api', 'inside'),
      h.prompt(uuid(4), '/w/shop-two', 'beside', 'bbbbbbbbbbbbbbbb')
    )
    const pastes = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'].map((x) => put(path.join(h.dir, 'paste-cache', `${x}.txt`)))
    const { e, places } = eraser(h.dir, [line({ id: 'busy', chats: [uuid(6)], alive: true })])
    const plan = await e.plan('me', ref(uuid(1), { project: true }))
    expect(plan).toMatchObject({ folder: '/w/shop', count: 3, inside: { count: 1 } })
    expect(plan.kept.map((x) => x.id)).toEqual([uuid(6)])

    // One that started since isn't in what was shown, so it stays.
    h.chat(uuid(8), '/w/shop')
    const r = await e.run('me', plan.id)
    expect(r).toMatchObject({ count: 3, prompts: 2, failed: [] })
    expect(r.message).toMatch(/^Deleted 3 chats \(.+\)\. Kept 1: It’s open in @busy/)
    expect(here(silent)).toBe(false)
    const left = fs.readdirSync(path.join(h.dir, 'projects')).flatMap((d) => fs.readdirSync(path.join(h.dir, 'projects', d))).map((n) => n[0]).sort()
    expect(left).toEqual(['3', '4', '5', '6', '8'])
    expect(h.recall()).toEqual(['still open', 'inside', 'beside'])
    // A paste another prompt still uses stays.
    expect(pastes.map(here)).toEqual([false, true])
    // Something stayed, so the folder isn't forgotten.
    expect(places).toEqual([])
    expect(JSON.stringify(r.message)).not.toContain('One')
  })

  it('inside too, and then the empty project folders go but memory stays', async () => {
    const h = claudeHome()
    h.chat(uuid(1), '/w/shop')
    h.chat(uuid(3), '/w/shop/api')
    const memory = put(path.join(h.dir, 'projects', '-w-shop', 'memory', 'MEMORY.md'))
    const { e, places } = eraser(h.dir)
    const plan = await e.plan('me', ref(uuid(1), { project: true, inside: true }))
    expect(plan.count).toBe(2)
    expect(await e.run('me', plan.id)).toMatchObject({ count: 2 })
    expect(fs.readdirSync(path.join(h.dir, 'projects'))).toEqual(['-w-shop'])
    expect(here(memory)).toBe(true)
    expect(places).toEqual(['/w/shop'])
  })

  it('takes Codex’s through its own command, says what it refused, and can leave one agent out', async () => {
    const h = claudeHome()
    h.chat(uuid(1), '/w/shop')
    const codex = tmp('codex')
    const rollout = put(
      path.join(codex, 'sessions', '2026', '11', '01', `rollout-2026-11-01T10-00-00-${uuid(2)}.jsonl`),
      [{ type: 'session_meta', payload: { id: uuid(2), cwd: '/w/shop' } }, { type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } }].map((x) => JSON.stringify(x)).join('\n'),
      60
    )
    const refused = eraser(h.dir, [], { codex, codexOk: false })
    const p1 = await refused.e.plan('me', ref(uuid(1), { project: true, only: 'codex' }))
    expect(p1.chats.map((x) => x.label)).toEqual(['Codex'])
    expect(await refused.e.run('me', p1.id)).toMatchObject({ count: 0, failed: [{ id: uuid(2), why: 'Codex couldn’t delete it.' }] })
    expect(here(rollout)).toBe(true)
    const { e, asked } = eraser(h.dir, [], { codex })
    const p2 = await e.plan('me', ref(uuid(1), { project: true }))
    expect(p2.count).toBe(2)
    expect((await e.run('me', p2.id)).count).toBe(2)
    expect(asked).toEqual([uuid(2)])
    expect(here(rollout)).toBe(false)
  })
})

describe('related chats', () => {
  it('points out handoffs and helpers, and only deletes the ones picked', async () => {
    const h = claudeHome()
    for (const i of [1, 2, 3, 4]) h.chat(uuid(i), `/w/p${i}`)
    const lines = [line({ id: 'lead', chats: [uuid(1)], handedTo: 'next' }), line({ id: 'next', chats: [uuid(2)], removed: true }), line({ id: 'kid', chats: [uuid(3)], parentChat: uuid(1) })]
    const { e, dropped } = eraser(h.dir, lines)
    const plan = await e.plan('me', ref(uuid(1)))
    expect(plan.related.map((r) => [r.id, r.why])).toEqual([
      [uuid(2), '@lead handed its work to it.'],
      [uuid(3), 'From @kid, a line it opened.']
    ])
    expect(plan.notes.join(' ')).toMatch(/handoff brief/)
    // One that isn't related can't be slipped in.
    expect(await e.run('me', plan.id, [ref(uuid(2)), ref(uuid(4))])).toMatchObject({ count: 2 })
    expect(dropped.sort()).toEqual(['lead', 'next'])
    expect(fs.readdirSync(path.join(h.dir, 'projects')).sort()).toEqual(['-w-p3', '-w-p4'])
  })

  it('says when Remote Control may have left a copy online', async () => {
    const h = claudeHome()
    h.chat(uuid(1), '/w/a', { more: `${JSON.stringify({ type: 'bridge-session', sessionId: uuid(1), bridgeSessionId: 'cse_x' })}\n` })
    h.chat(uuid(2), '/w/b')
    const { e } = eraser(h.dir)
    expect((await e.plan('me', ref(uuid(1)))).notes[0]).toMatch(/claude\.ai\/code/)
    expect((await e.plan('me', ref(uuid(2)))).notes.join()).not.toMatch(/claude\.ai\/code/)
  })
})

describe('Claude Code’s prompt recall', () => {
  it('loses only those prompts, keeps every other byte and the file’s permissions', async () => {
    const h = claudeHome()
    const odd = '{"display":"caf\u00e9 \u2028 not closed"'
    h.history(h.prompt('keep', '/w', 'first'), h.prompt('drop', '/w', 'secret one'), odd, h.prompt('drop', '/w', 'secret two'), h.prompt('keep', '/w', 'last é'))
    const file = path.join(h.dir, 'history.jsonl')
    fs.chmodSync(file, 0o600)
    const ino = fs.statSync(file).ino
    expect(await forgetPrompts(h.dir, (id) => id === 'drop')).toBe(2)
    expect(fs.readFileSync(file, 'utf8')).toBe([h.prompt('keep', '/w', 'first'), odd, h.prompt('keep', '/w', 'last é')].map((x) => `${x}\n`).join(''))
    expect(fs.statSync(file).ino).toBe(ino)
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(here(`${file}.lock`)).toBe(false)
    expect(await forgetPrompts(h.dir, () => false)).toBe(0)
    expect(await forgetPrompts(tmp('none'), () => true)).toBe(0)
  })

  it('waits for Claude Code’s lock, gives up without touching anything, and takes over one left by a crash', async () => {
    const h = claudeHome()
    h.history(h.prompt('drop', '/w', 'x'))
    const lock = path.join(h.dir, 'history.jsonl.lock')
    fs.mkdirSync(lock)
    expect(await forgetPrompts(h.dir, () => true, 300)).toBeNull()
    expect(h.recall()).toEqual(['x'])
    expect(here(lock)).toBe(true)
    const old = Date.now() / 1000 - 60
    fs.utimesSync(lock, old, old)
    expect(await forgetPrompts(h.dir, () => true, 300)).toBe(1)
    expect(here(lock)).toBe(false)
  })

  it('loses nothing another Claude Code adds at the same time', async () => {
    const h = claudeHome()
    h.history(...Array.from({ length: 3000 }, (_, i) => h.prompt(i % 2 ? 'drop' : 'keep', '/w', `old ${i}`)))
    // Another process, adding prompts the way Claude Code does: under the lock.
    const script = `const fs=require('fs');const f=process.argv[1];const l=f+'.lock';let n=0;(function go(){if(n>=200)return;try{fs.mkdirSync(l)}catch{return setTimeout(go,1)};fs.appendFileSync(f,JSON.stringify({display:'new '+n++,project:'/w',sessionId:'keep',pastedContents:{}})+'\\n');fs.rmdirSync(l);setTimeout(go,1)})()`
    const child = spawn(process.execPath, ['-e', script, path.join(h.dir, 'history.jsonl')])
    const over = new Promise((r) => child.on('exit', r))
    let running = true
    void over.then(() => (running = false))
    while (running) {
      fs.mkdirSync(path.join(h.dir, 'x'), { recursive: true })
      expect(await forgetPrompts(h.dir, (id) => id === 'drop')).not.toBeNull()
      await new Promise((r) => setTimeout(r, 5))
    }
    const left = h.recall()
    expect(left.filter((x) => x.startsWith('new'))).toEqual(Array.from({ length: 200 }, (_, i) => `new ${i}`))
    expect(left.filter((x) => x.startsWith('old')).length).toBe(1500)
  }, 60_000)

  it('says so when the prompts couldn’t be taken out', async () => {
    const h = claudeHome()
    h.chat(uuid(1), '/w')
    h.history(h.prompt(uuid(1), '/w', 'x'))
    fs.mkdirSync(path.join(h.dir, 'history.jsonl.lock'))
    const beat = setInterval(() => fs.utimesSync(path.join(h.dir, 'history.jsonl.lock'), new Date(), new Date()), 500)
    try {
      const { e } = eraser(h.dir)
      const r = await e.run('me', (await e.plan('me', ref(uuid(1)))).id)
      expect(r.count).toBe(1)
      expect(r.prompts).toBeUndefined()
      expect(r.notes.join(' ')).toMatch(/still in Claude Code’s prompt recall/)
    } finally {
      clearInterval(beat)
    }
  }, 20_000)
})

describe('forgetting a removed line', () => {
  it('takes its record, screen, output and helper entry, in the copies too, and nobody else’s', () => {
    const dir = tmp('data')
    const store = new LineStore(dir)
    const removed = new Removed(path.join(dir, 'removed.json'), (id) => store.drop(id))
    const rec = (id: string, personId = 'me') => ({ id, personId, name: id, title: `title of ${id}`, base: { command: 'claude' } }) as never
    for (const id of ['aaaa', 'bbbb']) {
      removed.add(rec(id))
      store.saveScreen(id, 'screen')
    }
    removed.add(rec('cccc', 'you'))
    removed.drop('me', ['aaaa', 'cccc', 'nope'])
    expect(removed.all().map((r) => r.id)).toEqual(['bbbb', 'cccc'])
    expect(fs.readFileSync(path.join(dir, 'removed.json'), 'utf8')).not.toContain('title of aaaa')
    expect(fs.readdirSync(path.join(dir, 'screens'))).toEqual(['bbbb.ans'])

    store.save([rec('aaaa'), rec('bbbb')])
    store.save([rec('aaaa'), rec('bbbb')])
    store.saveClean([rec('bbbb')])
    for (const f of ['lines.json', 'lines.json.bak']) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toContain('aaaa')

    const h = new History(path.join(dir, 'history'))
    for (const id of ['aaaa', 'bbbb']) h.append({ sessionId: id, personId: 'me', title: id, name: id, kind: 'claude', createdAt: 1, updatedAt: 1 }, ['secret words'])
    h.removeLine('me', 'aaaa')
    expect(h.search(['me'], 'secret').hits.map((x) => x.sessionId)).toEqual(['bbbb'])
    expect(() => h.removeLine('me', '../bbbb')).toThrow()

    const fam = new Family(path.join(dir, 'family.json'))
    const child = (id: string, parent: string, chat: string, parentChat?: string) => ({ person: 'me', id, parent, chat, parentChat, name: id, kind: 'claude', title: id, where: 'local', at: 1 }) as never
    fam.note(child('aaaa', 'bbbb', 'c1'))
    fam.note(child('dddd', 'aaaa', 'c2', 'c1'))
    fam.dropLines('me', ['aaaa'])
    expect(fam.all('me').map((r) => [r.id, r.parentChat])).toEqual([['dddd', undefined]])
  })
})
