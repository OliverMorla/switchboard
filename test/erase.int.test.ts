// Deleting chats and removed lines through a real hub and the `sb` command. The home folder is a
// temporary one from before the hub loads: nothing here can see a real chat.
import { execFile, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ApprovalInfo, ClientMsg, HubMsg } from '../src/shared/protocol'

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}
const root = path.join(__dirname, '..')
const fake = path.join(__dirname, 'fixtures', 'fake-agent.mjs')
const me = 'aaaaaaaaaa'

async function until<T>(fn: () => T | undefined | false | null, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 40))
  }
}

describe.skipIf(!pty || process.platform === 'win32')('deleting for good, end to end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-erase-'))
  const home = path.join(dir, 'home')
  const data = path.join(dir, 'data')
  const shop = path.join(home, 'shop')
  const claude = path.join(home, '.claude')
  const was = { ...process.env }
  const pushed: string[] = []
  const msgs: HubMsg[] = []
  let hub: import('../src/main/hub/hub').Hub
  let ws: WebSocket
  let rid = 1
  const send = (m: ClientMsg): void => ws.send(JSON.stringify(m))
  const call = async <T extends HubMsg['t']>(m: Record<string, unknown>, t: T): Promise<Extract<HubMsg, { t: T }>> => {
    const id = ++rid
    ws.send(JSON.stringify({ ...m, rid: id }))
    const r = await until(() => msgs.find((x) => 'rid' in x && x.rid === id && (x.t === t || x.t === 'error')))
    if (r.t === 'error') throw new Error((r as { message: string }).message)
    return r as Extract<HubMsg, { t: T }>
  }
  const env = (as?: string): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    if (!as) return e
    const s = hub.sessions.get(as)!
    // As inside a line: the hub's address comes from its own config, the sign-in from the line's key.
    return { PATH: e.PATH, HOME: home, SWITCHBOARD_DATA: data, SWITCHBOARD_INBOX: path.join(data, 'inbox'), SWITCHBOARD_SESSION: as, SWITCHBOARD_KEY: s.key, SWITCHBOARD_NAME: s.name }
  }
  type Ran = { code: number; out: string; err: string }
  const sb = (args: string[], e: NodeJS.ProcessEnv = env()): Promise<Ran> & { child: ChildProcess } => {
    let child!: ChildProcess
    const p = new Promise<Ran>((r) => {
      child = execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: e, cwd: home, timeout: 60_000 }, (err, out, errOut) => r({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out, err: errOut }))
      child.stdin?.end()
    })
    return Object.assign(p, { child })
  }
  const open = async (name: string): Promise<string> => JSON.parse((await sb(['open', 'claude', '--in', 'shop', '--name', name, '--json'])).out).data.id
  const uuid = (n: number): string => `${String(n).repeat(8)}-1111-4222-8333-444444444444`
  const file = (id: string): string => path.join(claude, 'projects', shop.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
  const chat = (id: string, title: string): string => {
    fs.mkdirSync(path.dirname(file(id)), { recursive: true })
    fs.writeFileSync(file(id), `${JSON.stringify({ type: 'user', cwd: shop, sessionId: id, message: { role: 'user', content: title }, timestamp: '2026-11-01T10:00:00.000Z' })}\n`)
    const t = Date.now() / 1000 - 3600
    fs.utimesSync(file(id), t, t)
    return id
  }
  const asking = (): ApprovalInfo[] => (msgs.findLast((m) => m.t === 'approvals') as { list: ApprovalInfo[] } | undefined)?.list ?? []
  /** Everything Switchboard keeps in its data folder, for looking for what should be gone. */
  const kept = (d = data, not: string[] = []): string => fs.readdirSync(d, { withFileTypes: true }).filter((e) => !not.includes(e.name)).map((e) => (e.isDirectory() ? kept(path.join(d, e.name), not) : `${e.name}\n${fs.readFileSync(path.join(d, e.name), 'latin1')}`)).join('\n')

  beforeAll(async () => {
    for (const k of Object.keys(process.env)) if (/^(SWITCHBOARD|CLAUDE|CODEX|XDG)/.test(k)) delete process.env[k]
    process.env.HOME = home
    if (os.homedir() !== home) throw new Error('These tests only run with a temporary home folder.')
    fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true })
    fs.mkdirSync(path.join(shop, '.git'), { recursive: true })
    fs.writeFileSync(path.join(shop, 'package.json'), '{}')
    fs.mkdirSync(data)
    fs.mkdirSync(path.join(dir, 'static'))
    fs.writeFileSync(path.join(dir, 'static', 'index.html'), '<!doctype html><title>t</title>')
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2, token: 'tok', port: 47960, httpsPort: 7996, remote: { enabled: false, mode: 'serve' }, autoContinue: false,
        people: [{ id: me, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: { [me]: { profiles: [{ id: 'claude', name: 'Claude', kind: 'claude', command: process.execPath, args: [fake], color: '#E8875D', enabled: true, agentKeys: true }], defaultProfileId: 'claude', projectRoots: [{ path: shop, where: 'local' }] } }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test', pushPost: async (_u, init) => (pushed.push(String(init.body)), { status: 201 }) })
    await hub.start()
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok`)
    ws.on('message', (raw, bin) => !bin && msgs.push(JSON.parse(String(raw)) as HubMsg))
    await new Promise((r) => ws.once('open', r))
    send({ t: 'signIn', personId: me })
    await until(() => msgs.some((m) => m.t === 'welcome' && m.me))
    await until(() => msgs.some((m) => m.t === 'projects' && m.projects.list.some((p) => p.name === 'shop')))
  }, 30_000)

  afterAll(async () => {
    ws?.close()
    await hub?.stop()
    for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k]
    Object.assign(process.env, was)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('deletes a chat with the ended line on it, and leaves its title nowhere', async () => {
    const id = await open('alpha')
    const s = hub.sessions.get(id)!
    await until(() => s.chatId && s.state === 'idle')
    const secret = 'Zebra merger plans'
    chat(s.chatId!, secret)
    send({ t: 'rename', id, title: secret })
    // Someone else's line, kept: what this one told it goes, what you told it stays.
    const other = await open('keeper')
    await until(() => hub.sessions.get(other)!.state === 'idle')
    expect((await sb(['send', '@alpha', `About the ${secret}`])).code).toBe(0)
    expect((await sb(['send', '@keeper', `${secret}, says alpha`], env(id))).code).toBe(0)
    expect((await sb(['send', '@keeper', 'Water the plants'])).code).toBe(0)
    const log = (): string => fs.readFileSync(path.join(data, 'audit', 'audit.jsonl'), 'utf8')
    await until(() => log().match(/Zebra merger plans/g)?.length === 2)
    await until(() => s.title === secret)
    fs.writeFileSync(path.join(claude, 'history.jsonl'), ['x', s.chatId].map((x) => `${JSON.stringify({ display: `typed in ${x}`, project: shop, sessionId: x, pastedContents: {} })}\n`).join(''))

    // Open in a running line: not now, and it says which.
    const no = await sb(['chats', 'delete', s.chatId!.slice(0, 8), '--yes'])
    expect(no).toMatchObject({ code: 1 })
    expect(no.err).toMatch(/open in @alpha\. Pause or end that line first/)

    send({ t: 'kill', id })
    await until(() => !s.alive)
    const dry = await sb(['chats', 'delete', s.chatId!, '--dry-run'])
    expect(dry.out).toMatch(/This deletes 1 chat[\s\S]*Zebra merger plans[\s\S]*Claude Code · [\s\S]*@alpha[\s\S]*Nothing was deleted/)
    // Nobody at the keyboard and no --yes; then an agent outside any line, which can't say yes for you.
    expect((await sb(['chats', 'delete', s.chatId!])).err).toMatch(/Nothing was deleted\. Add --yes/)
    expect((await sb(['chats', 'delete', s.chatId!, '--yes'], { ...env(), CLAUDECODE: '1' })).err).toMatch(/Nothing was deleted: an agent/)
    expect(fs.existsSync(file(s.chatId!))).toBe(true)
    expect(hub.sessions.has(id)).toBe(true)
    expect(kept()).toContain(secret)

    const r = await sb(['chats', 'delete', s.chatId!, '--yes', '--json'])
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, data: { count: 1, lines: 1, prompts: 1, failed: [] } })
    expect(fs.existsSync(file(s.chatId!))).toBe(false)
    expect(fs.readFileSync(path.join(claude, 'history.jsonl'), 'utf8')).toMatch(/^.*typed in x.*\n$/)
    expect(hub.sessions.has(id)).toBe(false)
    expect((await call({ t: 'removed' }, 'removed')).lines).toEqual([])
    // What the other line was told is on its own screen, saved now and then, and that line stays.
    const left = kept(data, [`${other}.ans`, `${other}.log`])
    expect(left).not.toContain(secret)
    expect(left).not.toContain(s.chatId!)
    expect(left).not.toContain(`${id}.ans`)
    expect(left).not.toContain(`${id}.log`)
    expect(left).toMatch(/Deleted 1 chat for good/)
    expect(log()).toMatch(/Water the plants/)
    expect(log()).not.toMatch(/@alpha/)
    const { AuditLog } = await import('../src/main/hub/audit')
    expect(new AuditLog(path.join(data, 'audit', 'audit.jsonl')).verify()).toBe(-1)
    const told = (await call({ t: 'activity' }, 'activity')).entries
    expect(told.filter((e) => e.kind === 'redacted').length).toBeGreaterThan(2)
    expect(told.find((e) => e.kind === 'redact')?.text).toMatch(/^Redacted \d+ entries about what was deleted$/)
    expect((await sb(['chats', 'delete', s.chatId!, '--yes'])).err).toMatch(/No conversation/)
  }, 60_000)

  it('asks you in Switchboard when an agent in a line wants it, and no flag skips that', async () => {
    const id = await open('agent')
    await until(() => hub.sessions.get(id)!.state === 'idle')
    chat(uuid(1), 'Quarterly numbers')
    chat(uuid(2), 'Second one')
    // Approvals for risky shell steps are off: this asks all the same.
    send({ t: 'setOptions', options: { approvals: { enabled: false } } })
    await until(() => msgs.some((m) => m.t === 'hub' && !m.hub.options.approvals.enabled))

    const denied = sb(['chats', 'delete', uuid(1), '--yes'], env(id))
    const ask = await until(() => asking()[0])
    expect(ask).toMatchObject({ rule: 'forget', line: 'agent', sessionId: id })
    expect(ask.command).toContain('Quarterly numbers')
    expect(fs.existsSync(file(uuid(1)))).toBe(true)
    send({ t: 'approve', id: ask.id, allow: false })
    expect(await denied).toMatchObject({ code: 1 })
    expect((await denied).err).toMatch(/Nothing was deleted\. You said no/)
    expect(fs.existsSync(file(uuid(1)))).toBe(true)

    // Pretending not to be in the line doesn't work either.
    expect((await sb(['chats', 'delete', uuid(1), '--yes'], { ...env(id), SWITCHBOARD_PERSON: 'Ada' })).err).toMatch(/the user is asked/)
    for (const drop of ['SWITCHBOARD_INBOX', 'SWITCHBOARD_KEY', 'SWITCHBOARD_SESSION']) expect((await sb(['chats', 'delete', uuid(1), '--yes'], { ...env(id), [drop]: '' })).err).toMatch(/looks like a Switchboard line/)
    expect(fs.existsSync(file(uuid(1)))).toBe(true)

    // Nor does talking to the hub as `sb` without saying it's in a line, or the older bulk messages.
    const raw = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok&role=cli`)
    const got: HubMsg[] = []
    raw.on('message', (x, bin) => !bin && got.push(JSON.parse(String(x)) as HubMsg))
    await until(() => got.some((m) => m.t === 'welcome' && m.me))
    raw.send(JSON.stringify({ t: 'deletePlan', rid: 1, what: { agent: 'claude', where: 'local', id: uuid(1) } }))
    const plan = await until(() => got.find((m) => m.t === 'deletePlan'))
    raw.send(JSON.stringify({ t: 'deleteChats', rid: 2, plan: (plan as { plan: { id: string } }).plan.id }))
    raw.send(JSON.stringify({ t: 'purgeChats', rid: 3, key: 'claude:local:', days: 0 }))
    raw.send(JSON.stringify({ t: 'forgetRemoved', rid: 4 }))
    await until(() => [2, 3, 4].every((n) => got.some((m) => m.t === 'error' && m.rid === n)))
    raw.close()
    expect(fs.existsSync(file(uuid(1)))).toBe(true)

    // The command that asked stops: so does the question.
    const left = sb(['chats', 'delete', '--project', 'shop', '--yes'], env(id))
    await until(() => asking()[0])
    left.child.kill()
    await until(() => !asking().length)
    expect(fs.existsSync(file(uuid(1)))).toBe(true)

    const all = sb(['chats', 'delete', '--project', 'shop', '--yes', '--json'], env(id))
    const second = await until(() => asking()[0])
    expect(second.command).toMatch(/Quarterly numbers[\s\S]*Second one|Second one[\s\S]*Quarterly numbers/)
    send({ t: 'approve', id: second.id, allow: true })
    expect(JSON.parse((await all).out)).toMatchObject({ ok: true, data: { count: 2 } })
    expect([1, 2].some((n) => fs.existsSync(file(uuid(n))))).toBe(false)
    // Neither the log nor what was sent to phones says what they were about.
    expect(fs.readFileSync(path.join(data, 'audit', 'audit.jsonl'), 'utf8')).toMatch(/Allowed @agent: delete 2 chats for good/)
    expect(`${kept(path.join(data, 'audit'))}${pushed.join()}`).not.toMatch(/Quarterly|Second one/)
    send({ t: 'remove', id })
    await until(() => !hub.sessions.has(id))
  }, 60_000)

  it('forgets removed lines one by one, with their screens and output', async () => {
    const [a, b] = [await open('one'), await open('two')]
    for (const id of [a, b]) {
      const s = hub.sessions.get(id)!
      await until(() => s.state === 'idle')
      send({ t: 'remove', id })
      await until(() => !hub.sessions.has(id))
    }
    const screen = (id: string): boolean => fs.existsSync(path.join(data, 'screens', `${id}.ans`))
    const output = (id: string): boolean => fs.existsSync(path.join(data, 'history', me, `${id}.log`))
    expect([screen(a), output(a), screen(b), output(b)]).toEqual([true, true, true, true])
    expect((await sb(['removed', '--project', 'shop'])).out).toContain(`${a}  @one`)
    expect((await sb(['removed', 'delete', '@one', '--dry-run'])).out).toMatch(/forgets 1 removed line[\s\S]*Nothing was deleted/)
    expect((await sb(['removed', 'delete', '@one', '--yes'])).out).toMatch(/Forgot 1 removed line for good/)
    expect([screen(a), output(a), screen(b), output(b)]).toEqual([false, false, true, true])
    expect(kept()).not.toContain(`"${a}","personId"`)
    expect((await call({ t: 'removed' }, 'removed')).lines.map((l) => l.id)).not.toContain(a)
    await expect(call({ t: 'forgetLines', ids: [a, 'nope'] }, 'linesForgotten')).rejects.toThrow(/aren’t in the removed list/)
    expect(await call({ t: 'forgetLines', ids: [b] }, 'linesForgotten')).toMatchObject({ count: 1 })
    expect([screen(b), output(b)]).toEqual([false, false])
  }, 60_000)

  it('forgets the path of a project whose folder is gone, once its chats are', async () => {
    const gone = path.join(home, 'old-bakery')
    fs.mkdirSync(path.join(gone, '.git'), { recursive: true })
    fs.writeFileSync(path.join(gone, 'package.json'), '{}')
    expect((await sb(['projects', 'add', gone])).code).toBe(0)
    const id = JSON.parse((await sb(['open', 'claude', '--in', 'old-bakery', '--json'])).out).data.id as string
    const s = hub.sessions.get(id)!
    await until(() => s.chatId && s.state === 'idle')
    const f = path.join(claude, 'projects', gone.replace(/[^a-zA-Z0-9]/g, '-'), `${s.chatId}.jsonl`)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, `${JSON.stringify({ type: 'user', cwd: gone, sessionId: s.chatId, message: { role: 'user', content: 'Hi' } })}\n`)
    send({ t: 'kill', id })
    await until(() => !s.alive)
    fs.rmSync(gone, { recursive: true })
    const space = (): string => JSON.stringify(JSON.parse(fs.readFileSync(path.join(data, 'switchboard.json'), 'utf8')).spaces[me].projectsOpened)
    expect(space()).toContain('old-bakery')
    expect((await sb(['chats', 'delete', '--project', 'old-bakery', '--yes'])).out).toMatch(/Deleted 1 chat/)
    expect(space()).not.toContain('old-bakery')
    expect(fs.existsSync(path.dirname(f))).toBe(false)
    expect(kept(path.join(data, 'audit'))).not.toContain('old-bakery')
    expect(fs.readFileSync(path.join(data, `projects-cache-${me}.json`), 'utf8')).not.toContain('old-bakery')
    const bak = JSON.parse(fs.readFileSync(path.join(data, 'switchboard.json.bak'), 'utf8'))
    expect(JSON.stringify(bak.spaces[me].projectsOpened)).not.toContain('old-bakery')
  }, 60_000)
})
