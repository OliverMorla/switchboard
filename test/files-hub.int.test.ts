// Files and repo pages through a real hub: who may ask, what's refused, and what's written down about it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { ClientMsg, HubMsg } from '../src/shared/protocol'

const root = path.resolve(__dirname, '..')
const pty = await import('node-pty').then(
  () => true,
  () => false
)
async function until<T>(fn: () => T | undefined | false | null, ms = 10000): Promise<T> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 40))) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
  }
}

type Rid<T> = T extends { rid: number } ? Omit<T, 'rid'> : never
class Device {
  msgs: HubMsg[] = []
  private rid = 0
  private constructor(private ws: WebSocket) {
    ws.on('message', (raw, bin) => !bin && this.msgs.push(JSON.parse(String(raw))))
  }
  static async open(port: number, headers: Record<string, string> = {}): Promise<Device> {
    const d = new Device(new WebSocket(`ws://127.0.0.1:${port}/ws?t=tok`, { headers }))
    await until(() => d.msgs.length)
    return d
  }
  send(m: ClientMsg): void {
    this.ws.send(JSON.stringify(m))
  }
  ask(m: Rid<ClientMsg>): Promise<any> {
    const rid = ++this.rid
    this.send({ ...m, rid } as ClientMsg)
    return until(() => this.msgs.find((x) => 'rid' in x && x.rid === rid))
  }
  async signIn(personId: string): Promise<void> {
    this.send({ t: 'signIn', personId })
    await until(() => this.msgs.find((m) => 'me' in m && m.me?.id === personId))
  }
  close(): void {
    this.ws.close()
  }
}

/** A test that signs in with a PIN: the PIN check is deliberately slow (a key-stretching hash), about 4 s. */
const PIN_WORK_MS = 20_000
describe.skipIf(!pty)('a line’s files, through the hub', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-files-'))
  const data = path.join(dir, 'data')
  const shop = path.join(dir, 'shop')
  const [ada, sam] = ['aaaaaaaaaa', 'bbbbbbbbbb']
  const SECRET = 'not-a-real-secret-4711'
  let hub: import('../src/main/hub/hub').Hub
  let d: Device
  let line = ''

  beforeAll(async () => {
    fs.mkdirSync(path.join(dir, 'static'), { recursive: true })
    fs.mkdirSync(data)
    fs.mkdirSync(shop)
    fs.writeFileSync(path.join(shop, '.env'), `KEY=${SECRET}\n`)
    fs.writeFileSync(path.join(dir, 'outside.env'), `KEY=${SECRET}\n`)
    execFileSync('git', ['init', '-q'], { cwd: shop })
    execFileSync('git', ['remote', 'add', 'origin', `https://ada:${SECRET}@github.com/acme/shop.git`], { cwd: shop })
    const space = { profiles: [{ id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-agent.mjs')], color: '#8EB1FF', enabled: true, agentKeys: true }], defaultProfileId: 'codex', projectRoots: [] }
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47970,
        httpsPort: 7997,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [
          { id: ada, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 },
          { id: sam, name: 'Sam', color: '#22C55E', createdAt: 2 }
        ],
        spaces: { [ada]: space, [sam]: space }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    d = await Device.open(hub.port)
    await d.signIn(ada)
    line = (await d.ask({ t: 'create', cwd: shop, cols: 100, rows: 30 })).id
  }, 30000)
  afterAll(async () => {
    d?.close()
    await hub?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reads and saves for the line’s owner, and refuses everything outside the folder', async () => {
    const read = await d.ask({ t: 'fileRead', id: line, path: '.env' })
    expect(read.file).toMatchObject({ state: 'text', text: `KEY=${SECRET}\n` })
    const saved = await d.ask({ t: 'fileSave', id: line, path: '.env', text: `KEY=${SECRET}\nPORT=1\n`, eol: 'lf', enc: 'utf8', base: read.file.version })
    expect(saved.t).toBe('fileSaved')
    expect(fs.readFileSync(path.join(shop, '.env'), 'utf8')).toBe(`KEY=${SECRET}\nPORT=1\n`)
    for (const p of ['../outside.env', path.join(dir, 'outside.env'), '.git/config']) {
      const no = await d.ask({ t: 'fileRead', id: line, path: p })
      expect(no.t, p).toBe('error')
      expect(JSON.stringify(no)).not.toContain(SECRET)
    }
  })

  it('gives another person, or nobody, nothing', async () => {
    const other = await Device.open(hub.port)
    const all: Rid<ClientMsg>[] = [
      { t: 'files', id: line, path: '' },
      { t: 'fileIndex', id: line },
      { t: 'fileRead', id: line, path: '.env' },
      { t: 'fileSave', id: line, path: 'new.txt', text: 'x', eol: 'lf', enc: 'utf8', base: null },
      { t: 'repo', id: line }
    ]
    for (const m of all) expect((await other.ask(m)).t, `nobody: ${m.t}`).toBe('error')
    await other.signIn(sam)
    for (const m of all) expect((await other.ask(m)).t, `Sam: ${m.t}`).toBe('error')
    expect(JSON.stringify(other.msgs)).not.toContain(SECRET)
    expect(fs.existsSync(path.join(shop, 'new.txt'))).toBe(false)
    other.close()
  }, PIN_WORK_MS)

  it('names the repo’s page without the sign-in in its remote', async () => {
    const r = await d.ask({ t: 'repo', id: line })
    expect(r.page).toEqual({ url: 'https://github.com/acme/shop', name: 'GitHub' })
  })

  it('notes a save, and an env file opened from another device, by name only', async () => {
    const phone = await Device.open(hub.port, { 'tailscale-user-login': 'ada@example.com', 'x-forwarded-for': '100.99.0.9', 'user-agent': 'iPhone' })
    await phone.signIn(ada)
    expect((await phone.ask({ t: 'fileRead', id: line, path: '.env' })).file.state).toBe('text')
    const entries = await until(() => {
      const all = d.msgs.flatMap((m) => (m.t === 'activity' ? m.entries : []))
      return ['file.save', 'file.read'].every((k) => all.some((e) => e.kind === k)) && all
    })
    expect(entries.filter((e) => e.kind === 'file.read')).toHaveLength(1)
    expect(entries.find((e) => e.kind === 'file.read')!.text).toContain('.env')
    phone.close()
    // Nothing of what's in the file is kept by the hub, in any of its own files.
    for (const f of fs.readdirSync(data, { recursive: true, withFileTypes: true })) if (f.isFile()) expect(fs.readFileSync(path.join(f.parentPath, f.name)).includes(SECRET), f.name).toBe(false)
  })
})
