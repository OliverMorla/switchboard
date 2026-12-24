import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkPeerOpen, openOnPeer, PeerError, PeerLines, peerPrompt, PEER_FILES_MAX, PEER_PROMPT_MAX, readPeerLine } from '../src/main/hub/peer-open'
import { Sends } from '../src/main/hub/sends'

describe('checkPeerOpen', () => {
  it('takes a prompt and normalises the rest', () => {
    expect(checkPeerOpen({ prompt: '  fix the build  ', agent: 'codex', project: ' switchboard ', name: '@Laptop-Fix', effort: 'HIGH', from: 'desktop', by: '@Claude' })).toEqual({
      prompt: 'fix the build',
      agent: 'codex',
      project: 'switchboard',
      name: 'laptop-fix',
      effort: 'high',
      from: 'desktop',
      by: 'claude'
    })
  })

  it('needs a prompt, and one that fits', () => {
    expect(checkPeerOpen({ from: 'desktop' })).toMatch(/prompt/)
    expect(checkPeerOpen({ prompt: '   ' })).toMatch(/prompt/)
    expect(checkPeerOpen({ prompt: 'x'.repeat(PEER_PROMPT_MAX + 1) })).toMatch(/as a file/)
    expect(checkPeerOpen(null)).toMatch(/JSON object/)
    expect(checkPeerOpen([1])).toMatch(/JSON object/)
  })

  it('refuses names that could be anything but what they say', () => {
    expect(checkPeerOpen({ prompt: 'p', agent: 'codex; rm -rf /' })).toMatch(/agent/)
    expect(checkPeerOpen({ prompt: 'p', name: 'has space' })).toMatch(/call sign/)
    expect(checkPeerOpen({ prompt: 'p', model: 'gpt $(whoami)' })).toMatch(/model/)
    expect(checkPeerOpen({ prompt: 'p', effort: 'very-high!' })).toMatch(/Effort/)
  })

  it('takes files only as Inbox ids, deduplicated and capped', () => {
    expect(checkPeerOpen({ prompt: 'p', files: ['../../etc/passwd'] })).toMatch(/Inbox ids/)
    expect(checkPeerOpen({ prompt: 'p', files: 'a1b2c3' })).toMatch(/Inbox ids/)
    expect(checkPeerOpen({ prompt: 'p', files: Array.from({ length: PEER_FILES_MAX + 1 }, (_, i) => `abcdef${String(i).padStart(2, '0')}`) })).toMatch(/Zip/)
    expect(checkPeerOpen({ prompt: 'p', files: ['a1b2c3d4e5f6', 'a1b2c3d4e5f6'] })).toMatchObject({ files: ['a1b2c3d4e5f6'] })
    expect(checkPeerOpen({ prompt: 'p', files: [] })).not.toHaveProperty('files')
  })

  it('names an unknown sender plainly and drops a bad line name', () => {
    expect(checkPeerOpen({ prompt: 'p', by: 'not a sign' })).toEqual({ prompt: 'p', from: 'another computer' })
  })
})

describe('peerPrompt', () => {
  it('says who it is from, the task, and where the files are here', () => {
    expect(peerPrompt({ prompt: 'Summarise the report.', from: 'desktop', by: 'claude' }, [{ name: 'report.pdf', path: '/mnt/c/Users/me/Inbox/report.pdf' }])).toBe(
      'From @claude on desktop (another of the user’s computers), through Switchboard:\n\nSummarise the report.\n\nFiles sent with it, now in this computer’s Switchboard Inbox:\n- report.pdf: /mnt/c/Users/me/Inbox/report.pdf'
    )
    expect(peerPrompt({ prompt: 'hi', from: 'desktop' })).toBe('From desktop (another of the user’s computers), through Switchboard:\n\nhi')
  })
})

describe('PeerLines', () => {
  it('lets only the account that opened a line read it back', () => {
    const p = new PeerLines()
    p.note({ id: 'aaaaaaaaaa', login: 'Me@Example.com', from: 'desktop', at: 1 })
    expect(p.get('aaaaaaaaaa', 'me@example.com')?.from).toBe('desktop')
    expect(p.get('aaaaaaaaaa', 'mallory@example.com')).toBeUndefined()
    expect(p.get('bbbbbbbbbb', 'me@example.com')).toBeUndefined()
  })

  it('keeps the newest 200', () => {
    const p = new PeerLines()
    for (let i = 0; i < 210; i++) p.note({ id: `id${i}`, login: 'me@example.com', from: 'd', at: i })
    expect(p.get('id0', 'me@example.com')).toBeUndefined()
    expect(p.get('id209', 'me@example.com')).toBeDefined()
  })
})

