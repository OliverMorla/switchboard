import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { HubMsg } from '../src/shared/protocol'

// A line started from another of your computers (`POST /peer/open`), end to end: who may, the
// switch that allows it, files through the real transfer, and reading back only its own lines.

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}

const root = path.join(__dirname, '..')
const fake = path.join(__dirname, 'fixtures', 'fake-agent.mjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 10000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(80)
  }
}

const ME = 'ada@example.com'
/** Tailscale, as these tests see it: the laptop is Ada's, 100.100.1.3 is someone else's, 100.100.1.4 a tagged server. */
const whois = async (ip: string): Promise<{ login?: string; node?: string; tags?: string[] } | undefined> =>
  ip === '100.100.1.2' ? { login: ME, node: 'laptop' } : ip === '100.100.1.3' ? { login: 'mallory@example.com', node: 'evil' } : ip === '100.100.1.4' ? { tags: ['tag:server'], node: 'srv' } : undefined

/** Headers `tailscale serve` adds for a caller at `ip` (the hub listens on loopback behind it). */
const served = (ip: string, login?: string): Record<string, string> => ({ 'X-Forwarded-For': ip, ...(login ? { 'Tailscale-User-Login': login } : {}) })

describe.skipIf(!pty)('lines from another computer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-peer-'))
  const data = path.join(dir, 'data')
  const stat = path.join(dir, 'static')
  let hub: import('../src/main/hub/hub').Hub
  let ws: WebSocket
  const msgs: HubMsg[] = []
  const adminId = 'aaaaaaaaaa'
  const base = (): string => `http://127.0.0.1:${hub.port}`

  const open = (body: unknown, headers: Record<string, string> = served('100.100.1.2', ME)): Promise<Response> =>
    fetch(`${base()}/peer/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

  beforeAll(async () => {
    fs.mkdirSync(stat, { recursive: true })
    fs.writeFileSync(path.join(stat, 'index.html'), '<!doctype html><title>t</title>')
    fs.copyFileSync(path.join(root, 'src/renderer/public/manifest.webmanifest'), path.join(stat, 'manifest.webmanifest'))
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47930,
        httpsPort: 7998,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [{ id: adminId, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: {
          [adminId]: {
            profiles: [{ id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true }],
            defaultProfileId: 'codex',
            projectRoots: []
          }
        }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'test', tailnetId: { whois, owner: async () => ME } })
    await hub.start()
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok`)
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())))
    await new Promise((r) => ws.once('open', r))
    await until(() => msgs.find((m) => m.t === 'welcome'))
  }, 20000)

  afterAll(async () => {
    ws?.close()
    await hub?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('refuses web pages, this computer, other accounts and tagged machines', async () => {
    const page = await open({ prompt: 'hi' }, { ...served('100.100.1.2', ME), Origin: 'https://evil.example' })
    expect(page.status).toBe(403)
    expect((await open({ prompt: 'hi' }, {})).status).toBe(403)
    const other = await open({ prompt: 'hi' }, served('100.100.1.3', 'mallory@example.com'))
    expect(other.status).toBe(403)
    expect((await other.json()).error).toMatch(/another Tailscale account/)
    expect((await open({ prompt: 'hi' }, served('100.100.1.4'))).status).toBe(403)
  })

  it('refuses your own computer too until it is allowed here', async () => {
    const r = await open({ prompt: 'hi', from: 'desktop' })
    expect(r.status).toBe(403)
    expect((await r.json()).error).toMatch(/turn on Settings → Setup → “Let my other computers start lines here”/)
  })

  it('starts the line, types the prompt with where the files are, and reads back only its own lines', async () => {
    ws.send(JSON.stringify({ t: 'setOptions', options: { peerOpen: true } }))
    await until(() => msgs.find((m) => m.t === 'hub' && m.hub.options.peerOpen === true))

    // A file through the real transfer, as the desktop's hub sends it.
    const bytes = Buffer.from('quarterly numbers\n')
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    const json = { 'Content-Type': 'application/json', ...served('100.100.1.2', ME) }
    const start = await fetch(`${base()}/xfer`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'report.txt', size: bytes.length, sha256, type: 'text/plain', from: 'desktop' }) })
    expect(start.status).toBe(200)
    const { id } = (await start.json()) as { id: string }
    const put = await fetch(`${base()}/xfer/${id}?offset=0`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', ...served('100.100.1.2', ME) }, body: bytes })
    const landed = (await put.json()) as { done?: boolean; inboxId?: string }
    expect(landed.done).toBe(true)

    expect((await open({ prompt: 'hi', files: ['ffffffffffff'] })).status).toBe(404)
    expect((await open({ prompt: 'hi', agent: 'nobody' })).status).toBe(400)
    expect((await open({ prompt: 'hi', project: 'no-such-project' })).status).toBe(400)

    const r = await open({ prompt: 'Summarise the report.', agent: 'codex', name: 'from-desk', files: [landed.inboxId], from: 'desktop', by: 'claude' })
    expect(r.status).toBe(200)
    const line = (await r.json()) as { id: string; name: string; agent: string; where: string }
    expect(line).toMatchObject({ name: 'from-desk', agent: 'Codex', where: 'General' })

    // The fake agent echoes what it was sent: the prompt, who it's from, and this computer's path.
    const read = async (): Promise<{ state: string; lines: string[] }> => (await fetch(`${base()}/peer/lines/${line.id}?n=200`, { headers: served('100.100.1.2', ME) })).json()
    const screen = await until(async () => {
      const s = await read()
      const text = s.lines.join('\n')
      return text.includes('Summarise the report.') && text.includes('report.txt') ? text : undefined
    }, 20000)
    expect(screen).toMatch(/From @claude on desktop/)
    expect(screen).toContain(path.join(data, 'drops').slice(0, 20))

    // Someone else's account, and lines this computer opened itself, stay out of reach.
    expect((await fetch(`${base()}/peer/lines/${line.id}`, { headers: served('100.100.1.3', 'mallory@example.com') })).status).toBe(403)
    ws.send(JSON.stringify({ t: 'create', rid: 9, profileId: 'codex', general: true, cols: 80, rows: 24 }))
    const own = await until(() => msgs.find((m): m is Extract<HubMsg, { t: 'created' }> => m.t === 'created' && m.rid === 9))
    expect((await fetch(`${base()}/peer/lines/${own.id}`, { headers: served('100.100.1.2', ME) })).status).toBe(404)

    // Activity says who started it.
    ws.send(JSON.stringify({ t: 'activity', rid: 10 }))
    const act = await until(() => msgs.find((m) => m.t === 'activity' && (m as { rid?: number }).rid === 10) as { entries?: { kind: string; text: string }[] } | undefined)
    expect(act.entries?.some((e) => e.kind === 'peer.open' && /desktop \(@claude\) started @from-desk/.test(e.text))).toBe(true)
  }, 40000)

  it('sb pin --main pins the lines you started, not helper lines, and unpins them again', async () => {
    const { execFile } = await import('node:child_process')
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const sb = (args: string[]): Promise<{ code: number; out: string; json: () => any }> =>
      new Promise((r) => execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env, timeout: 60000 }, (err, out, e) => r({ code: err ? 1 : 0, out: out + e, json: () => JSON.parse(out) })))
    type S = { id: string; name: string; parent?: { id: string; name: string }; createdAt: number; pinned?: number; emit(e: string): void }
    const sessions = [...(hub as unknown as { sessions: Map<string, S> }).sessions.values()]
    expect(sessions.length).toBeGreaterThanOrEqual(2)
    // One of them a helper another line opened, and one opened three days ago.
    const [main, helper, ...rest] = sessions
    helper!.parent = { id: main!.id, name: main!.name }
    helper!.emit('changed')
    const old = rest[0]
    if (old) (old.createdAt = Date.now() - 3 * 86_400_000), old.emit('changed')

    const dry = await sb(['pin', '--main', '--since', '48h', '--dry-run', '--json'])
    expect(dry.code).toBe(0)
    const would = dry.json().data.changed.map((l: { id: string }) => l.id)
    expect(would).toContain(main!.id)
    expect(would).not.toContain(helper!.id)
    if (old) expect(would).not.toContain(old.id)
    expect(sessions.some((s) => s.pinned)).toBe(false) // a dry run changes nothing

    const pinned = await sb(['pin', '--main', '--since', '48h', '--json'])
    expect(pinned.code).toBe(0)
    await until(() => main!.pinned)
    expect(helper!.pinned).toBeUndefined()
    // Again: nothing new, all already pinned.
    expect((await sb(['pin', '--main', '--since', '48h'])).out).toMatch(/Nothing to pin\.\nAlready pinned: /)
    expect((await sb(['lines'])).out).toMatch(new RegExp(`@${main!.name}\\s.*\\(pinned\\)`))
    expect((await sb(['pin', 'list'])).out).toContain(main!.id)

    // By name (the MCP tool switchboard_pin runs the same code).
    expect((await sb(['pin', helper!.id])).code).toBe(0)
    await until(() => helper!.pinned)
    expect(helper!.pinned! >= main!.pinned!).toBe(true) // pinned later, so lower in the list
    expect((await sb(['pin', '@nobody-here'])).out).toMatch(/No line called @nobody-here/)
    expect((await sb(['pin', 'x', '--main'])).out).toMatch(/not both/)

    expect((await sb(['unpin', '--all', '--json'])).code).toBe(0)
    await until(() => sessions.every((s) => !s.pinned))
  }, 60000)

  it('turned off again, it refuses', async () => {
    ws.send(JSON.stringify({ t: 'setOptions', options: { peerOpen: false } }))
    await until(() => msgs.find((m) => m.t === 'hub' && m.hub.options.peerOpen === false))
    expect((await open({ prompt: 'hi' })).status).toBe(403)
  })
})
