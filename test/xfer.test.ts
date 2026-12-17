import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkStart, pushFile, sha256File, XferError, XferReceiver, xferId, XFER_KEEP_MS } from '../src/main/hub/xfer'
import { identify, isTailnetAddress, ownDeviceRefusal, parseWhois } from '../src/main/hub/tailnet-id'
import { Sends, type SendsDeps } from '../src/main/hub/sends'
import type { SendJob } from '../src/shared/protocol'

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sb-xfer-'))
const LOGIN = 'me@example.com'

async function* chunks(b: Buffer, size = 1000): AsyncIterable<Buffer> {
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size)
}

/** A stand-in for the other hub's HTTP side, in-process, with ways to break the connection. */
function fakeHub(rx: XferReceiver, o: { dropEvery?: number; cutAfterBytes?: number } = {}) {
  let puts = 0
  const calls: string[] = []
  const f = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input))
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${u.pathname}${u.search}`)
    const json = (status: number, body: object): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    try {
      if (method === 'POST' && u.pathname === '/xfer') {
        const s = checkStart(JSON.parse(String(init!.body)))
        if (typeof s === 'string') return json(400, { error: s })
        return json(200, rx.start({ ...s, login: LOGIN }))
      }
      const id = u.pathname.split('/')[2]!
      if (method === 'GET') return rx.meta(id) ? json(200, { have: rx.have(id) }) : json(404, {})
      if (method === 'PUT') {
        puts++
        let body = Buffer.from(init!.body as Buffer)
        // The connection drops part-way through this piece: some bytes arrive, the answer doesn't.
        const drop = o.dropEvery && puts % o.dropEvery === 0
        if (drop) body = body.subarray(0, Math.floor(body.length / 2))
        const r = await rx.append(id, Number(u.searchParams.get('offset')), chunks(body), LOGIN)
        if (drop) throw new TypeError('fetch failed')
        return json(200, { have: r.have, done: !!r.done, inboxId: r.done ? 'inbox1' : undefined })
      }
    } catch (e) {
      if (e instanceof XferError) return json(e.status, { error: e.message, have: e.have })
      throw e
    }
    return json(404, {})
  }) as typeof fetch
  return { f, calls }
}

describe('receiving a file', () => {
  it('starts, takes pieces in order only, checks the SHA-256 and hands the file over', async () => {
    const rx = new XferReceiver(tmp())
    const data = crypto.randomBytes(5000)
    const sha256 = crypto.createHash('sha256').update(data).digest('hex')
    const { id, have } = rx.start({ name: 'a.bin', size: data.length, sha256, type: 'application/octet-stream', from: 'laptop', login: LOGIN })
    expect(have).toBe(0)
    expect(id).toBe(xferId({ name: 'a.bin', size: 5000, sha256, login: LOGIN }))
    expect((await rx.append(id, 0, chunks(data.subarray(0, 2000)), LOGIN)).have).toBe(2000)
    // Starting again finds it, with what's there.
    expect(rx.start({ name: 'a.bin', size: 5000, sha256, type: 'x/y', from: 'laptop', login: LOGIN }).have).toBe(2000)
    await expect(rx.append(id, 0, chunks(data), LOGIN)).rejects.toMatchObject({ status: 409, have: 2000 })
    await expect(rx.append(id, 2000, chunks(data.subarray(2000)), 'someone@else.com')).rejects.toMatchObject({ status: 404 })
    const r = await rx.append(id, 2000, chunks(data.subarray(2000)), LOGIN)
    expect(r.done?.meta).toMatchObject({ name: 'a.bin', from: 'laptop' })
    expect(fs.readFileSync(r.done!.file).equals(data)).toBe(true)
  })

  it('throws away a file that arrives damaged, and refuses more than its size', async () => {
    const rx = new XferReceiver(tmp())
    const { id } = rx.start({ name: 'b', size: 10, sha256: 'a'.repeat(64), type: 'x/y', from: 'pc', login: LOGIN })
    await expect(rx.append(id, 0, chunks(Buffer.alloc(11)), LOGIN)).rejects.toMatchObject({ status: 400 })
    const { id: id2 } = rx.start({ name: 'c', size: 4, sha256: 'b'.repeat(64), type: 'x/y', from: 'pc', login: LOGIN })
    await expect(rx.append(id2, 0, chunks(Buffer.from('abcd')), LOGIN)).rejects.toMatchObject({ status: 422 })
    expect(rx.meta(id2)).toBeUndefined()
  })

  it('caps what may be on its way at once, and forgets transfers after a day', () => {
    let now = 1_000_000
    const dir = tmp()
    const rx = new XferReceiver(dir, () => now)
    for (let i = 0; i < 8; i++) rx.start({ name: `f${i}`, size: 1, sha256: 'c'.repeat(64), type: 'x/y', from: 'pc', login: LOGIN })
    expect(() => rx.start({ name: 'f9', size: 1, sha256: 'c'.repeat(64), type: 'x/y', from: 'pc', login: LOGIN })).toThrow(/Too many/)
    now += XFER_KEEP_MS + 1
    expect(rx.start({ name: 'f9', size: 1, sha256: 'c'.repeat(64), type: 'x/y', from: 'pc', login: LOGIN }).have).toBe(0)
    expect(fs.readdirSync(dir).length).toBe(2)
  })

  it('checks what a start says', () => {
    expect(checkStart({ name: 'x', size: 5, sha256: 'A'.repeat(64) })).toMatchObject({ sha256: 'a'.repeat(64), type: 'application/octet-stream', from: 'another computer' })
    expect(checkStart({ name: '', size: 5, sha256: 'a'.repeat(64) })).toMatch(/no name/)
    expect(checkStart({ name: 'x', size: 5 * 1024 ** 3, sha256: 'a'.repeat(64) })).toMatch(/4 GB/)
    expect(checkStart({ name: 'x', size: 5, sha256: 'nope' })).toMatch(/checksum/)
    expect(checkStart({ name: 'x', size: 5, sha256: 'a'.repeat(64), type: 'text/html; x' })).toMatchObject({ type: 'application/octet-stream' })
  })
})

describe('sending a file', () => {
  const file = (n: number): { p: string; data: Buffer } => {
    const p = path.join(tmp(), 'report.pdf')
    const data = crypto.randomBytes(n)
    fs.writeFileSync(p, data)
    return { p, data }
  }
  const noWait = async (): Promise<void> => {}

  it('sends it in pieces and lands it intact', async () => {
    const rx = new XferReceiver(tmp())
    const { p, data } = file(50_000)
    const { f, calls } = fakeHub(rx)
    const seen: string[] = []
    const r = await pushFile('https://mac.tail0.ts.net:7317', p, { name: 'report.pdf', from: 'desktop', fetch: f, chunk: 16_384, onProgress: (x) => seen.push(x.phase) })
    expect(r.sha256).toBe(await sha256File(p))
    expect(r.inboxId).toBe('inbox1')
    expect(calls.filter((c) => c.startsWith('PUT')).length).toBe(4)
    expect(seen[0]).toBe('checking')
    expect(seen.at(-1)).toBe('sending')
    expect(data.length).toBe(50_000)
  })

  it('picks up after the connection drops mid-piece, from what arrived', async () => {
    const rx = new XferReceiver(tmp())
    const { p, data } = file(40_000)
    const { f, calls } = fakeHub(rx, { dropEvery: 2 })
    const phases: string[] = []
    let landed: Buffer | undefined
    const real = rx.append.bind(rx)
    rx.append = async (...a) => {
      const r = await real(...a)
      if (r.done) landed = fs.readFileSync(r.done.file)
      return r
    }
    await pushFile('https://mac.tail0.ts.net:7317/', p, { name: 'report.pdf', from: 'desktop', fetch: f, chunk: 10_000, wait: noWait, onProgress: (x) => phases.push(x.phase) })
    expect(landed?.equals(data)).toBe(true)
    expect(phases).toContain('retrying')
    expect(calls.some((c) => c.startsWith('GET /xfer/'))).toBe(true)
  })

  it('resumes a transfer a crash left half done', async () => {
    const rx = new XferReceiver(tmp())
    const { p, data } = file(30_000)
    const sha256 = await sha256File(p)
    const { id } = rx.start({ name: 'report.pdf', size: data.length, sha256, type: 'application/octet-stream', from: 'desktop', login: LOGIN })
    await rx.append(id, 0, chunks(data.subarray(0, 20_000)), LOGIN)
    const { f, calls } = fakeHub(rx)
    await pushFile('https://mac.tail0.ts.net:7317/', p, { name: 'report.pdf', from: 'desktop', fetch: f, chunk: 100_000, sha256 })
    expect(calls.filter((c) => c.startsWith('PUT'))).toEqual([`PUT /xfer/${id}?offset=20000`])
  })

  it('gives up after tries in a row with nothing getting through, and says so', async () => {
    const { p } = file(10)
    const f = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    await expect(pushFile('https://x.tail0.ts.net/', p, { name: 'a', from: 'pc', fetch: f, tries: 3, wait: noWait })).rejects.toThrow(/Couldn’t reach it\. Gave up after 3 tries/)
  })

  it('stops when cancelled', async () => {
    const { p } = file(10)
    const ac = new AbortController()
    ac.abort()
    await expect(pushFile('https://x.tail0.ts.net/', p, { name: 'a', from: 'pc', signal: ac.signal })).rejects.toThrow(/Cancel/)
  })

  it('says when the other Switchboard is too old to receive', async () => {
    const { p } = file(10)
    const f = (async () => new Response('', { status: 404 })) as typeof fetch
    await expect(pushFile('https://x.tail0.ts.net/', p, { name: 'a', from: 'pc', fetch: f })).rejects.toThrow(/too old/)
  })
})

describe('who is calling, from Tailscale', () => {
  const whois = async (ip: string) =>
    ({ '100.101.1.1': { login: LOGIN, node: 'laptop.tail0.ts.net' }, '100.101.1.2': { tags: ['tag:ci'], node: 'ci.tail0.ts.net' }, '100.101.1.3': { login: 'other@example.com' } })[ip]

  it('knows tailnet addresses', () => {
    expect(isTailnetAddress('100.64.0.1')).toBe(true)
    expect(isTailnetAddress('100.127.255.255')).toBe(true)
    expect(isTailnetAddress('100.128.0.1')).toBe(false)
    expect(isTailnetAddress('::ffff:100.100.1.1')).toBe(true)
    expect(isTailnetAddress('fd7a:115c:a1e0::1')).toBe(true)
    expect(isTailnetAddress('192.168.1.5')).toBe(false)
  })

  it('asks whois about direct callers, and refuses tagged machines and other accounts', async () => {
    expect(await identify({ remoteAddress: '100.101.1.1', headers: { 'tailscale-user-login': 'forged@example.com' } }, whois)).toMatchObject({ kind: 'tailnet', login: LOGIN })
    const tagged = await identify({ remoteAddress: '100.101.1.2', headers: {} }, whois)
    expect(tagged).toMatchObject({ tags: ['tag:ci'] })
    expect(ownDeviceRefusal(tagged, LOGIN)).toMatch(/tagged/)
    expect(ownDeviceRefusal(await identify({ remoteAddress: '100.101.1.3', headers: {} }, whois), LOGIN)).toMatch(/another Tailscale account/)
    expect(ownDeviceRefusal(await identify({ remoteAddress: '100.101.1.1', headers: {} }, whois), LOGIN)).toBeNull()
  })

  it('behind Serve, checks the one forwarded address against the header', async () => {
    const serve = (h: Record<string, string>) => identify({ remoteAddress: '127.0.0.1', headers: h }, whois)
    expect(ownDeviceRefusal(await serve({ 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.101.1.1' }), LOGIN)).toBeNull()
    // The header names someone whois doesn't.
    expect(await serve({ 'tailscale-user-login': 'other@example.com', 'x-forwarded-for': '100.101.1.1' })).toMatchObject({ doubt: expect.stringMatching(/doesn’t match/) })
    // No forwarded address, two, or one off the tailnet: it didn't come through Serve.
    expect(await serve({ 'tailscale-user-login': LOGIN })).toMatchObject({ doubt: expect.stringMatching(/Serve/) })
    expect(await serve({ 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.101.1.1, 100.101.1.3' })).toMatchObject({ doubt: expect.any(String) })
    expect(await serve({ 'tailscale-user-login': LOGIN, 'x-forwarded-for': '203.0.113.9' })).toMatchObject({ doubt: expect.any(String) })
    // A tagged machine through Serve has no header; whois names it.
    expect(await serve({ 'x-forwarded-for': '100.101.1.2' })).toMatchObject({ tags: ['tag:ci'] })
    expect(await identify({ remoteAddress: '127.0.0.1', headers: {} }, whois)).toEqual({ kind: 'local' })
    expect(ownDeviceRefusal({ kind: 'local' }, LOGIN)).toMatch(/another computer/)
  })

  it('reads whois output, with tagged machines as tags only', () => {
    expect(parseWhois({ Node: { Name: 'laptop.tail0.ts.net.' }, UserProfile: { LoginName: LOGIN } })).toEqual({ login: LOGIN, node: 'laptop.tail0.ts.net' })
    expect(parseWhois({ Node: { Name: 'ci.tail0.ts.net.', Tags: ['tag:ci'] }, UserProfile: { LoginName: 'tagged-devices' } })).toEqual({ tags: ['tag:ci'], node: 'ci.tail0.ts.net' })
    expect(parseWhois({ Node: {}, UserProfile: { LoginName: 'tagged-devices' } })).toEqual({ tags: ['tagged-devices'] })
    expect(parseWhois({ Node: {}, UserProfile: {} })).toBeUndefined()
    expect(parseWhois(null)).toBeUndefined()
  })
})

describe('the list of files on their way', () => {
  const setup = (push: SendsDeps['push'], taildrop: SendsDeps['taildrop'] = async () => ({ ok: true })) => {
    const root = tmp()
    const seen: SendJob[][] = []
    const s = new Sends(path.join(root, 'sends'), { from: () => 'desk', push, taildrop, changed: (j) => seen.push(j) })
    return { s, seen, root }
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

  it('sends a staged copy, then removes it', async () => {
    const { s } = setup(async (_b, _f, o) => (o.onProgress?.({ phase: 'sending', done: 5, total: 10 }), { id: 'x', sha256: 'h' }))
    const slot = s.stagePath('a.txt')
    fs.writeFileSync(slot.file, '0123456789')
    const j = s.start({ file: slot.file, name: 'a.txt', size: 10, target: { name: 'mac', via: 'switchboard', address: 'https://mac' }, staged: true, by: 'codex' })
    expect(j).toMatchObject({ to: 'mac', via: 'switchboard', by: 'codex' })
    await settle()
    expect(s.list()[0]).toMatchObject({ state: 'sent', done: 10 })
    expect(fs.existsSync(path.dirname(slot.file))).toBe(false)
  })

  it('cancels, resumes with the checksum it had, and dismisses', async () => {
    let calls = 0
    const { s } = setup(
      (_b, _f, o) =>
        new Promise((resolve, reject) => {
          calls++
          if (calls === 1) o.signal?.addEventListener('abort', () => reject(new Error('Cancelled.')))
          else resolve({ id: 'x', sha256: 'h' })
        })
    )
    const f = path.join(tmp(), 'b.bin')
    fs.writeFileSync(f, 'x')
    const j = s.start({ file: f, name: 'b.bin', size: 1, target: { name: 'mac', via: 'switchboard', address: 'https://mac' } })
    expect(s.cancel(j.id)).toBe(true)
    await settle()
    expect(s.list()[0]!.state).toBe('cancelled')
    expect(s.resume(j.id)).toBe(true)
    await settle()
    expect(s.list()[0]!.state).toBe('sent')
    expect(s.resume(j.id)).toBe(false)
    expect(s.dismiss(j.id)).toBe(true)
    expect(s.list()).toEqual([])
    // An Inbox item isn't a copy: it stays.
    expect(fs.existsSync(f)).toBe(true)
  })

  it('sends with Taildrop to devices without Switchboard, and says why it failed', async () => {
    const got: string[][] = []
    const { s } = setup(undefined, async (files, target) => (got.push([...files, target]), { ok: false, error: 'Tailscale said: no such peer' }))
    const f = path.join(tmp(), 'c.jpg')
    fs.writeFileSync(f, 'x')
    s.start({ file: f, name: 'c.jpg', size: 1, target: { name: 'phone', via: 'taildrop', address: '100.101.1.3' } })
    await settle()
    expect(got).toEqual([[f, '100.101.1.3']])
    expect(s.list()[0]).toMatchObject({ via: 'taildrop', state: 'failed', error: 'Tailscale said: no such peer' })
  })
})