describe('openOnPeer and readPeerLine', () => {
  const json = (status: number, body: object): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('posts the request as JSON and returns the line', async () => {
    const seen: { url: string; init?: RequestInit }[] = []
    const f = (async (url: string | URL, init?: RequestInit) => (seen.push({ url: String(url), init }), json(200, { id: 'abc123def0', name: 'claude', agent: 'Claude Code', where: 'General' }))) as typeof fetch
    const r = await openOnPeer('https://laptop.tail.ts.net', { prompt: 'p', from: 'desktop' }, { machine: 'laptop', fetch: f })
    expect(r).toEqual({ id: 'abc123def0', name: 'claude', agent: 'Claude Code', where: 'General' })
    expect(seen[0]!.url).toBe('https://laptop.tail.ts.net/peer/open')
    expect(seen[0]!.init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(JSON.parse(String(seen[0]!.init!.body))).toEqual({ prompt: 'p', from: 'desktop' })
  })

  it('passes on what the other computer said, and names an old Switchboard', async () => {
    const said = (async () => json(403, { error: 'laptop doesn’t let your other computers start lines.' })) as unknown as typeof fetch
    await expect(openOnPeer('https://laptop', { prompt: 'p', from: 'd' }, { machine: 'laptop', fetch: said })).rejects.toMatchObject({ message: 'laptop doesn’t let your other computers start lines.', status: 403 })
    const old = (async () => new Response('', { status: 404 })) as unknown as typeof fetch
    await expect(openOnPeer('https://laptop', { prompt: 'p', from: 'd' }, { machine: 'laptop', fetch: old })).rejects.toThrow(/too old/)
    const down = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    await expect(openOnPeer('https://laptop', { prompt: 'p', from: 'd' }, { machine: 'laptop', fetch: down })).rejects.toThrow(/Couldn’t reach laptop: ECONNREFUSED/)
  })

  it('gives up on a computer that never answers', async () => {
    const hang = ((_u: string, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
    await expect(openOnPeer('https://laptop', { prompt: 'p', from: 'd' }, { machine: 'laptop', fetch: hang, ms: 50 })).rejects.toThrow(/didn’t answer in 0 s/)
  })

  it('reads a line by id only', async () => {
    const f = (async (url: string | URL) => json(200, { id: 'abc123def0', name: 'claude', state: 'idle', lines: [String(url)] })) as typeof fetch
    const r = await readPeerLine('https://laptop/', 'abc123def0', 99999, { machine: 'laptop', fetch: f })
    expect(r.lines[0]).toBe('https://laptop/peer/lines/abc123def0?n=5000')
    await expect(readPeerLine('https://laptop/', '../etc', 10, { machine: 'laptop', fetch: f })).rejects.toBeInstanceOf(PeerError)
  })
})

describe('Sends.outcome', () => {
  const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sb-peer-'))
  const target = { name: 'laptop', via: 'switchboard' as const, address: 'https://laptop' }

  it('waits for a send to land and gives its Inbox id', async () => {
    let finish!: () => void
    const s = new Sends(path.join(tmp(), 'sends'), {
      from: () => 'desk',
      push: () => new Promise((resolve) => (finish = () => resolve({ id: 'x', sha256: 'h', inboxId: 'a1b2c3d4e5f6' }))),
      taildrop: async () => ({ ok: true }),
      changed: () => {}
    })
    const file = path.join(tmp(), 'a.txt')
    fs.writeFileSync(file, 'abc')
    const j = s.start({ file, name: 'a.txt', size: 3, target })
    const waiting = s.outcome(j.id, 5000)
    finish()
    expect(await waiting).toEqual({ state: 'sent', to: 'laptop', via: 'switchboard', inboxId: 'a1b2c3d4e5f6' })
    // Already over: at once, and the Inbox id stays out of what the app sees.
    expect(await s.outcome(j.id, 10)).toMatchObject({ state: 'sent', inboxId: 'a1b2c3d4e5f6' })
    expect(s.list()[0]).not.toHaveProperty('inboxId')
  })

  it('says why a send failed, timed out, or went', async () => {
    const s = new Sends(path.join(tmp(), 'sends'), {
      from: () => 'desk',
      push: async (_b, _f, o) => {
        if (o.name === 'bad.txt') throw new Error('laptop is full')
        return new Promise(() => {})
      },
      taildrop: async () => ({ ok: true }),
      changed: () => {}
    })
    const file = path.join(tmp(), 'f.txt')
    fs.writeFileSync(file, 'abc')
    const bad = s.start({ file, name: 'bad.txt', size: 3, target })
    expect(await s.outcome(bad.id, 5000)).toMatchObject({ state: 'failed', error: 'laptop is full' })
    const slow = s.start({ file, name: 'slow.txt', size: 3, target })
    expect(await s.outcome(slow.id, 30)).toMatchObject({ state: 'failed', error: 'Still sending slow.txt after 0 s.' })
    const waiting = s.outcome(slow.id, 5000)
    s.dismiss(slow.id)
    expect(await waiting).toMatchObject({ state: 'gone' })
    expect(await s.outcome('nope', 10)).toMatchObject({ state: 'gone' })
  })
})

describe('useDaemonSocket (a Mac with both the Tailscale app and tailscaled)', () => {
  it('talks to the daemon only when it is the connected one and the app is not', async () => {
    const { useDaemonSocket } = await import('../src/main/hub/tailscale')
    expect(useDaemonSocket('NeedsLogin', 'Running')).toBe(true) // the Mac Studio on 2026-12-23
    expect(useDaemonSocket(undefined, 'Running')).toBe(true) // the app isn't answering at all
    expect(useDaemonSocket('Running', 'Running')).toBe(false) // the app wins when it runs
    expect(useDaemonSocket('NeedsLogin', 'NeedsLogin')).toBe(false)
    expect(useDaemonSocket('NeedsLogin', undefined)).toBe(false)
  })
})
