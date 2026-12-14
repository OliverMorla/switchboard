// What the pairing, a PIN and a line's own key each open, on a real hub.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ClientMsg, HubMsg } from '../src/shared/protocol'

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}

const root = path.join(__dirname, '..')
const fake = path.join(__dirname, 'fixtures', 'fake-agent.mjs')
async function until<T>(fn: () => T | undefined | false | null, ms = 15000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 40))
  }
}

describe.skipIf(!pty)('who may do what', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-sec-'))
  const data = path.join(dir, 'data')
  const ada = 'aaaaaaaaaa'
  const sam = 'bbbbbbbbbb'
  const home = process.env.HOME
  let hub: import('../src/main/hub/hub').Hub
  const open: WebSocket[] = []

  class Dev {
    msgs: HubMsg[] = []
    ws: WebSocket
    code = 0
    constructor(q = '', headers: Record<string, string> = {}, token = hub.token) {
      this.ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=${token}${q}`, { headers })
      open.push(this.ws)
      this.ws.on('message', (raw, bin) => !bin && this.msgs.push(JSON.parse(String(raw))))
      this.ws.on('close', (c) => (this.code = c))
    }
    send(m: ClientMsg): void {
      this.ws.send(JSON.stringify(m))
    }
    wait<T extends HubMsg['t']>(t: T, pred: (m: Extract<HubMsg, { t: T }>) => boolean = () => true): Promise<Extract<HubMsg, { t: T }>> {
      return until(() => this.msgs.find((m): m is Extract<HubMsg, { t: T }> => m.t === t && pred(m as Extract<HubMsg, { t: T }>)))
    }
  }
  const dev = async (q = '', headers: Record<string, string> = {}): Promise<Dev> => {
    const d = new Dev(q, headers)
    await d.wait('welcome')
    return d
  }
  const signedIn = async (id: string, pin?: string, headers: Record<string, string> = {}): Promise<Dev> => {
    const d = await dev('', headers)
    d.send({ t: 'signIn', personId: id, pin })
    await d.wait('welcome', (m) => m.me?.id === id)
    return d
  }
  const FAR = { 'tailscale-user-login': 'ada@example.com', 'x-forwarded-for': '100.99.0.9', 'user-agent': 'iPhone' }

  beforeAll(async () => {
    process.env.HOME = path.join(dir, 'home')
    fs.mkdirSync(process.env.HOME, { recursive: true })
    fs.mkdirSync(path.join(dir, 'static'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'static', 'index.html'), '<!doctype html><title>t</title>')
    fs.mkdirSync(data, { recursive: true })
    const { hashPin } = await import('../src/main/hub/people')
    const space = { profiles: [{ id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true }], defaultProfileId: 'codex', projectRoots: [] }
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47940,
        httpsPort: 7996,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [
          { id: ada, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1, pin: hashPin('1357') },
          { id: sam, name: 'Sam', color: '#8EB1FF', admin: false, createdAt: 2 }
        ],
        spaces: { [ada]: space, [sam]: space }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test', pushPost: async () => ({ status: 201 }), receivedDir: path.join(dir, 'received') })
    await hub.start()
  }, 30000)
  afterAll(async () => {
    for (const w of open) w.terminate()
    await hub?.stop()
    process.env.HOME = home
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const line = async (id: string, pin?: string): Promise<import('../src/main/hub/session').Session> => {
    const d = await signedIn(id, pin)
    d.send({ t: 'create', rid: 1, profileId: 'codex', cols: 80, rows: 24 } as ClientMsg)
    const s = await until(() => [...hub.sessions.values()].find((x) => x.personId === id && x.alive))
    d.ws.close()
    return s
  }
  const sb = (args: string[], env: Record<string, string>): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => {
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SWITCHBOARD')))
      execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: { ...clean, SWITCHBOARD_DATA: data, ...env }, timeout: 30000 }, (e, o, r) => resolve({ code: e ? Number(e.code) || 1 : 0, out: `${o}${r}` })).stdin?.end()
    })

  it('needs the admin’s PIN, not only the pairing, to install a setup or restart', async () => {
    const bundle = JSON.stringify({ v: 1, from: 'desk', skills: [], plugins: [], marketplaces: [], mcp: [], skipped: [] })
    const post = (at: string, body: string, pin?: string): Promise<Response> =>
      fetch(`http://127.0.0.1:${hub.port}${at}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok', ...(pin ? { 'X-Switchboard-Pin': pin } : {}) }, body })
    for (const [at, body] of [['/setup', bundle], ['/restart', '{}']] as const) {
      const r = await post(at, body)
      expect([at, r.status, (await r.json()).needsPin]).toEqual([at, 403, true])
      expect((await post(at, body, '0000')).status).toBe(403)
    }
    expect((await post('/setup', bundle, '1357')).status).toBe(200)
    // Past the PIN, and still not without a confirmation.
    expect((await post('/restart', '{}', '1357')).status).toBe(400)
  })

  it('signs `sb` in a line in as that line’s owner, and asks others for the PIN without locking anyone out', async () => {
    const mine = await line(ada, '1357')
    const theirs = await line(sam)
    const asSam = { SWITCHBOARD_SESSION: theirs.id, SWITCHBOARD_KEY: theirs.key }
    const peek = await sb(['read', mine.id], asSam)
    expect([peek.code === 0, peek.out]).toEqual([false, expect.stringContaining('Open lines: @codex')])
    const own = await sb(['read', theirs.id], asSam)
    expect([own.code, own.out]).toEqual([0, own.out])
    // The admin's own agents get in without the PIN; a wrong key gets nobody in.
    expect((await sb(['read', mine.id], { SWITCHBOARD_SESSION: mine.id, SWITCHBOARD_KEY: mine.key })).code).toBe(0)
    expect((await sb(['read', mine.id], { SWITCHBOARD_SESSION: mine.id, SWITCHBOARD_KEY: 'nope' })).code).not.toBe(0)
    for (let i = 0; i < 6; i++) {
      const d = await dev('&role=cli')
      d.send({ t: 'signIn', personId: ada })
      await d.wait('signInFailed')
    }
    await signedIn(ada, '1357')
  }, 60000)

  it('doesn’t let an agent answer its own steps or open doors', async () => {
    const d = await dev('&role=cli')
    d.send({ t: 'signIn', personId: ada, pin: '1357' })
    await d.wait('welcome', (m) => m.me?.id === ada)
    d.send({ t: 'setOptions', options: { desktopControl: true } } as ClientMsg)
    expect((await d.wait('error')).message).toMatch(/Only the user/)
  })

  it('turns other web sites away from pairing', async () => {
    const { fromAnotherSite } = await import('../src/main/hub/hub')
    const ask = (headers: Record<string, string>): boolean => fromAnotherSite({ headers } as never)
    expect(ask({ host: '127.0.0.1:47317' })).toBe(false)
    expect(ask({ host: '127.0.0.1:47317', origin: 'http://127.0.0.1:47317' })).toBe(false)
    expect(ask({ host: 'pc.example.ts.net:7317', origin: 'https://pc.example.ts.net:7317', 'x-forwarded-for': '100.1.2.3' })).toBe(false)
    expect(ask({ host: '[::1]:47317' })).toBe(false)
    expect(ask({ host: 'my-pc:47317', origin: 'http://my-pc:47317' })).toBe(false)
    expect(ask({ host: '127.0.0.1:47317', origin: 'https://evil.example' })).toBe(true)
    expect(ask({ host: '127.0.0.1:47317', origin: 'null' })).toBe(true)
    expect(ask({ host: 'evil.example:47317', origin: 'http://evil.example:47317' })).toBe(true)
    const r = await fetch(`http://127.0.0.1:${hub.port}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{"pin":"000000"}' })
    expect(r.status).toBe(403)
  })

  it('setting a PIN sends the other devices back to the picker', async () => {
    const [here, phone] = [await signedIn(sam), await signedIn(sam, undefined, FAR)]
    const n = phone.msgs.length
    here.send({ t: 'setPin', pin: '2468' })
    await until(() => phone.msgs.slice(n).find((m) => m.t === 'welcome' && !m.me))
    expect(here.msgs.filter((m) => m.t === 'welcome').at(-1)).toMatchObject({ me: { id: sam } })
  })

  it('a reset pairing leaves a lost phone nothing', async () => {
    const pc = await signedIn(ada, '1357')
    const phone = await signedIn(ada, '1357', FAR)
    const inner = hub as unknown as { push: { add(p: string, d: string, s: object): void; list(p: string): unknown[] }; tickets: Map<string, unknown>; clients: Set<{ remote: boolean; ticket?: string }> }
    inner.push.add(ada, 'iPhone', { endpoint: 'https://push.example/x', p256dh: Buffer.alloc(65).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') })
    const ticket = [...inner.clients].find((x) => x.remote && x.ticket)!.ticket!
    const kept = [...inner.clients].filter((x) => !x.remote && x.ticket).map((x) => x.ticket!)
    pc.send({ t: 'resetPairing' })
    await until(() => phone.code)
    expect(phone.code).toBe(4401)
    expect(inner.push.list(ada)).toEqual([])
    expect(inner.tickets.has(ticket)).toBe(false)
    expect(kept.every((k) => inner.tickets.has(k))).toBe(true)
  })
})
