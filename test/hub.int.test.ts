// End-to-end: a real hub, real PTYs, a fake agent, a WebSocket client and the `sb` command.
import { execFile, spawn } from 'node:child_process'
import nodeCrypto from 'node:crypto'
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
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | undefined | false | null, ms = 8000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(60)
  }
}

class Client {
  ws: WebSocket
  msgs: HubMsg[] = []
  constructor(port: number, token: string, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?t=${token}`, { headers })
    this.ws.on('message', (raw, bin) => !bin && this.msgs.push(JSON.parse(String(raw))))
  }
  open(): Promise<void> {
    return new Promise((r) => this.ws.once('open', () => r()))
  }
  send(m: ClientMsg): void {
    this.ws.send(JSON.stringify(m))
  }
  wait<T extends HubMsg['t']>(t: T, pred: (m: Extract<HubMsg, { t: T }>) => boolean = () => true, ms?: number): Promise<Extract<HubMsg, { t: T }>> {
    return until(() => this.msgs.find((m): m is Extract<HubMsg, { t: T }> => m.t === t && pred(m as Extract<HubMsg, { t: T }>)), ms)
  }
}

/** Push messages the hub sent, captured instead of going to Apple or Google. */
const pushed: { url: string; body: Buffer; headers: Record<string, string> }[] = []

/** What a phone does with a push message (RFC 8291). */
function decryptPush(msg: Buffer, ua: nodeCrypto.ECDH, auth: Buffer): string {
  const salt = msg.subarray(0, 16)
  const idlen = msg[20]!
  const asPub = msg.subarray(21, 21 + idlen)
  const body = msg.subarray(21 + idlen)
  const h = (s: Buffer, k: Buffer, info: string | Buffer, n: number): Buffer => Buffer.from(nodeCrypto.hkdfSync('sha256', k, s, typeof info === 'string' ? Buffer.from(info) : info, n))
  const ikm = h(auth, ua.computeSecret(asPub), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32)
  const d = nodeCrypto.createDecipheriv('aes-128-gcm', h(salt, ikm, 'Content-Encoding: aes128gcm\0', 16), h(salt, ikm, 'Content-Encoding: nonce\0', 12))
  d.setAuthTag(body.subarray(body.length - 16))
  return Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]).subarray(0, -1).toString()
}

describe.skipIf(!pty)('hub end to end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-hub-'))
  const data = path.join(dir, 'data')
  const handoffs = path.join(dir, 'handoffs')
  const stat = path.join(dir, 'static')
  type HubT = import('../src/main/hub/hub').Hub
  let Hub: typeof import('../src/main/hub/hub').Hub
  let hub: HubT
  let c: Client
  const adminId = 'aaaaaaaaaa'

  beforeAll(async () => {
    process.env.SB_HANDOFF_DIR = handoffs
    fs.mkdirSync(stat, { recursive: true })
    fs.writeFileSync(path.join(stat, 'index.html'), '<!doctype html><title>t</title>')
    fs.copyFileSync(path.join(root, 'src/renderer/public/manifest.webmanifest'), path.join(stat, 'manifest.webmanifest'))
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47900,
        httpsPort: 7999,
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
    ;({ Hub } = await import('../src/main/hub/hub'))
    hub = new Hub({
      dataDir: data,
      staticDir: stat,
      resourcesDir: path.join(root, 'resources'),
      version: 'test',
      pushPost: async (url, init) => (pushed.push({ url, body: init.body, headers: init.headers }), { status: 201 }),
      receivedDir: path.join(dir, 'received')
    })
    await hub.start()
    c = new Client(hub.port, 'tok')
    await c.open()
  }, 20000)

  afterAll(async () => {
    c?.ws.close()
    await hub?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('signs the only profile in and serves health', async () => {
    const w = await c.wait('welcome')
    expect(w.me?.name).toBe('Ada')
    expect(w.agents.some((a) => a.id === 'claude')).toBe(true)
    const res = await fetch(`http://127.0.0.1:${hub.port}/health`)
    expect(await res.json()).toMatchObject({ app: 'switchboard', version: 'test' })
  })

  it('takes a setup from a paired machine only with its token, and streams what it did', async () => {
    const zlib = await import('node:zlib')
    const at = `http://127.0.0.1:${hub.port}/setup`
    // Empty, so nothing lands in this computer's real home folder.
    const bundle = { v: 1, from: 'desk', skills: [], plugins: [], marketplaces: [], mcp: [], skipped: [] }
    const post = (token: string, body: unknown, gzip = true): Promise<Response> =>
      fetch(at, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) },
        body: gzip ? zlib.gzipSync(JSON.stringify(body)) : JSON.stringify(body)
      })
    expect((await post('nope', bundle)).status).toBe(401)
    expect((await post('tok', { v: 99 })).status).toBe(400)
    const ok = await post('tok', bundle)
    expect(ok.status).toBe(200)
    const lines = (await ok.text()).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.at(-1)).toEqual({
      done: true,
      report: { skills: { added: 0, updated: 0, kept: 0 }, plugins: { installed: [], had: [], failed: [] }, mcp: { added: [], had: [], skipped: [] }, signIn: [] }
    })
    expect((await post('tok', bundle, false)).status).toBe(200)
  })

  it('rejects a wrong pairing token', async () => {
    const bad = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=nope`)
    const code = await new Promise<number>((r) => bad.on('close', (cc) => r(cc)))
    expect(code).toBe(4401)
  })

  it('pairs a device that types the PIN, and only then', async () => {
    const at = `http://127.0.0.1:${hub.port}/pair`
    const post = (pin: string, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ pin, device: 'iPhone' }) })
    expect(await (await fetch(at)).json()).toMatchObject({ pin: false })
    expect((await post('24681357')).status).toBe(404)

    c.send({ t: 'setPairPin', pin: '1234' })
    await c.wait('error', (m) => /6 to 12 digits/.test(m.message))
    c.send({ t: 'setPairPin', pin: '24681357' })
    await c.wait('hub', (m) => m.hub.pairPin === true)
    expect(await (await fetch(at)).json()).toMatchObject({ pin: true })

    // A device on someone else's Tailscale account (through `tailscale serve`) can't even try.
    const foreign = await post('24681357', { 'Tailscale-User-Login': 'mallory@example.com', 'X-Forwarded-For': '100.101.102.103' })
    expect(foreign.status).toBe(403)
    expect((await foreign.json()).token).toBeUndefined()

    expect((await post('11111111')).status).toBe(401)
    const ok = await post('24681357')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ token: 'tok' })
    // Five wrong PINs lock it, even for the right one.
    for (let i = 0; i < 5; i++) expect((await post('99999999')).status).toBe(401)
    const locked = await post('24681357')
    expect(locked.status).toBe(429)
    expect((await locked.json()).error).toMatch(/Too many wrong PINs/)

    // Pairing another machine only goes to machines on the tailnet.
    c.send({ t: 'pairRemote', rid: 71, url: 'https://example.com', pin: '24681357' })
    expect((await c.wait('pairRemote', (m) => m.rid === 71)).error).toMatch(/isn’t a computer on your tailnet/)

    c.send({ t: 'setPairPin', pin: null })
    await c.wait('hub', (m) => m.hub.pairPin === false)
    expect((await post('24681357')).status).toBe(404)
  })

  it('trades a one-time pairing link for the pairing, once', async () => {
    const at = `http://127.0.0.1:${hub.port}/pair`
    const post = (invite: unknown): Promise<Response> => fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invite, device: 'Pixel' }) })
    const invites = (hub as unknown as { invites: { create(): string } }).invites
    const code = invites.create()
    const ok = await post(code)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ token: 'tok' })
    // Used once, it's spent; made-up codes and the wrong type get nothing.
    const again = await post(code)
    expect(again.status).toBe(401)
    expect((await again.json()).error).toMatch(/expired or was already used/)
    expect((await post('nope')).status).toBe(401)
    expect((await post(42)).status).toBe(401)
    // Without Telegram linked, there's nothing to send it to.
    c.send({ t: 'pairInviteTelegram', rid: 73 })
    expect((await c.wait('error', (m) => /Link Telegram first/.test(m.message))).message).toBeTruthy()
  })

  it('gives each line a call sign and passes messages between them', async () => {
    c.send({ t: 'create', rid: 1, cols: 100, rows: 30 })
    c.send({ t: 'create', rid: 2, cols: 100, rows: 30 })
    const a = await c.wait('created', (m) => m.rid === 1)
    const b = await c.wait('created', (m) => m.rid === 2)
    const sa = hub.sessions.get(a.id)!
    const sb = hub.sessions.get(b.id)!
    expect([sa.name, sb.name].sort()).toEqual(['codex', 'codex-2'])
    await until(() => sb.recentLines(10).some((l) => l.includes('ready')))

    c.send({ t: 'send', rid: 3, to: sb.name, text: 'hello there', from: a.id, attach: false })
    const sent = await c.wait('sent', (m) => m.rid === 3)
    expect(sent.id).toBe(b.id)
    await until(() => sb.recentLines(20).some((l) => l.includes('GOT: hello there')), 10000)
  }, 20000)

  it('lets an agent talk to the hub with sb', async () => {
    const s = [...hub.sessions.values()].find((x) => x.name === 'codex')!
    const env = { ...process.env, SWITCHBOARD_SESSION: s.id, SWITCHBOARD_KEY: s.key, SWITCHBOARD_INBOX: path.join(data, 'inbox') }
    const run = (args: string[], e = env): Promise<{ code: number; out: string }> =>
      new Promise((r) => execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: e }, (err, out, errOut) => r({ code: err ? 1 : 0, out: out + errOut })))

    expect(await run(['status', 'Running', 'tests'])).toMatchObject({ code: 0, out: expect.stringContaining('Status shown') })
    expect(s.stepFromAgent).toBe('Running tests')
    const lines = await run(['lines'])
    expect(lines.out).toContain('@codex-2')
    expect(lines.out).toContain('(you)')
    expect((await run(['status'], { ...env, SWITCHBOARD_KEY: 'forged' })).out).toMatch(/not known/)
    expect((await run(['nope'])).out).toMatch(/Unknown command/)

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)])
    const file = path.join(dir, 'shot.png')
    fs.writeFileSync(file, png)
    expect((await run(['shot', file, '-m', 'Login page'])).out).toContain('Screenshot attached')
    expect(s.shots.at(-1)).toMatchObject({ caption: 'Login page', source: 'shot.png' })
    fs.writeFileSync(file, 'not an image at all')
    expect((await run(['shot', file])).out).toMatch(/PNG, JPEG/)

    // Screenshots are served only with the owner's ticket.
    const w = c.msgs.filter((m) => m.t === 'welcome').at(-1) as Extract<HubMsg, { t: 'welcome' }>
    const url = `http://127.0.0.1:${hub.port}/shot/${s.id}/${s.shots.at(-1)!.id}`
    expect((await fetch(`${url}?k=${w.hub.ticket}`)).status).toBe(200)
    expect((await fetch(`${url}?k=wrong`)).status).toBe(404)
  }, 20000)

  it('keeps every device showing a line at the line’s one size', async () => {
    const s = [...hub.sessions.values()].find((x) => x.name === 'codex')!
    const phone = new Client(hub.port, 'tok')
    await phone.open()
    await phone.wait('welcome')
    phone.send({ t: 'attach', id: s.id, cols: 50, rows: 30 })
    await phone.wait('snapshot', (m) => m.id === s.id)
    // The desktop client (attached earlier) is told the line is now 50 wide.
    c.send({ t: 'attach', id: s.id, cols: 120, rows: 30 })
    await c.wait('snapshot', (m) => m.id === s.id)
    phone.send({ t: 'resize', id: s.id, cols: 60, rows: 30 })
    expect(await c.wait('size', (m) => m.id === s.id && m.cols === 60)).toMatchObject({ cols: 60, rows: 30 })
    expect(s.size).toEqual({ cols: 60, rows: 30 })
    // The device that resized isn't told about its own change.
    c.send({ t: 'resize', id: s.id, cols: 100, rows: 30 })
    expect(await phone.wait('size', (m) => m.id === s.id && m.cols === 100)).toMatchObject({ cols: 100 })
    expect(c.msgs.some((m) => m.t === 'size' && m.cols === 100)).toBe(false)
    phone.ws.close()
  }, 20000)

  it('lists the files and links a line printed, and serves only those, only to its owner', async () => {
    const s = [...hub.sessions.values()].find((x) => x.name === 'codex')!
    const report = path.join(dir, 'Report 1.md')
    const page = path.join(dir, 'page.html')
    fs.writeFileSync(report, '# Findings')
    fs.writeFileSync(page, '<script>alert(1)</script>')
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'never listed')
    c.send({ t: 'input', id: s.id, data: `wrote "${report}" and ${page}, docs at https://example.com/docs, not ${path.join(dir, 'gone.pdf')}\r` })
    await until(() => s.printedLines(60).some((l) => l.includes('example.com/docs')), 10000)

    c.send({ t: 'openables', rid: 120, id: s.id })
    const r = await c.wait('openables', (m) => m.rid === 120)
    expect(r.items.map((x) => [x.kind, x.name])).toEqual(expect.arrayContaining([['doc', 'Report 1.md'], ['doc', 'page.html'], ['link', 'example.com/docs']]))
    expect(r.items.some((x) => x.name === 'gone.pdf')).toBe(false)

    const w = c.msgs.filter((m) => m.t === 'welcome').at(-1) as Extract<HubMsg, { t: 'welcome' }>
    const base = `http://127.0.0.1:${hub.port}/file/${s.id}`
    const md = r.items.find((x) => x.name === 'Report 1.md')!
    const got = await fetch(`${base}/${md.id}/x?k=${w.hub.ticket}`)
    expect(got.status).toBe(200)
    expect(await got.text()).toBe('# Findings')
    // An agent-written page is shown as text, sandboxed, never run as Switchboard.
    const html = await fetch(`${base}/${r.items.find((x) => x.name === 'page.html')!.id}/x?k=${w.hub.ticket}`)
    expect(html.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(html.headers.get('content-security-policy')).toMatch(/^sandbox/)
    expect((await fetch(`${base}/${md.id}/x?k=wrong`)).status).toBe(404)
    expect((await fetch(`${base}/aaaaaaaaaaaa/x?k=${w.hub.ticket}`)).status).toBe(404)

    // A path clicked in the terminal is checked before it opens.
    c.send({ t: 'openPath', rid: 121, id: s.id, text: path.join(dir, 'secret.txt') })
    expect((await c.wait('openables', (m) => m.rid === 121)).items).toMatchObject([{ kind: 'doc', name: 'secret.txt' }])
    c.send({ t: 'openPath', rid: 122, id: s.id, text: path.join(dir, 'nope.txt') })
    expect((await c.wait('openables', (m) => m.rid === 122)).items).toEqual([])
  }, 20000)

  it('shares a port only from the hub machine, even one a line printed', async () => {
    const calls = path.join(dir, 'tailscale-calls')
    const bin = path.join(dir, 'tailscale')
    fs.writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${calls}"\n`, { mode: 0o755 })
    process.env.SB_TAILSCALE = bin
    const far = new Client(hub.port, 'tok', { 'x-forwarded-for': '100.64.0.2' }) // as `tailscale serve` passes it on
    try {
      await far.open()
      const s = [...hub.sessions.values()].find((x) => x.name === 'codex')!
      c.send({ t: 'input', id: s.id, data: 'Local: http://localhost:47981/\r' })
      await until(() => s.ports.includes(47981), 10000)
      for (const [rid, on] of [[130, true], [131, false]] as const) {
        far.send({ t: 'sharePort', rid, port: 47981, on })
        expect((await far.wait('error', (m) => m.rid === rid)).message).toMatch(/on the hub’s computer/)
      }
      expect(fs.existsSync(calls)).toBe(false)
      c.send({ t: 'sharePort', rid: 132, port: 47981, on: true })
      await c.wait('done', (m) => m.rid === 132)
      expect(fs.readFileSync(calls, 'utf8').trim()).toBe('serve --bg --https=47981 http://127.0.0.1:47981')
      c.send({ t: 'sharePort', rid: 133, port: 47981, on: false })
      await c.wait('done', (m) => m.rid === 133)
    } finally {
      far.ws.close()
      delete process.env.SB_TAILSCALE
    }
  }, 20000)

  it('lets any agent harness drive the hub with sb from outside a line', async () => {
    // No SWITCHBOARD_SESSION: this is a terminal (or another agent) outside Switchboard.
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const sb = (args: string[], e: NodeJS.ProcessEnv = env): Promise<{ code: number; out: string; err: string; json: () => any }> => {
      return new Promise((r) =>
        execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: e, cwd: dir, timeout: 60000 }, (err, out, errOut) => {
          r({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out, err: errOut, json: () => JSON.parse(out) })
        })
      )
    }

    const hubInfo = await sb(['hub', '--json'])
    expect(hubInfo.code).toBe(0)
    expect(hubInfo.json()).toMatchObject({ ok: true, data: { app: 'switchboard', version: 'test', profile: 'Ada' } })
    expect((await sb(['agents', '--json'])).json().data).toEqual([{ id: 'codex', name: 'Codex', kind: 'codex', default: true }])
    const lines = (await sb(['lines', '--json'])).json().data
    expect(lines.map((l: { name: string }) => l.name).sort()).toEqual(['codex', 'codex-2'])

    // Finding the hub from its config file instead of the environment.
    const found: NodeJS.ProcessEnv = { ...env, SWITCHBOARD_DATA: data }
    delete found.SWITCHBOARD_URL
    delete found.SWITCHBOARD_TOKEN
    if (hub.port === 47900) expect((await sb(['hub'], found)).out).toMatch(/^Switchboard test on /)

    // Open a line, type into it, read it back.
    const opened = await sb(['open', 'codex', '--name', 'helper', '--json'])
    expect(opened.code).toBe(0)
    const id = opened.json().data.id as string
    expect(opened.json().data.name).toBe('helper')
    await until(() => hub.sessions.get(id)!.recentLines(10).some((l) => l.includes('ready')))
    expect((await sb(['input', 'helper', 'hello', 'from', 'outside'])).out).toContain('Typed into @helper')
    await until(() => hub.sessions.get(id)!.recentLines(20).some((l) => l.includes('GOT: hello from outside')), 10000)
    expect((await sb(['read', 'helper', '-n', '5'])).out).toContain('GOT: hello from outside')

    // send labels the text as from an agent, and --wait returns the screen once it's quiet.
    const sent = await sb(['send', '@helper', 'run', 'the', 'tests', '--as', 'Desktop Claude', '--wait', '20', '--json'])
    expect(sent.code).toBe(0)
    expect(sent.json().data.screen).toMatch(/GOT: Message from Desktop Claude, an agent outside Switchboard \(not the user/)
    expect((await sb(['press', 'helper', 'o', 'k', 'enter'])).code).toBe(0)
    await until(() => hub.sessions.get(id)!.recentLines(10).some((l) => l.includes('GOT: ok')), 8000)
    expect(await sb(['wait', 'helper', '--timeout', '10'])).toMatchObject({ code: 0, out: expect.stringMatching(/@helper is (idle|waiting)/) })

    // One project folder, outside any folder of projects.
    const solo = path.join(dir, 'Games', 'space-game')
    fs.mkdirSync(path.join(solo, 'apps', 'launcher'), { recursive: true })
    fs.writeFileSync(path.join(solo, 'Cargo.toml'), '[workspace]\n')
    fs.writeFileSync(path.join(solo, 'apps', 'launcher', 'Cargo.toml'), '[package]\n')
    const added = await sb(['projects', 'add', solo, '--json'])
    expect(added.json()).toMatchObject({ ok: true, data: { name: 'space-game', path: solo, stack: 'Rust' } })
    expect((await sb(['projects', 'add', solo])).out).toMatch(/already a project/)
    const listed = (await sb(['projects', '--json'])).json().data
    expect(listed.map((p: { name: string }) => p.name)).toEqual(['space-game']) // not its apps/launcher inside
    const there = (await sb(['open', 'codex', '--in', 'space-game', '--json'])).json().data
    expect(there).toMatchObject({ name: 'codex', project: 'space-game', cwd: solo })
    // Two lines are called @codex now: the name alone is ambiguous, --in settles it.
    expect((await sb(['read', 'codex'])).err).toMatch(/more than one place/)
    expect((await sb(['read', 'codex', '--in', 'space-game'])).code).toBe(0)

    // Errors are plain, with the next step, and exit codes tell them apart.
    expect(await sb(['read', 'nobody'])).toMatchObject({ code: 1, err: expect.stringMatching(/No line called @nobody\. Open lines: .*Start one with sb open/) })
    expect((await sb(['read', 'nobody', '--json'])).json()).toMatchObject({ ok: false, code: 1 })
    expect((await sb(['hub'], { ...env, SWITCHBOARD_URL: 'ws://127.0.0.1:1' })).code).toBe(3)
    expect((await sb(['status', 'hi'])).err).toMatch(/only works inside a Switchboard line/)

    // sb mcp outside a line offers the hub tools, not the ones that speak for a line.
    const mcp = await new Promise<string>((r) => {
      const p = execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), 'mcp'], { env }, (_e, out) => r(out))
      p.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`)
      p.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'switchboard_read', arguments: { line: id, lines: 3 } } })}\n`)
      p.stdin!.end()
    })
    const [list, call] = mcp.trim().split('\n').map((l) => JSON.parse(l))
    const names = list.result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(expect.arrayContaining(['switchboard_open', 'switchboard_send', 'switchboard_read', 'switchboard_add_project']))
    expect(names).not.toContain('switchboard_handoff')
    expect(names).not.toContain('switchboard_desktop_click')
    expect(call.result.isError).toBe(false)
    expect(call.result.content[0].text).toContain('GOT: ok')

    // Settings → Agents → Install puts the skill and an sb shim in ~/.local/bin (a temporary home here).
    const home = path.join(dir, 'home')
    const realHome = process.env.HOME
    process.env.HOME = home
    try {
      fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true })
      c.send({ t: 'installSkills' })
      const note = await c.wait('notice', (m) => /\/switchboard and \/split installed/.test(m.message))
      expect(note.message).toContain('The sb command is in ~/.local/bin/sb')
      expect(fs.readFileSync(path.join(home, '.claude', 'skills', 'switchboard', 'SKILL.md'), 'utf8')).toMatch(/^---\nname: switchboard/)
    } finally {
      process.env.HOME = realHome
    }
    const shim = await new Promise<string>((r) => execFile('sh', [path.join(home, '.local', 'bin', 'sb'), 'hub'], { env }, (_e, out, err) => r(out + err)))
    expect(shim).toMatch(/^Switchboard test on /)
    // Someone else's sb is left alone.
    fs.writeFileSync(path.join(home, '.local', 'bin', 'sb'), '#!/bin/sh\necho mine\n')
    process.env.HOME = home
    try {
      c.send({ t: 'installSkills' })
      expect((await c.wait('notice', (m) => /Left alone/.test(m.message))).message).toContain(path.join(home, '.local', 'bin', 'sb'))
      expect(fs.readFileSync(path.join(home, '.local', 'bin', 'sb'), 'utf8')).toContain('echo mine')
    } finally {
      process.env.HOME = realHome
    }

    // `--in general` opens a line in General (the hub's folder for questions and research).
    process.env.HOME = home
    try {
      const g = await sb(['open', 'codex', '--in', 'general', '--json'])
      expect(g.code).toBe(0)
      expect(g.json().message).toMatch(/^Opened @codex(-\d+)? \(Codex\) in General/)
      const gl = hub.sessions.get(g.json().data.id)!
      expect(gl.project?.id).toBe('general:local')
      expect((await sb(['stop', gl.id])).code).toBe(0)
    } finally {
      process.env.HOME = realHome
    }

    // Clean up, and leave the project list as it was.
    expect((await sb(['stop', there.id])).out).toContain('Stopped @codex')
    expect((await sb(['close', there.id])).out).toContain('Removed @codex')
    expect((await sb(['close', 'helper'])).code).toBe(0)
    expect((await sb(['projects', 'remove', 'space-game'])).out).toMatch(/Removed .*space-game/)
    expect(hub.sessions.has(id)).toBe(false)
  }, 90000)

  it('remembers which line opened which, only with that line\'s key', async () => {
    const s = [...hub.sessions.values()].find((x) => x.name === 'codex')!
    const base: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok', SWITCHBOARD_INBOX: path.join(data, 'inbox') }
    const inLine = { ...base, SWITCHBOARD_SESSION: s.id, SWITCHBOARD_KEY: s.key, SWITCHBOARD_NAME: s.name }
    const sb = (args: string[], e: NodeJS.ProcessEnv): Promise<{ out: string; json: () => any }> =>
      new Promise((r) => execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: e, cwd: dir, timeout: 60000 }, (_e, out, err) => r({ out: out + err, json: () => JSON.parse(out) })))

    // switchboard_open / sb open inside a line: the new line is that line's helper.
    const kid = (await sb(['open', 'codex', '--name', 'kid', '--json'], inLine)).json().data
    expect(hub.sessions.get(kid.id)!.parent).toEqual({ id: s.id, name: s.name })
    expect(hub.sessions.get(kid.id)!.info().parent).toEqual({ id: s.id, name: s.name })
    const listed = (await sb(['lines'], inLine)).out
    expect(listed).toMatch(/@kid .*\(opened by you\)/)

    // A grandchild, opened from the helper.
    const k = hub.sessions.get(kid.id)!
    const grand = (await sb(['open', 'codex', '--name', 'grandkid', '--json'], { ...inLine, SWITCHBOARD_SESSION: k.id, SWITCHBOARD_KEY: k.key, SWITCHBOARD_NAME: k.name })).json().data
    expect(hub.sessions.get(grand.id)!.parent).toEqual({ id: k.id, name: 'kid' })
    expect((await sb(['lines'], inLine)).out).toMatch(/@grandkid .*\(opened by @kid\)/)

    // A wrong key, or no line at all: no parent.
    const forged = (await sb(['open', 'codex', '--name', 'forged', '--json'], { ...inLine, SWITCHBOARD_KEY: 'nope' })).json().data
    expect(hub.sessions.get(forged.id)!.parent).toBeUndefined()
    const outside = (await sb(['open', 'codex', '--name', 'outside', '--json'], base)).json().data
    expect(hub.sessions.get(outside.id)!.parent).toBeUndefined()

    // A line that opens another by messaging a new name (sb send codex-9 …) is its parent too.
    const before = new Set(hub.sessions.keys())
    expect((await sb(['send', 'codex-9', 'hello'], inLine)).out).toMatch(/Sent to @/)
    const made = [...hub.sessions.values()].find((x) => !before.has(x.id))!
    expect(made.parent).toEqual({ id: s.id, name: s.name })

    // @kid stays, so the restart test checks parents come back.
    const gone = [forged.id, outside.id, made.id, grand.id]
    for (const x of gone) c.send({ t: 'remove', id: x })
    await until(() => !gone.some((x) => hub.sessions.has(x)))

    // The list an agent can ask for: what it opened, closed ones too, with when.
    const kids = (await sb(['children', '--json'], inLine)).json().data
    expect(kids.map((x: { id: string; state: string }) => [x.id, x.state]).sort()).toEqual([[kid.id, expect.any(String)], [made.id, 'closed']].sort())
    expect(kids.find((x: { id: string }) => x.id === kid.id).closedAt).toBeUndefined()
    const shut = kids.find((x: { id: string }) => x.id === made.id)
    expect(shut).toMatchObject({ parent: s.name, parentId: s.id })
    expect(Date.parse(shut.closedAt)).toBeGreaterThanOrEqual(Date.parse(shut.openedAt))
    expect((await sb(['children'], inLine)).out).toMatch(new RegExp(`@${made.name} .*closed[\\s\\S]*closed just now`))
    expect((await sb(['children', 'kid'], base)).out).toMatch(/@kid .*opened:\n {2}@grandkid .*closed/)

    // A parent that's closed itself is still found, under the name it had last.
    const boss = (await sb(['open', 'codex', '--name', 'boss', '--json'], base)).json().data
    const b = hub.sessions.get(boss.id)!
    const hand = (await sb(['open', 'codex', '--name', 'hand', '--json'], { ...inLine, SWITCHBOARD_SESSION: b.id, SWITCHBOARD_KEY: b.key, SWITCHBOARD_NAME: b.name })).json().data
    c.send({ t: 'setName', id: boss.id, name: 'chief' })
    await until(() => hub.sessions.get(hand.id)!.parent?.name === 'chief')
    for (const x of [boss.id, hand.id]) c.send({ t: 'remove', id: x })
    await until(() => !hub.sessions.has(boss.id) && !hub.sessions.has(hand.id))
    expect((await sb(['children', '@chief'], base)).out).toMatch(/@chief \(.*\), closed itself, opened:\n {2}@hand .*closed/)
    expect((await sb(['children', '--all', '--json'], base)).json().data.map((x: { name: string }) => x.name)).toEqual(expect.arrayContaining(['kid', 'grandkid', 'hand', made.name]))
    expect((await sb(['children', 'nobody'], base)).out).toMatch(/No line called @nobody/)

    // Its folder, for "Open folder" in the app.
    c.send({ t: 'folder', rid: 640, id: s.id })
    expect(fs.realpathSync((await c.wait('folder', (m) => m.rid === 640)).path)).toBe(fs.realpathSync(s.project?.path ?? s.cwd))
  }, 90000)

  it('puts removed lines back where they were, without starting them', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const open = (name: string, as?: { id: string; key: string; name: string }): Promise<string> =>
      new Promise((r) =>
        execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), 'open', 'codex', '--name', name, '--json'], { env: { ...env, ...(as && { SWITCHBOARD_INBOX: path.join(data, 'inbox'), SWITCHBOARD_SESSION: as.id, SWITCHBOARD_KEY: as.key, SWITCHBOARD_NAME: as.name }) }, cwd: dir, timeout: 60000 }, (_e, out) => r(JSON.parse(out).data.id))
      )
    const lead = await open('lead')
    const help = await open('help', hub.sessions.get(lead)!)
    const was = hub.sessions.get(lead)!
    await until(() => was.state === 'idle')
    c.send({ t: 'rename', id: lead, title: 'Fix the login' })
    await until(() => was.title === 'Fix the login')
    const screen = path.join(data, 'screens', `${lead}.ans`)
    for (const id of [lead, help]) c.send({ t: 'remove', id })
    await until(() => !hub.sessions.has(lead) && !hub.sessions.has(help))
    expect(fs.readFileSync(screen, 'utf8').length).toBeGreaterThan(0)

    c.send({ t: 'removed', rid: 660 })
    const { lines } = await c.wait('removed', (m) => m.rid === 660)
    expect(lines.find((l) => l.id === lead)).toMatchObject({ name: 'lead', title: 'Fix the login' })
    expect(lines.find((l) => l.id === help)).toMatchObject({ name: 'help', parent: { id: lead, name: 'lead' } })

    // Someone took the name meanwhile. An id that isn't known is counted, not an error.
    const other = await open('lead')
    const live = [...hub.sessions.values()].filter((s) => s.alive).length
    c.send({ t: 'bringBack', rid: 661, ids: [help, lead, 'nope000000', lead] })
    const back = await c.wait('broughtBack', (m) => m.rid === 661)
    expect(back.ids.sort()).toEqual([help, lead].sort())
    expect(back.missed).toBe(1)
    const s = hub.sessions.get(lead)!
    expect(s.info()).toMatchObject({ name: 'lead-2', title: 'Fix the login', titled: true, state: 'exited', createdAt: was.createdAt })
    expect(hub.sessions.get(help)!.parent).toEqual({ id: lead, name: 'lead-2' })
    expect([...hub.sessions.values()].filter((x) => x.alive).length).toBe(live)
    // Back in the list means gone from the other one, and it's the same line: it can be resumed.
    c.send({ t: 'removed', rid: 662 })
    expect((await c.wait('removed', (m) => m.rid === 662)).lines.filter((l) => [lead, help].includes(l.id))).toEqual([])
    c.send({ t: 'resume', id: lead })
    await until(() => hub.sessions.get(lead)!.alive)

    for (const id of [lead, help, other]) c.send({ t: 'remove', id })
    await until(() => ![lead, help, other].some((id) => hub.sessions.has(id)))
    c.send({ t: 'forgetRemoved', rid: 663 })
    await c.wait('removed', (m) => m.rid === 663)
    expect(fs.existsSync(screen)).toBe(false)
    c.send({ t: 'bringBack', rid: 664, ids: [lead] })
    expect(await c.wait('broughtBack', (m) => m.rid === 664)).toMatchObject({ ids: [], missed: 1 })
  }, 60000)

  it('pauses idle lines for gaming mode, and only those come back', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const open = (name: string): Promise<string> => new Promise((r) => execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), 'open', 'codex', '--name', name, '--json'], { env, cwd: dir, timeout: 60000 }, (_e, out) => r(JSON.parse(out).data.id)))
    const [one, two] = [await open('game-one'), await open('game-two')]
    const s1 = hub.sessions.get(one)!
    const s2 = hub.sessions.get(two)!
    s2.kill()
    await until(() => !s2.alive && s1.state === 'idle')
    c.send({ t: 'setPerf', rid: 650, mode: 'game' })
    const on = await c.wait('perf', (m) => m.rid === 650, 15000)
    expect(on.state.mode).toBe('game')
    expect(on.message).toMatch(/^Gaming mode is on/)
    await until(() => !s1.alive)
    expect(s1.info().paused).toBe(true)
    await until(() => c.msgs.some((m) => m.t === 'hub' && m.hub.mode === 'game' && m.hub.modeSetUp === true))
    c.send({ t: 'setPerf', rid: 651, mode: 'normal' })
    await c.wait('perf', (m) => m.rid === 651, 15000)
    await until(() => s1.alive)
    // This one was ended before, by its owner.
    await sleep(900)
    expect(s2.alive).toBe(false)
    c.send({ t: 'specs', rid: 652 })
    expect((await c.wait('specs', (m) => m.rid === 652, 15000)).specs.groups.length).toBeGreaterThan(1)
    for (const id of [one, two]) c.send({ t: 'remove', id })
    await until(() => !hub.sessions.has(one) && !hub.sessions.has(two))
  }, 60000)

  it('gives each line its own conversation: resume, switch, duplicate, fork, peers, split', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const sb = (args: string[], e: NodeJS.ProcessEnv = env): Promise<{ code: number; out: string; err: string; json: () => any }> =>
      new Promise((r) =>
        execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: e, cwd: dir, timeout: 90000 }, (err, out, errOut) =>
          r({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out, err: errOut, json: () => JSON.parse(out) })
        )
      )
    const args = (id: string): string => {
      // Wrapped rows joined back, since the ARGS line can be wider than the terminal.
      const l = hub.sessions.get(id)!.logicalLines().filter((x) => x.startsWith('ARGS:'))
      return l.at(-1) ?? ''
    }
    const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

    // A Claude Code line (the fake agent standing in for it), in a project of its own.
    const repo = path.join(dir, 'webshop')
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'package.json'), '{}')
    const fakeProfiles = [
      { id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true },
      { id: 'claude', name: 'Claude', kind: 'claude', command: process.execPath, args: [fake], color: '#E8875D', enabled: true, agentKeys: true }
    ]
    c.send({ t: 'saveProfiles', defaultProfileId: 'codex', profiles: fakeProfiles as never })
    await c.wait('profiles', (m) => m.profiles.some((p) => p.id === 'claude'))
    expect((await sb(['projects', 'add', repo])).code).toBe(0)

    // Each fresh Claude line is started under its own id, so two in one folder never share a chat.
    const a = (await sb(['open', 'claude', '--in', 'webshop', '--model', 'opus', '--effort', 'high', '--json'])).json().data
    const b = (await sb(['open', 'claude', '--in', 'webshop', '--json'])).json().data
    await until(() => args(a.id) && args(b.id))
    expect(args(a.id)).toMatch(new RegExp(`--model opus --effort high --session-id ${UUID.source}`))
    const idA = hub.sessions.get(a.id)!.chatId!
    const idB = hub.sessions.get(b.id)!.chatId!
    expect(idA).toMatch(UUID)
    expect(idB).toMatch(UUID)
    expect(idA).not.toBe(idB)
    expect((await sb(['lines', '--json'])).json().data.find((l: { id: string }) => l.id === a.id)).toMatchObject({ project: 'webshop' })

    // A restart picks up exactly its own chat (not the folder's newest), keeping model and effort.
    // Something has to have been sent first: until then the agent hasn't written the chat.
    const sa = hub.sessions.get(a.id)!
    expect((await sb(['input', a.id, 'start', 'the', 'chat'])).code).toBe(0)
    await until(() => sa.recentLines(20).some((l) => l.includes('GOT: start the chat')), 10000)
    sa.kill()
    await until(() => !sa.alive)
    c.send({ t: 'resume', id: a.id })
    await until(() => sa.alive && args(a.id).includes('--resume'), 8000)
    expect(args(a.id)).toContain(`--model opus --effort high --resume ${idA}`)

    // A line nothing was sent to has no chat to resume (`claude --resume` would say "No conversation
    // found"): it starts a fresh one instead.
    const sb2 = hub.sessions.get(b.id)!
    sb2.kill()
    await until(() => !sb2.alive)
    c.send({ t: 'resume', id: b.id })
    await until(() => sb2.alive && args(b.id).includes('--session-id') && sb2.chatId !== idB, 8000)
    expect(args(b.id)).not.toContain('--resume')

    // Duplicate: same agent and project, a new chat; --fork: a copy of this one's conversation.
    const dup = (await sb(['duplicate', a.id, '--json'])).json().data
    expect(dup).toMatchObject({ agent: 'claude', project: 'webshop' })
    await until(() => args(dup.id))
    expect(args(dup.id)).toMatch(/--session-id /)
    expect(args(dup.id)).toContain('--model opus')
    const fork = (await sb(['duplicate', a.id, '--fork', '--json'])).json().data
    await until(() => args(fork.id))
    expect(args(fork.id), `fork args vs ${idA}`).toMatch(new RegExp(`--resume ${idA} --fork-session --session-id ${UUID.source}`))
    expect(hub.sessions.get(fork.id)!.chatId).not.toBe(idA)
    // Codex lines can't be told their id, so a fork waits until Switchboard has found their chat.
    const cx = (await sb(['open', 'codex', '--in', 'webshop', '--json'])).json().data
    expect((await sb(['duplicate', cx.id, '--fork'])).err).toMatch(/hasn’t found .*conversation yet/)

    // History for the project: every agent's chats there, and switching a line to one in place.
    const home = path.join(dir, 'home2')
    const projects = path.join(home, '.claude', 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'))
    fs.mkdirSync(projects, { recursive: true })
    const old = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
    fs.writeFileSync(
      path.join(projects, `${old}.jsonl`),
      [
        { type: 'user', sessionId: old, cwd: repo, gitBranch: 'main', timestamp: '2026-11-20T10:00:00Z', message: { role: 'user', content: 'Make the webshop header sticky' } },
        {
          type: 'assistant',
          sessionId: old,
          cwd: repo,
          timestamp: '2026-11-20T10:05:00Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Done. The sticky header notes are in docs/HEADER.md.' },
              { type: 'tool_use', name: 'Write', input: { file_path: `${repo}/docs/HEADER.md`, content: '# Header' } },
              { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }
            ]
          }
        }
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n'
    )
    const elsewhere = path.join(home, '.claude', 'projects', '-somewhere-else')
    fs.mkdirSync(elsewhere, { recursive: true })
    fs.writeFileSync(path.join(elsewhere, 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb.jsonl'), JSON.stringify({ type: 'user', sessionId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb', cwd: '/somewhere/else', timestamp: '2026-11-21T10:00:00Z', message: { role: 'user', content: 'Unrelated work' } }) + '\n')
    const realHome = process.env.HOME
    process.env.HOME = home
    try {
      const listed = (await sb(['chats', '--in', 'webshop', '--json'])).json().data
      expect(listed.map((x: { id: string }) => x.id)).toEqual([old]) // not the other folder's
      expect((await sb(['chats', '--all', '--json'])).json().data.length).toBe(2)
      // Reading one back: no id means the newest here; words find the turns (and the chat).
      const rd = await sb(['chats', 'read', '--in', 'webshop'])
      expect(rd.code, rd.err).toBe(0)
      expect(rd.out).toContain('“Make the webshop header sticky” · Claude Code')
      expect(rd.out).toContain(`Files it changed (1):\n  ${repo}/docs/HEADER.md`)
      expect(rd.out).toContain('$ npm test')
      expect(rd.out).toMatch(/\[0\] You[^\n]*\n  Make the webshop header sticky/)
      expect(rd.out).toMatch(/\[1\] Claude Code[^\n]*\n  Done\. The sticky header notes/)
      const hit = (await sb(['chats', 'read', old.slice(0, 8), 'notes', '--around', '0', '--json'])).json().data
      expect(hit).toMatchObject({ total: 2, matches: 1, turns: [{ i: 1, who: 'agent' }] })
      expect((await sb(['chats', 'read', 'unrelated', '--all'])).out).toContain('“Unrelated work”')
      expect((await sb(['chats', 'read', 'nothing-says-this', '--in', 'webshop'])).err).toMatch(/No conversation mentioning "nothing-says-this" in webshop/)
      expect((await sb(['chats', 'read', old.slice(0, 8), '--files'])).out).not.toContain('[0] You')
      expect((await sb(['chats', '--since', 'soon'])).err).toMatch(/--since takes a time/)
      expect((await sb(['search', 'zz-nothing-printed-this'])).out).toMatch(/Nothing any line printed matches/)
      // A working line isn't interrupted (the chat opens beside it); an idle one switches in place.
      // Settled, not just between two bursts of output: it would count as working again by the time sb asks.
      let since = Date.now()
      await until(() => {
        if (hub.sessions.get(b.id)!.state === 'working') since = Date.now()
        return Date.now() - since > 1500
      }, 15000)
      const sw = await sb(['chats', 'open', old.slice(0, 8), '--into', b.id])
      expect(sw.out).toMatch(/Switched @claude-2 to “Make the webshop header sticky”/)
      await until(() => args(b.id).includes(`--resume ${old}`), 8000)
      expect(hub.sessions.get(b.id)!.chatId).toBe(old)
      // An open line's conversation, by the line.
      expect((await sb(['chats', 'read', '--line', b.id])).out).toContain('“Make the webshop header sticky”')
    } finally {
      process.env.HOME = realHome
    }

    // Peers: from inside a line, what the others on this project are doing.
    const sa2 = hub.sessions.get(a.id)!
    const inLineEnv = { ...env, SWITCHBOARD_SESSION: sa2.id, SWITCHBOARD_KEY: sa2.key, SWITCHBOARD_INBOX: path.join(data, 'inbox'), SWITCHBOARD_NAME: sa2.name }
    const peers = await sb(['peers', '-n', '3'], inLineEnv)
    expect(peers.out).toMatch(/other lines on this project/)
    expect(peers.out).toContain(`@${hub.sessions.get(b.id)!.name} (`)
    expect(peers.out).toContain('same folder as you')
    expect(peers.out).not.toContain(`@${sa2.name} (`)

    // Split: one line per task, each with its prompt, labelled as a piece of the user's task.
    const plan = { project: 'webshop', tasks: [
      { name: 'api', agent: 'codex', effort: 'high', title: 'API', prompt: 'Build the API part' },
      { name: 'ui', agent: 'claude', model: 'sonnet', title: 'UI', prompt: 'Build the UI part' }
    ] }
    const planFile = path.join(dir, 'plan.json')
    fs.writeFileSync(planFile, JSON.stringify(plan))
    expect((await sb(['split', planFile, '--dry-run'])).out).toMatch(/Would open 2 lines/)
    expect((await sb(['split', JSON.stringify({ tasks: [{ agent: 'nobody', prompt: 'x' }] })])).err).toMatch(/no agent called "nobody"/)
    const split = await sb(['split', planFile, '--json'], inLineEnv)
    expect(split.code).toBe(0)
    const made = split.json().data.opened as { id: string; name: string }[]
    expect(made.map((x) => x.name)).toEqual(['api', 'ui'])
    for (const [i, m] of made.entries()) {
      await until(() => hub.sessions.get(m.id)!.recentLines(40).join(' ').includes(`Build the ${i ? 'UI' : 'API'} part`), 15000)
      expect(hub.sessions.get(m.id)!.recentLines(40).join(' ')).toMatch(new RegExp(`GOT: @${sa2.name} split up a task the user gave it and handed you this part`))
    }
    expect(args(made[0]!.id)).toContain('-c model_reasoning_effort=high')
    expect(args(made[1]!.id)).toContain('--model sonnet')

    // Leave the other tests as they were.
    for (const id of [a.id, b.id, dup.id, fork.id, cx.id, ...made.map((x) => x.id)]) await sb(['close', id])
    await sb(['projects', 'remove', 'webshop'])
    c.send({ t: 'saveProfiles', defaultProfileId: 'codex', profiles: [fakeProfiles[0]] as never })
    await c.wait('profiles', (m) => !m.profiles.some((p) => p.id === 'claude'))
  }, 120000)

  it('says how busy the computer is, and warns when a line opens where memory is nearly full', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const sb = (args: string[]): Promise<{ code: number; out: string }> =>
      new Promise((r) => execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env, cwd: dir, timeout: 60000 }, (err, out) => r({ code: err ? 1 : 0, out })))
    // This computer's real numbers.
    const live = [...hub.sessions.values()].filter((x) => x.alive).length
    const real = JSON.parse((await sb(['resources', '--json'])).out).data
    expect(real.envs[0]).toMatchObject({ id: 'local', running: true, lines: live })
    expect(real.envs[0].totalGb).toBeGreaterThan(real.envs[0].usedGb)
    expect(real.cpu).toBeGreaterThanOrEqual(0)
    expect(real.disks.length).toBeGreaterThan(0)

    // A computer that's almost out of memory.
    const monitor = (hub as unknown as { resources: { source: object } }).resources
    const source = monitor.source
    monitor.source = { sample: async () => ({ totalGb: 16, availGb: 0.6, cpu: 97, gpus: [], disks: [] }), stop: () => {} }
    try {
      const r = await sb(['resources'])
      expect(r.code).toBe(0)
      expect(r.out).toMatch(/15\.4 of 16 GB used \(96%\)/)
      expect(r.out).toMatch(/Nearly full: 0\.6 GB of memory left/)
      expect(r.out).toMatch(/The processor is at 97%/)
      const o = await sb(['open', 'codex', '--in', 'general', '--json'])
      expect(o.code).toBe(0)
      const opened = JSON.parse(o.out)
      expect(opened.message).toMatch(/^Opened @.*\n\nHeads-up: Nearly full: 0\.6 GB/s)
      expect(hub.sessions.get(opened.data.id)!.alive).toBe(true)
      await sb(['close', opened.data.id])
      // Whoever watches gets it without asking, until they stop.
      const w = new Client(hub.port, 'tok')
      await w.open()
      await w.wait('welcome')
      w.send({ t: 'watchResources', on: true })
      expect((await w.wait('resources', (m) => m.rid === undefined)).info.envs[0]!.room).toBe('full')
      w.ws.close()
      await until(() => (monitor as unknown as { watchers: Map<object, unknown> }).watchers.size === 0)
    } finally {
      monitor.source = source
    }
  }, 60000)

  it('holds a prompt while the agent asks whether to trust the folder, and keeps the name asked for', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_URL: `ws://127.0.0.1:${hub.port}`, SWITCHBOARD_TOKEN: 'tok' }
    for (const k of ['SWITCHBOARD_SESSION', 'SWITCHBOARD_KEY', 'SWITCHBOARD_INBOX', 'SWITCHBOARD_NAME', 'SWITCHBOARD_AS']) delete env[k]
    const sb = (args: string[]): Promise<{ code: number; out: string; err: string; json: () => any }> =>
      new Promise((r) =>
        execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env, cwd: dir, timeout: 90000 }, (err, out, errOut) =>
          r({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out, err: errOut, json: () => JSON.parse(out || errOut) })
        )
      )
    const repo = path.join(dir, 'untrusted')
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'package.json'), '{}')
    const codex = { id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true }
    const gated = { id: 'claude', name: 'Claude', kind: 'claude', command: process.execPath, args: [fake, '--gate'], color: '#E8875D', enabled: true, agentKeys: true }
    c.send({ t: 'saveProfiles', defaultProfileId: 'codex', profiles: [codex, gated] as never })
    await c.wait('profiles', (m) => m.profiles.some((p) => p.id === 'claude'))
    expect((await sb(['projects', 'add', repo])).code).toBe(0)

    // The prompt isn't typed into the question (Enter there means "No, exit"), and sb says so.
    const r = await sb(['open', 'claude', '--in', 'untrusted', '--name', 'trusty', 'Summarize', 'the', 'README', '--json'])
    expect(r.code).toBe(1)
    const res = r.json()
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^Opened @trusty /)
    expect(res.error).toMatch(/Prompt not sent yet: @trusty is asking “Quick safety check: Is this a project you created or one you trust\?/)
    expect(res.error).not.toMatch(/Prompt sent/)
    const id = res.data.id as string
    const s = hub.sessions.get(id)!
    expect(s.alive).toBe(true)
    expect(s.name).toBe('trusty')
    expect(s.gate).toMatch(/one you trust\?/)
    expect(s.info().gate).toBe(s.gate)
    // Flagged for the user, with the question as the note.
    expect(s.state).toBe('waiting')
    expect(s.note).toBe(s.gate)
    expect((await sb(['lines', '--json'])).json().data.find((l: { id: string }) => l.id === id)).toMatchObject({ gate: s.gate })

    // Once the user trusts the folder, the held prompt goes in by itself.
    expect((await sb(['press', id, 'y'])).code).toBe(0)
    await until(() => s.logicalLines().some((l) => l.startsWith('GOT: ') && l.endsWith('Summarize the README')), 15000)
    expect(s.gate).toBeUndefined()

    // The name is taken in this project now: say so before starting anything, instead of a silent @claude.
    const before = hub.sessions.size
    const taken = await sb(['open', 'claude', '--in', 'untrusted', '--name', 'trusty', '--json'])
    expect(taken.code).toBe(1)
    expect(taken.json().error).toMatch(/@trusty is already a line in untrusted/)
    expect(hub.sessions.size).toBe(before)

    // The user says no: the line ends and the held prompt goes with it. Resuming starts a fresh
    // chat (the agent never wrote the one it was given), and asks again.
    const r2 = await sb(['open', 'claude', '--in', 'untrusted', '--name', 'doubter', 'Delete', 'everything', '--json'])
    const id2 = r2.json().data.id as string
    const s2 = hub.sessions.get(id2)!
    await until(() => s2.gate)
    const firstChat = s2.chatId
    expect((await sb(['press', id2, 'enter'])).code).toBe(0)
    await until(() => !s2.alive)
    expect(s2.exitCode).toBe(1)
    c.send({ t: 'resume', id: id2 })
    await until(() => s2.alive && s2.gate, 10000)
    expect(s2.chatId).not.toBe(firstChat)
    expect(s2.logicalLines().join(' ')).not.toContain('No conversation found')
    expect((await sb(['press', id2, 'y'])).code).toBe(0)
    await sleep(2500)
    expect(s2.recentLines(30).join(' ')).not.toContain('Delete everything')

    // A send to a line that's asking waits too.
    const r3 = await sb(['open', 'claude', '--in', 'untrusted', '--json'])
    const id3 = r3.json().data.id as string
    await until(() => hub.sessions.get(id3)!.gate)
    const sent = await sb(['send', id3, 'hello', 'there', '--as', 'Desktop Claude', '--json'])
    expect(sent.code).toBe(1)
    expect(sent.json().error).toMatch(/Not typed into @\S+ \(untrusted\) yet\.\nPrompt not sent yet/)

    for (const x of [id, id2, id3]) await sb(['close', x])
    await sb(['projects', 'remove', 'untrusted'])
    c.send({ t: 'saveProfiles', defaultProfileId: 'codex', profiles: [codex] as never })
    await c.wait('profiles', (m) => !m.profiles.some((p) => p.id === 'claude'))
  }, 120000)

  it('updates agents only when there is something to run, in a line named for it', async () => {
    c.send({ t: 'setupRun', rid: 191, action: 'update', id: 'all', ids: ['no-such-agent'], cols: 100, rows: 30 })
    expect((await c.wait('error', (m) => m.rid === 191)).message).toMatch(/nothing to update/)
  })

  it('turns mouse reporting off when a line\'s program dies, so the next one gets no stray keys', async () => {
    c.send({ t: 'create', rid: 70, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 70)
    const s = hub.sessions.get(made.id)!
    const modes = (): { mouseTrackingMode: string } => (s as unknown as { mirror: { modes: { mouseTrackingMode: string } } }).mirror.modes
    await until(() => s.recentLines(10).some((l) => l.includes('ready')))
    s.type('mouse-crash')
    await until(() => !s.alive, 8000)
    await new Promise<void>((r) => s.snapshot(() => r()))
    expect(modes().mouseTrackingMode).toBe('none')
    const snap = await new Promise<string>((r) => s.snapshot((d) => r(d)))
    expect(snap).not.toContain('\x1b[?1003h')
    c.send({ t: 'remove', id: s.id })
    await c.wait('gone', (m) => m.id === s.id)
  }, 20000)

  it('starts an ended line again when you press Enter in it', async () => {
    c.send({ t: 'create', rid: 171, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 171)
    const s = hub.sessions.get(made.id)!
    await until(() => s.recentLines(10).some((l) => l.includes('ready')))
    s.type('quit')
    await until(() => !s.alive, 8000)
    await until(() => s.recentLines(10).some((l) => l.includes('Line ended · exit 0 · press Enter to')))
    // Typing other keys does nothing; Enter brings it back.
    c.send({ t: 'input', id: s.id, data: 'x' })
    await sleep(300)
    expect(s.alive).toBe(false)
    c.send({ t: 'input', id: s.id, data: '\r' })
    await until(() => s.alive, 8000)
    await until(() => s.recentLines(10).filter((l) => l.includes('ready')).length >= 1)
    c.send({ t: 'remove', id: s.id })
    await c.wait('gone', (m) => m.id === s.id)
  }, 20000)

  it('relays the pointer between the phone viewing the screen and the computer sharing it', async () => {
    const desk = new Client(hub.port, 'tok&role=desktop')
    await desk.open()
    c.send({ t: 'screen', action: 'start', device: { id: 'phone-1', name: 'iPhone' } })
    await desk.wait('screenStart')
    desk.send({ t: 'screenState', viewing: true, displays: [], display: '1' })
    await c.wait('screen', (m) => m.viewing)
    // The computer's pointer reaches the viewer, so the phone draws it without waiting for a picture.
    desk.send({ t: 'screenCursor', x: 0.25, y: 0.75 })
    expect(await c.wait('screenCursor')).toEqual({ t: 'screenCursor', x: 0.25, y: 0.75 })
    // The phone's pointer goes to the computer as an absolute spot.
    c.send({ t: 'screenInput', e: { k: 'to', x: 0.5, y: 0.4 } })
    expect((await desk.wait('screenInput')).e).toEqual({ k: 'to', x: 0.5, y: 0.4 })
    c.send({ t: 'screen', action: 'stop' })
    await desk.wait('screenStop')
    // Nothing reaches a phone that isn't viewing any more.
    const before = c.msgs.filter((m) => m.t === 'screenCursor').length
    desk.send({ t: 'screenCursor', x: 0.1, y: 0.1 })
    await sleep(150)
    expect(c.msgs.filter((m) => m.t === 'screenCursor').length).toBe(before)
    desk.ws.close()
  }, 15000)

  it('tells the computer a Stop came from the viewer, and lets a viewer whose connection dropped come back without a new alert', async () => {
    const desk = new Client(hub.port, 'tok&role=desktop')
    await desk.open()
    const log = async (rid: number): Promise<string[]> => {
      c.send({ t: 'activity', rid })
      return (await c.wait('activity', (m) => m.rid === rid)).entries.map((x) => x.text)
    }
    const starts = (): number => desk.msgs.filter((m) => m.t === 'screenStart').length

    // Stop pressed on the phone: the computer hears it was the viewer, so it asks next time.
    c.send({ t: 'screen', action: 'start', device: { id: 'phone-r', name: 'Pocket' } })
    await desk.wait('screenStart', (m) => m.device.id === 'phone-r')
    c.send({ t: 'screen', action: 'stop' })
    expect(await desk.wait('screenStop')).toEqual({ t: 'screenStop', byViewer: true })

    // A phone that slept: its connection drops while it watches.
    const phone = new Client(hub.port, 'tok')
    await phone.open()
    await phone.wait('welcome')
    phone.send({ t: 'screen', action: 'start', device: { id: 'phone-r', name: 'Pocket' } })
    await until(() => starts() === 2)
    phone.ws.close()
    await until(() => desk.msgs.filter((m) => m.t === 'screenStop').length === 2)
    expect(desk.msgs.filter((m) => m.t === 'screenStop').at(-1)).toEqual({ t: 'screenStop' })

    // Back over a new connection, by itself: logged as coming back, not as a new request.
    const back = new Client(hub.port, 'tok')
    await back.open()
    await back.wait('welcome')
    back.send({ t: 'screen', action: 'start', device: { id: 'phone-r', name: 'Pocket' }, resume: true })
    await until(() => starts() === 3)
    expect((await log(931)).filter((t) => t.includes('Pocket')).slice(0, 2)).toEqual(['Pocket came back to this computer’s screen', 'Pocket stopped viewing the screen'])

    // Reconnect pressed while watching: the same.
    back.send({ t: 'screen', action: 'start', device: { id: 'phone-r', name: 'Pocket' }, resume: true })
    await until(() => starts() === 4)
    expect((await log(932))[0]).toBe('Pocket came back to this computer’s screen')

    // After Stop, "resume" is a new request again: someone pressed Stop on purpose.
    back.send({ t: 'screen', action: 'stop' })
    await until(() => desk.msgs.filter((m) => m.t === 'screenStop').length === 3)
    back.send({ t: 'screen', action: 'start', device: { id: 'phone-r', name: 'Pocket' }, resume: true })
    await until(() => starts() === 5)
    expect((await log(933))[0]).toBe('Pocket asked to see this computer’s screen')
    back.send({ t: 'screen', action: 'stop' })
    back.ws.close()
    desk.ws.close()
  }, 15000)

  it('relays the peer-to-peer stream setup between the viewer and the computer, checked', async () => {
    const desk = new Client(hub.port, 'tok&role=desktop')
    await desk.open()
    // What a viewer sends, plus junk a bad one might: an extra field, a number among the codecs.
    const raw = (m: unknown): void => c.send(m as never)
    const settings = { mode: 'gaming', res: 1440, fps: 120, mbps: 60, codec: 'av1', audio: true, sneaky: 1 }
    raw({ t: 'screen', action: 'start', device: { id: 'pc-2', name: 'Laptop' }, stream: { settings, recv: ['video/H264', 'video/AV1', 42], sharp: true } })
    const start = await desk.wait('screenStart')
    // Settings arrive cleaned, codecs filtered to strings.
    expect(start.stream).toEqual({ settings: { mode: 'gaming', res: 1440, fps: 120, mbps: 60, codec: 'av1', color: '420', audio: true }, recv: ['video/H264', 'video/AV1'], sharp: true })
    desk.send({ t: 'screenState', viewing: true, displays: [], display: '1', rtc: true, audio: true, pads: 'driver' })
    const shown = await c.wait('screen', (m) => m.viewing && !!m.rtc)
    expect([shown.rtc, shown.audio, shown.pads]).toEqual([true, true, 'driver'])
    // Offer from the computer to the viewer, answer and candidates back.
    desk.send({ t: 'screenSignal', s: { kind: 'offer', sdp: 'v=0 offer' } })
    expect((await c.wait('screenSignal')).s).toEqual({ kind: 'offer', sdp: 'v=0 offer' })
    c.send({ t: 'screenSignal', s: { kind: 'answer', sdp: 'v=0 answer' } })
    expect((await desk.wait('screenSignal')).s).toEqual({ kind: 'answer', sdp: 'v=0 answer' })
    c.send({ t: 'screenSignal', s: { kind: 'ice', c: { candidate: 'candidate:1 1 udp 1 100.64.0.2 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } } })
    const ice = (await desk.wait('screenSignal', (m) => m.s.kind === 'ice')).s
    expect(ice.kind === 'ice' && ice.c?.candidate).toContain('100.64.0.2')
    // Junk is dropped, not relayed.
    const before = desk.msgs.filter((m) => m.t === 'screenSignal').length
    c.send({ t: 'screenSignal', s: { kind: 'offer', sdp: 'x'.repeat(70_000) } })
    raw({ t: 'screenSignal', s: { kind: 'shell', cmd: 'calc' } })
    await sleep(150)
    expect(desk.msgs.filter((m) => m.t === 'screenSignal').length).toBe(before)
    c.send({ t: 'screen', action: 'stop' })
    await desk.wait('screenStop')
    desk.ws.close()
  }, 15000)

  it('passes secure screens, the clipboard and files between viewer and computer, only during a share', async () => {
    const desk = new Client(hub.port, 'tok&role=desktop')
    await desk.open()
    const base = `http://127.0.0.1:${hub.port}`
    const ticket = c.msgs.flatMap((m) => (m.t === 'welcome' || m.t === 'hub' ? [m.hub.ticket] : [])).filter(Boolean).pop()!
    const upload = (name: string, body: string, k = ticket): Promise<Response> =>
      fetch(`${base}/screen/upload?k=${encodeURIComponent(k)}&name=${encodeURIComponent(name)}`, { method: 'POST', body })
    // Nothing moves before someone is watching.
    expect((await upload('early.txt', 'x')).status).toBe(403)

    c.send({ t: 'screen', action: 'start', device: { id: 'phone-9', name: 'Phone' } })
    await desk.wait('screenStart', (m) => m.device.id === 'phone-9')
    desk.send({ t: 'screenState', viewing: true, displays: [], display: '1' })
    await c.wait('screen', (m) => m.viewing && m.secure === false)
    // A lock screen or admin prompt comes up on the computer, then goes away.
    desk.send({ t: 'screenState', viewing: true, displays: [], display: '1', secure: true })
    await c.wait('screen', (m) => m.viewing && m.secure === true)

    // Clipboard: the viewer's text (with paste) to the computer, the computer's text back.
    c.send({ t: 'screenClip', text: 'from the phone', paste: true })
    expect(await desk.wait('screenClipIn')).toMatchObject({ text: 'from the phone', paste: true })
    desk.send({ t: 'screenClipOut', text: 'from the pc' })
    expect((await c.wait('screenClip', (m) => !!m.text)).text).toBe('from the pc')

    // A file copied on the computer: a download link for the viewer, useless without its ticket.
    const copied = path.join(dir, 'copied report.txt')
    fs.writeFileSync(copied, 'quarterly numbers')
    desk.send({ t: 'screenClipOut', files: [copied, path.join(dir, 'missing.txt'), 'relative.txt'] })
    const offer = await c.wait('screenClip', (m) => !!m.files)
    expect(offer.files!.map((f) => [f.name, f.size])).toEqual([['copied report.txt', 17]])
    expect(await (await fetch(`${base}${offer.files![0]!.url}?k=${encodeURIComponent(ticket)}`)).text()).toBe('quarterly numbers')
    expect((await fetch(`${base}${offer.files![0]!.url}?k=wrong`)).status).toBe(404)

    // A file from the viewer lands in the received folder under a safe, unique name.
    const sent = await upload('..\\notes:v1.txt', 'hello pc')
    expect(sent.status).toBe(200)
    const name = (await sent.json()).name
    expect(name).toBe('notes_v1.txt')
    expect(fs.readFileSync(path.join(dir, 'received', name), 'utf8')).toBe('hello pc')
    expect((await (await upload('notes_v1.txt', 'again')).json()).name).toBe('notes_v1 (2).txt')
    expect(await desk.wait('screenFile')).toMatchObject({ name: 'notes_v1.txt', from: 'Phone' })
    expect((await upload('x.txt', 'x', 'not-a-ticket')).status).toBe(403)

    // When the share ends, the links stop working.
    c.send({ t: 'screen', action: 'stop' })
    await desk.wait('screenStop', (m) => !!m)
    expect((await fetch(`${base}${offer.files![0]!.url}?k=${encodeURIComponent(ticket)}`)).status).toBe(404)
    desk.ws.close()
  }, 15000)

  it('types a long prompt in pieces, and presses Enter again when the first one is lost', async () => {
    c.send({ t: 'create', rid: 181, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 181)
    const s = hub.sessions.get(made.id)!
    await until(() => s.recentLines(10).some((l) => l.includes('ready')))
    // From here the agent draws what's typed, like a TUI's input box.
    s.write('echo-on\r')
    // What reaches the terminal, with the first Enter swallowed the way a busy TUI swallows it.
    const writes: string[] = []
    const write = s.write.bind(s)
    let dropped = false
    s.write = (d: string): void => {
      writes.push(d)
      if (d === '\r' && !dropped) return void (dropped = true)
      write(d)
    }
    // Longer than a terminal's input buffer (about 4 KB): one write used to arrive cut short.
    const long = Array.from({ length: 1000 }, (_, i) => `w${String(i).padStart(4, '0')}`).join(' ') + ' END'
    s.type(long)
    await until(() => s.logicalLines().some((l) => l.includes(`LEN ${long.length}`)), 10000)
    const enter = writes.indexOf('\r')
    const pieces = writes.slice(0, enter)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.every((p) => p.length <= 512)).toBe(true)
    expect(pieces.join('').replace(/\x1b\[20[01]~/g, '')).toBe(long)
    expect(writes.filter((w) => w === '\r')).toHaveLength(2)
    s.write = write
    c.send({ t: 'kill', id: made.id })
  }, 20000)

  it('keeps the paste marks whole when it types a long message in pieces', async () => {
    c.send({ t: 'create', rid: 182, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 182)
    const s = hub.sessions.get(made.id)!
    await until(() => s.recentLines(10).some((l) => l.includes('ready')))
    s.write('echo-on\r')
    const writes: string[] = []
    const write = s.write.bind(s)
    s.write = (d: string): void => void (writes.push(d), write(d))
    // The message that went missing on 2026-12-15: 1,525 characters, so with its paste marks it
    // came to 3 × 512 + 1 and the last piece was just the "~" of the end mark. Windows' console
    // host lost the cut mark, and Claude Code took the Enter as one more line of the paste.
    const lines = Array.from({ length: 10 }, (_, i) => `- line ${i} ${'x'.repeat(140)}`)
    const text = `${lines.join('\n')}\n${'y'.repeat(1525 - lines.join('\n').length - 1)}`
    expect(text).toHaveLength(1525)
    s.type(text)
    await until(() => writes.includes('\r'), 10000)
    const pieces = writes.slice(0, writes.indexOf('\r'))
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces[0]!.startsWith('\x1b[200~')).toBe(true)
    expect(pieces.at(-1)!.endsWith('\x1b[201~')).toBe(true)
    expect(pieces.every((p) => p.length <= 512)).toBe(true)
    // No piece holds part of a mark: every escape in them is a whole mark.
    for (const p of pieces) expect(p.replace(/\x1b\[20[01]~/g, '')).not.toContain('\x1b')
    expect(pieces.join('').replace(/\x1b\[20[01]~/g, '')).toBe(text)
    await until(() => s.logicalLines().some((l) => l.includes(`LEN ${text.length}`)), 10000)
    s.write = write
    c.send({ t: 'kill', id: made.id })
  }, 20000)

  it('presses Enter again when a long paste sits in the input box as "[Pasted text #1]"', async () => {
    c.send({ t: 'create', rid: 183, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 183)
    const s = hub.sessions.get(made.id)!
    await until(() => s.recentLines(10).some((l) => l.includes('ready')))
    s.write('stand-in-on\r')
    const writes: string[] = []
    const write = s.write.bind(s)
    let dropped = false
    s.write = (d: string): void => {
      writes.push(d)
      if (d === '\r' && !dropped) return void (dropped = true)
      write(d)
    }
    const text = Array.from({ length: 12 }, (_, i) => `point ${i}: ${'z'.repeat(60)}`).join('\n') + '\n\nI changed nothing.'
    s.type(text)
    await until(() => s.recentLines(6).some((l) => l.includes('[Pasted text #1 +13 lines]')), 5000)
    // Its text never shows, only the stand-in; the Enter is pressed again all the same.
    await until(() => s.logicalLines().some((l) => l.includes(`LEN ${text.length}`)), 10000)
    expect(writes.filter((w) => w === '\r')).toHaveLength(2)
    s.write = write
    c.send({ t: 'kill', id: made.id })
  }, 20000)

  it('keeps the cursor hidden for a window that attaches while a TUI agent works', async () => {
    c.send({ t: 'create', rid: 71, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 71)
    const s = hub.sessions.get(made.id)!
    const snap = (): Promise<string> => new Promise((r) => s.snapshot((d) => r(d)))
    await until(() => s.recentLines(10).some((l) => l.includes('ready')))
    expect(await snap()).not.toContain('\x1b[?25l')
    s.type('tui')
    let hidden = await snap()
    for (let i = 0; i < 80 && !hidden.includes('TUI'); i++) hidden = (await sleep(60), await snap())
    expect(hidden.endsWith('\x1b[?25l')).toBe(true)
    expect(hidden).toContain('\x1b[?1006h')
    // Saved across a hub restart too.
    expect(s.saveScreen().endsWith('\x1b[?25l')).toBe(true)
    s.type('tui-show')
    let shown = await snap()
    for (let i = 0; i < 50 && shown.includes('\x1b[?25l'); i++) shown = (await sleep(60), await snap())
    expect(shown).not.toContain('\x1b[?25l')
    expect(shown).not.toContain('\x1b[?1006h')
    c.send({ t: 'remove', id: s.id })
    await c.wait('gone', (m) => m.id === s.id)
  }, 20000)

  it('opens a General line in its own folder, not a project, and keeps an edited AGENTS.md', async () => {
    const home = path.join(dir, 'general-home')
    const realHome = process.env.HOME
    process.env.HOME = home
    try {
      const folder = path.join(home, '.switchboard', 'general')
      c.send({ t: 'create', rid: 80, general: true, cols: 100, rows: 30 })
      const made = await c.wait('created', (m) => m.rid === 80)
      const s = hub.sessions.get(made.id)!
      expect(s.project).toMatchObject({ id: 'general:local', name: 'General', path: folder, where: 'local' })
      expect(s.info().cwd).toBe(folder)
      expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toMatch(/^# General\n\nThis folder is for general questions and research, not a code project/)
      expect(fs.readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
      // General isn't a scanned project, so it never lands in the recent-projects list.
      expect(JSON.stringify(hub.config.data.spaces[adminId]?.projectsOpened ?? {})).not.toContain('general')

      // A second General line reuses the folder and leaves your own notes in AGENTS.md alone.
      fs.writeFileSync(path.join(folder, 'AGENTS.md'), 'mine\n')
      c.send({ t: 'create', rid: 81, general: true, cols: 100, rows: 30 })
      const again = hub.sessions.get((await c.wait('created', (m) => m.rid === 81)).id)!
      expect(again.project?.id).toBe('general:local')
      expect(again.name).not.toBe(s.name)
      expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe('mine\n')

      // No worktrees in General.
      c.send({ t: 'create', rid: 82, general: true, worktree: 'x', cols: 100, rows: 30 })
      expect((await c.wait('error', (m) => m.rid === 82)).message).toContain('A worktree needs a project')

      for (const x of [s, again]) {
        c.send({ t: 'remove', id: x.id })
        await c.wait('gone', (m) => m.id === x.id)
      }
    } finally {
      process.env.HOME = realHome
    }
  }, 30000)

  it('opens Research lines with research tools and the question, meters usage, asks before risky steps, caps spend', async () => {
    const home = path.join(dir, 'research-home')
    const realHome = process.env.HOME
    process.env.HOME = home
    const claudeDir = path.join(dir, 'claude-config')
    fs.mkdirSync(claudeDir, { recursive: true })
    const made: string[] = []
    try {
      // A fake `codex` on disk, so the hub recognises the agent and passes MCP servers with -c.
      const bin = path.join(dir, 'bin-research')
      fs.mkdirSync(bin, { recursive: true })
      const codexBin = path.join(bin, 'codex')
      fs.writeFileSync(codexBin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 })
      const plain = { id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true }
      c.send({ t: 'saveProfiles', defaultProfileId: 'codex', profiles: [plain, { ...plain, id: 'codex-cli', name: 'Codex CLI', command: codexBin, args: [] }] as never })
      await c.wait('profiles', (m) => m.profiles.some((p) => p.id === 'codex-cli'))

      // Research: its own folder and instructions, the keyless research servers, and the question typed in.
      c.send({ t: 'create', rid: 90, profileId: 'codex-cli', research: true, prompt: 'which MCP servers search papers', cols: 100, rows: 30 })
      const r = hub.sessions.get((await c.wait('created', (m) => m.rid === 90)).id)!
      made.push(r.id)
      expect(r.project).toMatchObject({ id: 'research:local', name: 'Research', path: path.join(home, '.switchboard', 'research') })
      expect(fs.readFileSync(path.join(home, '.switchboard', 'research', 'AGENTS.md'), 'utf8')).toMatch(/^# Research\n/)
      await until(() => r.recentLines(40).some((l) => l.includes('GOT: which MCP servers search papers')), 10000)
      // The terminal wraps long lines: join them back up.
      const args = r.recentLines(40).join('')
      expect(args).toContain("mcp_servers.context7.url='https://mcp.context7.com/mcp'")
      expect(args).toContain('mcp_servers.deepwiki.url=')
      expect(args).not.toContain('mcp_servers.tavily') // needs a key
      expect(args).not.toContain('mcp_servers.arxiv') // off by default
      expect(args).toContain('-c analytics.enabled=false -c feedback.enabled=false') // telemetry off (Settings → Privacy)

      // Usage from the status line: shown on the line, listed, and the handover offered at 90%.
      const env = { ...process.env, SWITCHBOARD_SESSION: r.id, SWITCHBOARD_KEY: r.key, SWITCHBOARD_INBOX: path.join(data, 'inbox'), CLAUDE_CONFIG_DIR: claudeDir }
      const pipe = (args: string[], input: string): Promise<{ code: number; out: string }> =>
        new Promise((res) => {
          const p = spawn(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env })
          let out = ''
          p.stdout.on('data', (d) => (out += d))
          p.on('close', (code) => res({ code: code ?? 1, out }))
          p.stdin.end(input)
        })
      const now = Math.floor(Date.now() / 1000)
      const status = { model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 91.4, resets_at: now + 3600 }, seven_day: { used_percentage: 40, resets_at: now + 3 * 86400 } }, cost: { total_cost_usd: 0.4 } }
      const shown = await pipe(['statusline'], JSON.stringify(status))
      expect(shown.out).toContain('Opus · 5h 91% · week 40%')
      await until(() => r.usage?.pct === 91)
      expect(r.usage).toMatchObject({ pct: 91, window: '5h' })
      const usage = await c.wait('usage', (m) => m.list.some((u) => u.fiveHour?.usedPct === 91.4))
      expect(usage.list[0]).toMatchObject({ agent: 'codex', week: { usedPct: 40 } })
      await until(() => r.limit?.warn)
      expect(r.limit!.text).toMatch(/^Used 90% or more of the 5-hour limit/)
      c.send({ t: 'dismissLimit', id: r.id })
      // Usage reports get no reply file.
      await sleep(700)
      expect(fs.readdirSync(path.join(data, 'inbox')).filter((n) => n.endsWith('.reply.json'))).toEqual([])
      // Off until the user turns approvals on themselves.
      expect(JSON.parse(fs.readFileSync(path.join(data, 'inbox', 'policy.json'), 'utf8'))).toEqual({ approvals: false, minutes: 10 })
      const off = await pipe(['approve-hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } }))
      expect(off.code).toBe(0)
      expect(off.out).not.toMatch(/deny/)
      c.send({ t: 'setOptions', options: { approvals: { enabled: true } } })
      await until(() => JSON.parse(fs.readFileSync(path.join(data, 'inbox', 'policy.json'), 'utf8')).approvals === true)

      // Risky steps wait for an answer from a device; everything else goes straight through.
      const ok = await pipe(['approve-hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls -la && git status' } }))
      expect(ok).toEqual({ code: 0, out: '' })
      const build = await pipe(['approve-hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf node_modules dist' } }))
      expect(build.out).toBe('')
      const asking = pipe(['approve-hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git add -A && git push origin main' } }))
      const pending = await c.wait('approvals', (m) => m.list.length === 1)
      expect(pending.list[0]).toMatchObject({ sessionId: r.id, rule: 'push', command: 'git add -A && git push origin main' })
      c.send({ t: 'approve', id: pending.list[0]!.id, allow: true })
      expect(JSON.parse((await asking).out)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Approved in Switchboard.' } })
      const denying = pipe(['approve-hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'psql -c "DROP TABLE users"' } }))
      const p2 = await c.wait('approvals', (m) => m.list.length === 1 && m.list[0]!.rule === 'database')
      c.send({ t: 'approve', id: p2.list[0]!.id, allow: false })
      expect(JSON.parse((await denying).out).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: 'You said no in Switchboard.' })
      // A line started with a short hook timeout still gets a firm no before Claude Code gives up on the hook.
      const t0 = Date.now()
      const unanswered = await pipe(['approve-hook', '60'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' } }))
      expect(JSON.parse(unanswered.out).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: 'No answer within 15 seconds, so Switchboard said no.' })
      expect(Date.now() - t0).toBeLessThan(30_000)

      // A phone with notifications on gets the approval, and can answer it from the notification.
      const crypto = await import('node:crypto')
      const ua = crypto.createECDH('prime256v1')
      ua.generateKeys()
      const auth = crypto.randomBytes(16)
      const endpoint = 'https://web.push.apple.com/QTest'
      c.send({ t: 'pushSubscribe', rid: 95, sub: { endpoint, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }, device: 'iPhone' })
      expect((await c.wait('pushDevices', (m) => m.rid === 95)).list).toMatchObject([{ device: 'iPhone', endpoint }])
      const viaPhone = pipe(['approve-hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin dev' } }))
      await until(() => pushed.some((p) => p.url === endpoint), 10000)
      const sent = pushed.find((p) => p.url === endpoint)!
      expect(sent.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', Urgency: 'high' })
      expect(sent.headers.Authorization).toMatch(/^vapid t=.+, k=.+$/)
      const note = JSON.parse(decryptPush(sent.body, ua, auth))
      expect(note).toMatchObject({ title: expect.stringContaining('wants to run (Push)'), body: 'git push origin dev', approval: { id: expect.any(String), token: expect.any(String) } })
      const answer = (token: string): Promise<Response> =>
        fetch(`http://127.0.0.1:${hub.port}/push/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: note.approval.id, token, allow: true }) })
      expect((await answer('x'.repeat(note.approval.token.length))).status).toBe(404)
      expect((await answer(note.approval.token)).status).toBe(204)
      expect(JSON.parse((await viaPhone).out).hookSpecificOutput).toMatchObject({ permissionDecision: 'allow' })
      expect((await answer(note.approval.token)).status).toBe(404) // once only

      // The iPhone Home Screen app installs from a manifest that carries its pairing.
      const man = await (await fetch(`http://127.0.0.1:${hub.port}/manifest.webmanifest?pair=tok_abcdefghijklmnop`)).json()
      expect(man).toMatchObject({ id: './', start_url: './#pair=tok_abcdefghijklmnop', display: 'standalone' })
      expect((await (await fetch(`http://127.0.0.1:${hub.port}/manifest.webmanifest?pair=<script>`)).json()).start_url).toBe('./')

      // A line on an API key (no plan usage in its status line): its cost counts against the daily cap.
      c.send({ t: 'create', rid: 91, general: true, cols: 100, rows: 30 })
      const paid = hub.sessions.get((await c.wait('created', (m) => m.rid === 91)).id)!
      made.push(paid.id)
      c.send({ t: 'setOptions', options: { dailyBudget: 1 } })
      await c.wait('hub', (m) => m.hub.options.dailyBudget === 1)
      const penv = { ...env, SWITCHBOARD_SESSION: paid.id, SWITCHBOARD_KEY: paid.key }
      const spend = (usd: number): Promise<unknown> =>
        new Promise((res) => {
          const p = spawn(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), 'statusline'], { env: penv })
          p.on('close', res)
          p.stdin.end(JSON.stringify({ cost: { total_cost_usd: usd } }))
        })
      await spend(0.75) // the first report is the baseline (a resumed chat may carry an old total)
      await sleep(700)
      expect(paid.spent).toBeUndefined()
      await spend(2.25)
      const over = await c.wait('notice', (m) => /reached today's cap/.test(m.message))
      expect(over.message).toContain('($1.50 of $1.00)')
      expect(paid.spent).toBe(1.5)
      c.send({ t: 'setOptions', options: { dailyBudget: 0 } })
      await c.wait('hub', (m) => m.hub.options.dailyBudget === 0)
      c.send({ t: 'saveProfiles', defaultProfileId: 'codex', profiles: [plain] as never })
      await c.wait('profiles', (m) => !m.profiles.some((p) => p.id === 'codex-cli'))
    } finally {
      process.env.HOME = realHome
      for (const id of made) {
        c.send({ t: 'remove', id })
        await c.wait('gone', (m) => m.id === id)
      }
    }
  }, 60000)

  it('hands work over with a brief the other agent is told to read', async () => {
    const from = [...hub.sessions.values()].find((x) => x.name === 'codex')!
    const to = [...hub.sessions.values()].find((x) => x.name === 'codex-2')!
    c.send({ t: 'continue', id: from.id, to: 'codex-2' })
    await c.wait('notice', (m) => m.message === 'Handed to @codex-2')
    expect(from.handedTo?.name).toBe('codex-2')
    const briefs = fs.readdirSync(handoffs).filter((f) => f !== 'latest.md')
    expect(briefs).toHaveLength(1)
    const text = fs.readFileSync(path.join(handoffs, briefs[0]!), 'utf8')
    expect(text).toMatch(/^# Handoff: /)
    expect(text).toContain('from @codex')
    expect(fs.readFileSync(path.join(handoffs, 'latest.md'), 'utf8')).toBe(text)
    await until(() => to.recentLines(30).some((l) => l.includes('handed this work to you')), 10000)
  }, 20000)

  it('notices when an agent runs out of quota, and clears it on the next message', async () => {
    const s = [...hub.sessions.values()].find((x) => x.name === 'codex-2')!
    s.type('limit')
    await until(() => s.info().limit?.text.startsWith("You've hit your usage limit"), 8000)
    s.type('carry on')
    await until(() => !s.info().limit, 4000)
  }, 15000)

  it('finds past output in history', async () => {
    c.send({ t: 'historySearch', rid: 9, q: 'hello there' })
    const r = await c.wait('history', (m) => m.rid === 9)
    expect(r.hits.length).toBeGreaterThan(0)
    expect(r.hits[0]!.text.toLowerCase()).toContain('hello there')
    c.send({ t: 'historyRead', rid: 10, sessionId: r.hits[0]!.sessionId, line: r.hits[0]!.line })
    const page = await c.wait('historyPage', (m) => m.rid === 10)
    expect(page.page!.lines.join('\n')).toContain('hello there')
  })

  it('keeps profiles apart and checks PINs', async () => {
    c.send({ t: 'savePerson', person: { name: 'Sam', color: '#8EB1FF' } })
    const p = await c.wait('people', (m) => m.people.length === 2)
    const sam = p.people.find((x) => x.name === 'Sam')!
    expect(sam.admin).toBe(false)

    const other = new Client(hub.port, 'tok')
    await other.open()
    const w = await other.wait('welcome')
    expect(w.me).toBeNull() // two people now: the device has to choose
    other.send({ t: 'signIn', personId: sam.id })
    const mine = await other.wait('welcome', (m) => m.me?.id === sam.id)
    expect(mine.sessions).toEqual([]) // Sam can't see Ada's lines
    other.send({ t: 'setPin', pin: '2468' })
    await other.wait('notice', (m) => m.message === 'PIN set')
    // Members can't point a line at someone else's sign-in.
    other.send({ t: 'saveProfiles', defaultProfileId: 'x', profiles: [{ id: 'x', name: 'C', kind: 'claude', command: 'claude', args: [], color: '#000000', enabled: true, env: { CLAUDE_CONFIG_DIR: '~/.claude' } }] })
    await other.wait('error', (m) => /own accounts/.test(m.message))
    other.ws.close()

    const third = new Client(hub.port, 'tok')
    await third.open()
    await third.wait('welcome')
    third.send({ t: 'signIn', personId: sam.id, pin: '1111' })
    await third.wait('signInFailed')
    third.send({ t: 'signIn', personId: sam.id, pin: '2468' })
    await third.wait('welcome', (m) => m.me?.id === sam.id)
    third.ws.close()
  }, 20000)

  it('offers another agent when one declines, and clears the offer on the next message', async () => {
    const s = [...hub.sessions.values()].find((x) => x.name === 'codex' && x.alive)!
    s.dismissLimit()
    hub.sessions.get(s.id)!.type('decline')
    await until(() => s.declined, 15000)
    expect(s.declined!.text).toMatch(/can't help with that/)
    expect(s.info().declined).toBeTruthy()
    s.type('anything else')
    await until(() => !s.declined, 5000)
  }, 30000)

  it('hands each agent line Switchboard\'s MCP server, and its tools reach other lines', async () => {
    // A fake `claude` on disk, so the hub recognises the agent and adds --mcp-config.
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const claude = path.join(bin, 'claude')
    fs.writeFileSync(claude, `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'fixtures', 'fake-mcp-agent.mjs')}" "$@"\n`, { mode: 0o755 })
    const codexLine = [...hub.sessions.values()].find((x) => x.name === 'codex' && x.alive)!
    c.send({
      t: 'saveProfiles',
      defaultProfileId: 'codex',
      profiles: [
        { id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true },
        { id: 'claude', name: 'Claude', kind: 'claude', command: claude, args: [], color: '#E8875D', enabled: true, agentKeys: true }
      ]
    })
    await c.wait('profiles', (m) => m.profiles.some((p) => p.id === 'claude'))
    c.send({ t: 'create', rid: 40, profileId: 'claude', cwd: codexLine.cwd, cols: 100, rows: 30 })
    const made = await c.wait('created', (m) => m.rid === 40)
    const cl = hub.sessions.get(made.id)!
    // Telemetry is off for this launch (Settings → Privacy, on by default).
    expect((cl as unknown as { profile: { env: Record<string, string> } }).profile.env).toMatchObject({ DISABLE_TELEMETRY: '1', DISABLE_FEEDBACK_COMMAND: '1' })
    await until(() => cl.recentLines(20).some((l) => l.includes('SEND: Sent to @codex')), 15000)
    await until(() => codexLine.recentLines(40).some((l) => l.includes('MCP-HELLO')), 10000)
    expect(codexLine.recentLines(40).join(' ')).toMatch(/Message from @claude, another agent/)
    // Screen control is off by default.
    await until(() => cl.recentLines(20).some((l) => l.includes('SCREEN: Desktop control is off')), 10000)
  }, 40000)

  it('brings lines back after a restart, paused, ready to resume', async () => {
    // With "start lines again after a restart" off (the default since 0.5.3); the next test turns it on.
    c.send({ t: 'setOptions', options: { autoResume: false } })
    await c.wait('hub', (m) => m.hub.options.autoResume === false)
    const before = [...hub.sessions.values()].map((s) => ({ id: s.id, name: s.name, parent: s.parent }))
    expect(before.some((x) => x.parent)).toBe(true)
    c.ws.close()
    await hub.stop()
    // A save that comes due while the hub is leaving must not write its emptied list over everyone's lines.
    ;(hub as unknown as { persist(screens: boolean): void }).persist(false)
    hub = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    const back = [...hub.sessions.values()]
    expect(back.map((s) => ({ id: s.id, name: s.name, parent: s.parent })).sort((a, b) => a.name.localeCompare(b.name))).toEqual(before.sort((a, b) => a.name.localeCompare(b.name)))
    const s = back.find((x) => x.name === 'codex')!
    expect(s.restored).toBe(true)
    expect(s.alive).toBe(false)
    expect(s.resumable).toBe(true)
    expect(s.shots.length).toBe(1)
    // It was running: it comes back paused, so a message would wake it, and nothing started at boot.
    expect(s.info().paused).toBe(true)
    expect(back.some((x) => x.alive)).toBe(false)

    c = new Client(hub.port, 'tok')
    await c.open()
    await c.wait('welcome')
    c.send({ t: 'signIn', personId: adminId })
    await c.wait('welcome', (m) => m.me?.id === adminId)
    // The paused line says what Enter does, and Enter in it picks the conversation back up.
    expect(s.recentLines(10).some((l) => l.includes('Switchboard restarted · this line is paused · press Enter to resume the conversation'))).toBe(true)
    c.send({ t: 'input', id: s.id, data: '\r' })
    await until(() => s.alive && s.recentLines(40).some((l) => l.includes('RESUMED')), 10000)
  }, 30000)

  it('picks running lines up again after an unexpected restart, but not lines someone ended', async () => {
    const restart = async (): Promise<void> => {
      c.ws.close()
      await hub.stop()
      hub = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'test' })
      await hub.start()
      c = new Client(hub.port, 'tok')
      await c.open()
      await c.wait('welcome')
      c.send({ t: 'signIn', personId: adminId })
      await c.wait('welcome', (m) => m.me?.id === adminId)
    }
    c.send({ t: 'setOptions', options: { autoResume: true } })
    await c.wait('hub', (m) => m.hub.options.autoResume === true)
    c.send({ t: 'create', rid: 172, cols: 100, rows: 30 })
    c.send({ t: 'create', rid: 173, cols: 100, rows: 30 })
    const keep = hub.sessions.get((await c.wait('created', (m) => m.rid === 172)).id)!
    const ended = hub.sessions.get((await c.wait('created', (m) => m.rid === 173)).id)!
    await until(() => keep.alive && ended.alive)
    c.send({ t: 'kill', id: ended.id })
    await until(() => !ended.alive)
    await sleep(1200) // the line store saves shortly after a line ends

    // The hub goes down under its lines (a reboot sends SIGTERM, like stop() here).
    await restart()
    const k = hub.sessions.get(keep.id)!
    const e = hub.sessions.get(ended.id)!
    await until(() => k.alive && k.recentLines(40).some((l) => l.includes('RESUMED')), 10000)
    expect(k.restored).toBe(false)
    expect(e.alive).toBe(false)
    expect(e.restored).toBe(true)
    c.send({ t: 'activity', rid: 174 })
    const log = await c.wait('activity', (m) => m.rid === 174)
    expect(log.entries.some((x) => x.text.includes(`Resumed @${k.name}’s conversation after Switchboard restarted`))).toBe(true)

    // Shut down on purpose (Stop hub): nothing starts by itself next time.
    c.send({ t: 'shutdown' })
    await sleep(200)
    await restart()
    await sleep(1500)
    expect(hub.sessions.get(keep.id)!.alive).toBe(false)
    expect(hub.sessions.get(keep.id)!.restored).toBe(true)
  }, 45000)

  it.skipIf(process.platform !== 'linux')('pauses a line: its programs go, its place and conversation stay, also over a restart', async () => {
    const programs = (id: string): number =>
      fs.readdirSync('/proc').filter((p) => {
        try {
          return /^\d+$/.test(p) && fs.readFileSync(`/proc/${p}/environ`, 'utf8').includes(`SWITCHBOARD_SESSION=${id}\0`)
        } catch {
          return false
        }
      }).length
    const open = async (rid: number): Promise<string> => {
      c.send({ t: 'create', rid, cols: 100, rows: 30 })
      return (await c.wait('created', (m) => m.rid === rid)).id
    }
    c.send({ t: 'setOptions', options: { autoResume: true } })
    const id = await open(190)
    const other = await open(191)
    await until(() => hub.sessions.get(id)!.recentLines(40).some((l) => l.includes('READY')) || programs(id) > 0)
    c.send({ t: 'resources', rid: 192, busy: true })
    const before = (await c.wait('resources', (m) => m.rid === 192)).info.lines!
    expect(before[id]).toBeGreaterThan(5)

    c.send({ t: 'pause', id })
    const info = (await c.wait('session', (m) => m.session.id === id && !!m.session.paused)).session
    expect(info.state).toBe('exited')
    await until(() => programs(id) === 0)
    expect(programs(other)).toBeGreaterThan(0)
    expect(hub.sessions.get(id)!.recentLines(10).some((l) => l.includes('Line paused · press Enter to resume'))).toBe(true)
    c.send({ t: 'resources', rid: 193 })
    const after = (await c.wait('resources', (m) => m.rid === 193)).info.lines!
    expect(after[id]).toBeUndefined()
    expect(after[other]).toBeGreaterThan(5)
    await sleep(1200) // the line store saves shortly after

    // A paused line stays paused when the computer comes back; the running one starts again.
    c.ws.close()
    await hub.stop()
    hub = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    await until(() => hub.sessions.get(other)!.alive, 10000)
    await sleep(600)
    expect(hub.sessions.get(id)!.alive).toBe(false)
    expect(hub.sessions.get(id)!.info().paused).toBe(true)

    c = new Client(hub.port, 'tok')
    await c.open()
    await c.wait('welcome')
    c.send({ t: 'signIn', personId: adminId })
    await c.wait('welcome', (m) => m.me?.id === adminId)
    c.send({ t: 'resume', id })
    await until(() => hub.sessions.get(id)!.alive && hub.sessions.get(id)!.recentLines(40).some((l) => l.includes('RESUMED')), 10000)
    expect(hub.sessions.get(id)!.info().paused).toBeUndefined()
  }, 45000)

  it('answers go to the line that opened this one, though another has the same name', async () => {
    const open = async (rid: number, cwd: string): Promise<string> => {
      fs.mkdirSync(cwd, { recursive: true })
      c.send({ t: 'create', rid, cwd, cols: 100, rows: 30 })
      return (await c.wait('created', (m) => m.rid === rid)).id
    }
    const boss = hub.sessions.get(await open(200, path.join(dir, 'one')))!
    const helper = hub.sessions.get(await open(201, path.join(dir, 'two')))!
    const decoy = hub.sessions.get(await open(202, path.join(dir, 'two')))!
    boss.name = decoy.name = 'boss'
    helper.parent = { id: boss.id, name: 'boss' }
    type Inside = { deliver(me: unknown, o: { to: string; text: string; from: unknown; attach: boolean; byAgent: boolean }): Promise<{ id: string }> }
    const deliver = (to: string, from: unknown): Promise<{ id: string }> =>
      (hub as unknown as Inside).deliver((hub as unknown as { config: { data: { people: unknown[] } } }).config.data.people[0], { to, text: 'done', from, attach: false, byAgent: true })
    expect((await deliver('@boss', helper)).id).toBe(boss.id)
    // By id, from anywhere; by name, the opener finds its helper in another folder.
    expect((await deliver(decoy.id, helper)).id).toBe(decoy.id)
    helper.name = 'helper'
    expect((await deliver('helper', boss)).id).toBe(helper.id)
    // Without family ties the name means the one in the same folder, as before.
    helper.parent = undefined
    expect((await deliver('boss', helper)).id).toBe(decoy.id)
  }, 20000)

  it('pauses what has nothing to lose, and a message wakes it with its conversation', async () => {
    // In a folder of its own: names are looked up per project.
    const cwd = path.join(dir, 'nap')
    fs.mkdirSync(cwd, { recursive: true })
    const open = async (rid: number): Promise<import('../src/main/hub/session').Session> => {
      c.send({ t: 'create', rid, cwd, cols: 100, rows: 30 })
      return hub.sessions.get((await c.wait('created', (m) => m.rid === rid)).id)!
    }
    c.send({ t: 'focus', id: null, visible: false })
    const [done, draft, shell, lead] = [await open(300), await open(301), await open(302), await open(303)]
    for (const s of [done, draft, shell, lead]) await until(() => s.state === 'idle' && s.recentLines(40).some((l) => l.includes('ARGS')))
    await sleep(2500) // what they print as they start counts as work for a moment
    done.name = 'napper'
    lead.name = 'lead'
    // It finished while nobody watched: its lamp calls, but there's nothing to cut off.
    ;(done as unknown as { ring(): void }).ring()
    expect(done.state).toBe('waiting')
    expect(done.busyWith).toBeUndefined()
    draft.write('half a prom')
    expect(draft.drafting).toBe(true)
    ;(shell as unknown as { emitOut(d: string): void }).emitOut('\r\n  1 shell still running\r\n')
    await until(() => shell.busyWith === 'background')
    c.send({ t: 'focus', id: lead.id, visible: true })
    await until(() => lead.watched)

    c.send({ t: 'pauseIdle', rid: 310 })
    expect((await c.wait('done', (m) => m.rid === 310)).message).toMatch(/^Paused \d+ lines?/)
    await until(() => !done.alive)
    expect(done.info().paused).toBe(true)
    expect([draft.alive, shell.alive, lead.alive]).toEqual([true, true, true])

    // Asked for by name: the same line, not a new one that knows nothing.
    const before = hub.sessions.size
    type Inside = { deliver(me: unknown, o: { to: string; text: string; from: unknown; attach: boolean; byAgent: boolean }): Promise<{ id: string }>; config: { data: { people: unknown[]; options: { pauseIdleMinutes: number } } }; pauseStale(now: number): Promise<void> }
    const inside = hub as unknown as Inside
    expect((await inside.deliver(inside.config.data.people[0], { to: '@napper', text: 'carry on', from: lead, attach: false, byAgent: true })).id).toBe(done.id)
    expect(hub.sessions.size).toBe(before)
    expect(done.alive).toBe(true)
    await until(() => done.recentLines(40).some((l) => l.includes('GOT: Message from @lead')), 25000)
    // Its opener is found by name too, paused and in another folder.
    lead.parent = { id: done.id, name: 'napper' }
    await until(() => !done.busyWith, 15000)
    done.pause()
    await until(() => !done.alive)
    const far = path.join(dir, 'elsewhere')
    fs.mkdirSync(far, { recursive: true })
    const wasCwd = lead.cwd
    lead.cwd = far
    expect((await inside.deliver(inside.config.data.people[0], { to: '@napper', text: 'all done', from: lead, attach: false, byAgent: true })).id).toBe(done.id)
    lead.cwd = wasCwd
    expect(hub.sessions.size).toBe(before)

    // On its own, after the minutes picked; never when that's off.
    await until(() => !done.busyWith, 15000)
    const later = Date.now() + 3 * 3600_000
    c.send({ t: 'setOptions', options: { pauseIdleMinutes: 0 } })
    await until(() => inside.config.data.options.pauseIdleMinutes === 0)
    await inside.pauseStale(later)
    expect(done.alive).toBe(true)
    c.send({ t: 'setOptions', options: { pauseIdleMinutes: 120 } })
    await until(() => inside.config.data.options.pauseIdleMinutes === 120)
    await inside.pauseStale(Date.now() + 3600_000)
    expect(done.alive).toBe(true)
    // A finished line of yours that you haven't seen keeps calling you; a finished helper doesn't need to.
    ;(done as unknown as { ring(): void }).ring()
    expect(done.state).toBe('waiting')
    await inside.pauseStale(later)
    expect(done.alive).toBe(true)
    done.parent = { id: lead.id, name: 'lead' }
    await inside.pauseStale(later)
    await until(() => !done.alive)
    expect(done.info().paused).toBe(true)
    expect([draft.alive, shell.alive, lead.alive]).toEqual([true, true, true])
    // The line that opened it sees it as paused, not gone.
    c.send({ t: 'children', rid: 311, id: lead.id })
    const kids = (await c.wait('children', (m) => m.rid === 311)).children
    expect(kids.find((k) => k.id === done.id)).toMatchObject({ state: 'exited', paused: true })
    // Several at once start one at a time, in turn.
    draft.write('\x15')
    await until(() => !draft.drafting)
    c.send({ t: 'focus', id: null, visible: false })
    await until(() => !lead.watched)
    for (const x of [draft, lead]) x.pause()
    await until(() => !draft.alive && !lead.alive)
    c.send({ t: 'resumeMany', ids: [done.id, draft.id, lead.id] })
    await until(() => done.alive && draft.alive && lead.alive, 15000)
    expect(lead.info().paused).toBeUndefined()
    c.send({ t: 'setOptions', options: { pauseIdleMinutes: 0 } })
    for (const s of [done, draft, shell, lead]) c.send({ t: 'remove', id: s.id })
    await until(() => !hub.sessions.has(lead.id))
  }, 90000)

  it('refuses a second hub on the same data folder', async () => {
    const two = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'two' })
    await expect(two.start()).rejects.toThrow(/already running/)
  }, 30000)

  it('lets go of clients that vanished, and sends a slow one the screen instead of a backlog', async () => {
    type Inner = { ws: { bufferedAmount: number }; answered: boolean; attached: Set<string>; behind: Set<string> }
    const inside = hub as unknown as { clients: Set<Inner>; checkClients(): void }
    const known = new Set(inside.clients)
    const x = new Client(hub.port, 'tok')
    await x.open()
    await x.wait('welcome')
    x.send({ t: 'signIn', personId: adminId })
    await x.wait('welcome', (m) => m.me?.id === adminId)
    const it = [...inside.clients].find((k) => !known.has(k))!
    c.send({ t: 'create', rid: 320, cols: 100, rows: 30 })
    const id = (await c.wait('created', (m) => m.rid === 320)).id
    const s = hub.sessions.get(id)!
    x.send({ t: 'attach', id, cols: 100, rows: 30 })
    await until(() => it.attached.has(id))
    let queued = 9 * 1024 * 1024
    Object.defineProperty(it.ws, 'bufferedAmount', { configurable: true, get: () => queued })
    ;(s as unknown as { emit(e: string, d: string): void }).emit('data', 'lost in the backlog')
    expect(it.behind.has(id)).toBe(true)
    const shots = x.msgs.filter((m) => m.t === 'snapshot').length
    queued = 0
    await until(() => it.attached.has(id) && x.msgs.filter((m) => m.t === 'snapshot').length > shots)
    expect(x.msgs.some((m) => m.t === 'out' && m.data.includes('lost in the backlog'))).toBe(false)

    // Answering clients stay; one that stopped answering goes at the next check.
    inside.checkClients()
    await until(() => it.answered)
    ;(x.ws as unknown as { _socket: { pause(): void } })._socket.pause()
    inside.checkClients()
    await sleep(200)
    expect(it.answered).toBe(false)
    inside.checkClients()
    await until(() => !inside.clients.has(it))
    expect(c.ws.readyState).toBe(WebSocket.OPEN)
    c.send({ t: 'remove', id })
  }, 30000)

  it('logs what fails, takes reports from windows up to a point, and shows them only to who manages the computer', async () => {
    const inner = hub as unknown as { handle(c: unknown, m: { t: string }): Promise<void> }
    const real = inner.handle.bind(hub)
    inner.handle = (k, m) => (m.t === 'folder' ? Promise.reject(new TypeError('a bug in the hub')) : real(k, m))
    c.send({ t: 'folder', rid: 330, id: 'none' })
    expect((await c.wait('error', (m) => m.rid === 330)).message).toContain('a bug in the hub')
    inner.handle = real
    c.send({ t: 'openables', rid: 331, id: 'none' })
    // A note that isn't a failure (an iPhone that starts the app short) is a warning, not an error.
    c.send({ t: 'clientLog', text: 'The Home Screen app is 62 px shorter than the screen', level: 'warn' })
    for (let i = 0; i < 40; i++) c.send({ t: 'clientLog', text: `window trouble ${i}` })
    c.send({ t: 'logs', rid: 332, lines: 100, problems: true })
    const { lines } = await c.wait('logs', (m) => m.rid === 332)
    expect(lines.find((l) => l.includes('62 px shorter'))).toMatch(/ WARN  window The Home Screen app/)
    const bug = lines.find((l) => l.includes('a bug in the hub'))!
    expect(bug).toMatch(/ERROR request TypeError/)
    expect(bug).toContain('hub.int.test.ts')
    expect(lines.filter((l) => l.includes('window trouble'))).toHaveLength(29)

    const x = new Client(hub.port, 'tok')
    await x.open()
    await x.wait('welcome')
    x.send({ t: 'logs', rid: 333 })
    await x.wait('error', (m) => m.rid === 333)
    expect(x.msgs.some((m) => m.t === 'logs')).toBe(false)
    x.ws.close()
  }, 30000)

  it('gives the lines again when asked, before it says done', async () => {
    const from = c.msgs.length
    c.send({ t: 'refresh', rid: 340 })
    await c.wait('done', (m) => m.rid === 340)
    const got = c.msgs.slice(from)
    const list = got.findIndex((m) => m.t === 'sessions')
    expect(list).toBeGreaterThanOrEqual(0)
    expect(list).toBeLessThan(got.findIndex((m) => m.t === 'done' && m.rid === 340))
    expect((got[list] as { sessions: { id: string }[] }).sessions.map((s) => s.id).sort()).toEqual([...hub.sessions.keys()].filter((id) => hub.sessions.get(id)!.personId === adminId).sort())
  })
})
