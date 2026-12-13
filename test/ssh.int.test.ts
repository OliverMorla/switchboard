// A terminal on another computer, end to end, with a stand-in for ssh: no real computer is reached.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ClientMsg, HubMsg, SessionInfo } from '../src/shared/protocol'

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}

const root = path.join(__dirname, '..')
const PORT = 47941
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

class Client {
  msgs: HubMsg[] = []
  ws: WebSocket
  rid = 100
  constructor(query = '', headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?t=tok${query}`, { headers })
    this.ws.on('message', (raw, bin) => !bin && this.msgs.push(JSON.parse(String(raw))))
  }
  async wait<T extends HubMsg['t']>(t: T, pred: (m: Extract<HubMsg, { t: T }>) => boolean = () => true): Promise<Extract<HubMsg, { t: T }>> {
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(40)) {
      const m = this.msgs.find((x): x is Extract<HubMsg, { t: T }> => x.t === t && pred(x as Extract<HubMsg, { t: T }>))
      if (m) return m
    }
    throw new Error(`no ${t}`)
  }
  send(m: ClientMsg): void {
    this.ws.send(JSON.stringify(m))
  }
  /** Ask, and give back the answer or the error's text. */
  async ask(m: Record<string, unknown>): Promise<HubMsg> {
    const rid = ++this.rid
    this.send({ ...m, rid } as unknown as ClientMsg)
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(40)) {
      const a = this.msgs.find((x) => 'rid' in x && x.rid === rid)
      if (a) return a
    }
    throw new Error(`no answer to ${String(m.t)}`)
  }
  /** The newest word on a line. */
  line(id: string): SessionInfo | undefined {
    return this.msgs.flatMap((m) => (m.t === 'session' && m.session.id === id ? [m.session] : [])).at(-1)
  }
}

describe.skipIf(!pty)('a terminal on another computer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ssh-'))
  const data = path.join(dir, 'data')
  const was = { HOME: process.env.HOME, PATH: process.env.PATH, SHELL: process.env.SHELL }
  let hub: import('../src/main/hub/hub').Hub
  let app: Client
  let agent: Client
  let id: string

  const sb = (...args: string[]): Promise<string> =>
    new Promise((r) => {
      const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${PORT}`, SWITCHBOARD_TOKEN: 'tok' }
      for (const k of Object.keys(env)) if (/^SWITCHBOARD_(SESSION|KEY|INBOX|NAME|AS)$/.test(k)) delete env[k]
      execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env, cwd: dir }, (_e, o, e) => r(o + e))
    })
  const screen = async (c: Client, want: RegExp): Promise<string> => {
    let text = ''
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(100)) {
      const r = await c.ask({ t: 'read', id, lines: 60 })
      text = r.t === 'text' ? r.lines.join('\n') : JSON.stringify(r)
      if (want.test(text)) return text
    }
    throw new Error(`never saw ${want} in:\n${text}`)
  }

  beforeAll(async () => {
    fs.mkdirSync(path.join(dir, '.ssh'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'bin'))
    fs.mkdirSync(path.join(dir, 'static'))
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(dir, '.ssh/config'), 'Host studio\n  HostName mac-studio.example\nHost *\n  User me\n')
    // Says where it would go, then answers a few words.
    fs.writeFileSync(
      path.join(dir, 'bin/ssh'),
      '#!/bin/sh\necho "args: $*"\necho "http://localhost:5173/ top-secret"\nwhile read -r l; do case "$l" in drop) exit 255;; exit) exit 0;; *) echo "ran <$l>";; esac; done\n',
      { mode: 0o755 }
    )
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: PORT,
        httpsPort: 7941,
        remote: { enabled: false, mode: 'serve' },
        people: [{ id: 'aaaaaaaaaa', name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: { aaaaaaaaaa: { profiles: [{ id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [path.join(__dirname, 'fixtures/fake-agent.mjs')], color: '#8EB1FF', enabled: true, agentKeys: true }], defaultProfileId: 'codex', projectRoots: [] } }
      })
    )
    process.env.HOME = dir
    process.env.SHELL = '/bin/true'
    process.env.PATH = `${path.join(dir, 'bin')}:${was.PATH}`
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    app = new Client()
    agent = new Client('&role=cli')
    await app.wait('welcome')
    await agent.wait('welcome')
  })

  afterAll(async () => {
    app?.ws.close()
    agent?.ws.close()
    await hub?.stop()
    Object.assign(process.env, was)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('opens for you, not for an agent or from a phone', async () => {
    expect(await app.ask({ t: 'sshHosts' })).toMatchObject({ hosts: [{ host: 'studio', where: 'local', address: 'mac-studio.example' }] })
    const open = { t: 'openSsh', host: 'studio', where: 'local', cols: 120, rows: 30 }
    expect(await agent.ask(open)).toMatchObject({ t: 'error', message: expect.stringMatching(/Only the user/) })
    const phone = new Client('', { 'x-forwarded-for': '100.64.0.3' })
    await phone.wait('welcome')
    expect(await phone.ask(open)).toMatchObject({ t: 'error', message: expect.stringMatching(/on the computer itself/) })
    expect(await phone.ask({ t: 'sshHosts' })).toMatchObject({ hosts: [] })
    phone.ws.close()
    expect(await app.ask({ ...open, host: '-oProxyCommand=touch x' })).toMatchObject({ t: 'error' })
    const r = await app.ask(open)
    expect(r.t).toBe('created')
    id = (r as { id: string }).id
    expect(await screen(app, /top-secret/)).toMatch(/args: .*ServerAliveInterval=15.* studio$/m)
    expect(app.line(id)).toMatchObject({ name: 'studio', title: 'studio', ssh: { host: 'studio', agents: false } })
  })

  it('keeps agents from reading it, typing in it or ending it', async () => {
    const no = { t: 'error', message: expect.stringMatching(/terminal on studio, and agents may not/) }
    for (const m of [
      { t: 'read', id, lines: 20 },
      { t: 'type', id, text: 'ls' },
      { t: 'duplicate', id },
      { t: 'send', to: id, text: 'ls' },
      { t: 'send', to: 'codex', from: id, text: 'look', attach: true },
      { t: 'historyRead', sessionId: id, line: 0 }
    ])
      expect(await agent.ask(m), JSON.stringify(m)).toMatchObject(no)
    const before = agent.msgs.length
    agent.send({ t: 'attach', id, cols: 80, rows: 24 })
    agent.send({ t: 'input', id, data: 'evil\r' })
    agent.send({ t: 'kill', id })
    agent.send({ t: 'sshAgents', id, on: true })
    await sleep(500)
    expect(JSON.stringify(agent.msgs.slice(before))).not.toMatch(/top-secret|"snapshot"/)
    expect(await screen(app, /top-secret/)).not.toMatch(/evil|ran </)
    expect(app.line(id)).toMatchObject({ ssh: { agents: false } })
    expect(app.line(id)!.state).not.toBe('exited')
    expect(await sb('read', id)).toMatch(/agents may not/)
    expect(await sb('lines', '--all')).toMatch(/terminal on studio, closed to agents/)
  })

  it('keeps a line that asks for it by name out too', async () => {
    const r = await app.ask({ t: 'create', cwd: app.line(id)!.cwd, cols: 100, rows: 30 })
    const boss = hub['sessions'].get((r as { id: string }).id)!
    const inbox = (cmd: string, ...args: string[]): Promise<{ ok: boolean; message: string }> => hub['onInbox']({ session: boss.id, key: boss.key, cmd, args } as never)
    for (const cmd of ['send', 'ask', 'continue']) expect(await inbox(cmd, 'studio', 'ls')).toMatchObject({ ok: false, message: expect.stringMatching(/agents may not/) })
    expect((await inbox('peers', '40')).message).not.toMatch(/top-secret|studio/)
    expect(await screen(app, /top-secret/)).not.toMatch(/ran </)
  })

  it('never writes its screen to disk or finds it in a search, and offers no links from it', async () => {
    app.send({ t: 'input', id, data: 'needle-in-studio\r' })
    await screen(app, /ran <needle-in-studio>/)
    expect(await app.ask({ t: 'historySearch', q: 'needle-in-studio' })).toMatchObject({ hits: [] })
    hub['persist'](true)
    const files = fs.readdirSync(data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(fs.readFileSync(path.join(f.parentPath, f.name), 'utf8'), f.name).not.toMatch(/needle-in-studio|top-secret/)
    expect(app.line(id)!.ports).toBeUndefined()
  })

  it('lets agents in when you say so, for that terminal only', async () => {
    app.send({ t: 'sshAgents', id, on: true })
    await screen(agent, /needle-in-studio/)
    expect(await agent.ask({ t: 'type', id, text: 'uptime' })).toMatchObject({ t: 'done' })
    await screen(agent, /ran <uptime>/)
    const copy = (await app.ask({ t: 'duplicate', id })) as { id: string }
    expect(await agent.ask({ t: 'read', id: copy.id, lines: 5 })).toMatchObject({ t: 'error' })
    app.send({ t: 'sshAgents', id, on: false })
    await sleep(200)
    expect(await agent.ask({ t: 'read', id, lines: 5 })).toMatchObject({ t: 'error' })
  })

  it('says it lost the connection, and Enter connects again', async () => {
    app.send({ t: 'input', id, data: 'drop\r' })
    await screen(app, /Not connected to studio · press Enter to connect again/)
    app.send({ t: 'input', id, data: '\r' })
    for (const end = Date.now() + 5000; Date.now() < end && app.line(id)!.state === 'exited'; ) await sleep(50)
    expect(app.line(id)!.state).not.toBe('exited')
  })
})
