// The phone's chat against a real hub and a stand-in Claude Code that writes real-format transcripts.
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import type { ChatItem, ClientMsg, HubMsg } from '../src/shared/protocol'

const root = path.resolve(__dirname, '..')
const pty = await import('node-pty').then(
  () => true,
  () => false
)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 10000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
  }
}

describe.skipIf(!pty)('chat from a phone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-phone-'))
  const realHome = process.env.HOME
  const personId = 'aaaaaaaaaa'
  let hub: import('../src/main/hub/hub').Hub
  let ws: WebSocket
  const msgs: HubMsg[] = []
  let rid = 0
  let line = ''
  const send = (m: ClientMsg): void => ws.send(JSON.stringify(m))
  type Rid<T> = T extends { rid: number } ? Omit<T, 'rid'> : never
  const ask = (m: Rid<ClientMsg>): Promise<HubMsg & { rid: number }> => {
    const r = ++rid
    send({ ...m, rid: r } as ClientMsg)
    return until(() => msgs.find((x): x is HubMsg & { rid: number } => 'rid' in x && x.rid === r))
  }
  /** The conversation as the phone has put it together. */
  const items = (): ChatItem[] => {
    const all = new Map<number, ChatItem>()
    for (const m of msgs) {
      if (m.t !== 'chatFeed' || m.id !== line) continue
      if (m.reset) all.clear()
      m.items.forEach((x) => all.set(x.id, x))
    }
    return [...all.values()]
  }
  const ticket = (): string => msgs.findLast((m) => m.t === 'hub')?.hub.ticket ?? msgs.findLast((m) => m.t === 'welcome')!.hub!.ticket!
  const at = (p: string, k = ticket()): string => `http://127.0.0.1:${hub.port}${p}${p.includes('?') ? '&' : '?'}k=${encodeURIComponent(k)}`
  const menu = () => hub.sessions.get(line)!.info().menu

  beforeAll(async () => {
    process.env.HOME = dir
    const data = path.join(dir, 'data')
    fs.mkdirSync(path.join(dir, 'static/assets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'static/assets/a.js'), '// same again\n'.repeat(500))
    fs.mkdirSync(path.join(dir, 'static/launch'))
    fs.writeFileSync(path.join(dir, 'static/launch/440x956-dark.png'), 'png')
    fs.mkdirSync(data)
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47950,
        httpsPort: 7998,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [{ id: personId, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: {
          [personId]: {
            profiles: [{ id: 'claude', name: 'Claude Code', kind: 'claude', command: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-claude.mjs')], color: '#E8875D', enabled: true, agentKeys: true }],
            defaultProfileId: 'claude',
            projectRoots: []
          }
        }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok`)
    ws.on('message', (raw, bin) => !bin && msgs.push(JSON.parse(String(raw))))
    await until(() => msgs.find((m) => m.t === 'welcome' && m.me))
    const made = await ask({ t: 'create', cwd: dir, cols: 100, rows: 30 })
    line = (made as { id: string }).id
    send({ t: 'chatWatch', id: line })
  }, 30000)
  afterAll(async () => {
    ws?.close()
    await hub?.stop()
    process.env.HOME = realHome
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('sends scripts compressed, and plain to whoever can’t unpack them', async () => {
    const u = `http://127.0.0.1:${hub.port}/assets/a.js`
    const zipped = await fetch(u)
    expect(zipped.headers.get('content-encoding')).toBe('gzip')
    const plain = await fetch(u, { headers: { 'Accept-Encoding': 'identity' } })
    expect(plain.headers.get('content-encoding')).toBeNull()
    expect(await zipped.text()).toBe(await plain.text())
  })

  it('says once in its log that an iPhone asked for a launch image, and nothing about who', async () => {
    const { diag } = await import('../src/main/hub/diag')
    const said = vi.spyOn(diag, 'info')
    try {
      const u = `http://127.0.0.1:${hub.port}/launch/440x956-dark.png`
      for (let i = 0; i < 3; i++) expect((await fetch(u, { headers: { 'User-Agent': 'iPhone OS 26_2' } })).status).toBe(200)
      expect((await fetch(`http://127.0.0.1:${hub.port}/launch/none.png`)).status).toBe(404)
      const lines = said.mock.calls.filter(([area]) => area === 'pwa')
      expect(lines).toEqual([['pwa', 'An iPhone asked for a launch image (440x956-dark.png): iOS still uses them']])
    } finally {
      said.mockRestore()
    }
  })

  it('has no address for things shared from another app: the service worker keeps them', async () => {
    const r = await fetch(`http://127.0.0.1:${hub.port}/share`, { method: 'POST', body: new FormData() })
    expect(r.status).toBe(405)
  })

  it('types a message into the agent and shows both sides', async () => {
    expect((await ask({ t: 'say', id: line, text: 'hello there' })).t).toBe('done')
    await until(() => items().some((x) => x.k === 'agent' && x.text.includes('You said: hello there')), 20000)
    expect(items().filter((x) => x.k === 'you').map((x) => x.text)).toEqual(['hello there'])
  }, 30000)

  it('takes a file with a message, and gives it back only with a ticket', async () => {
    const png = Buffer.from('iVBORw0KGgo=', 'base64')
    const up = await fetch(at(`/upload/${line}?name=${encodeURIComponent('../../my bug.png')}`), { method: 'POST', body: png })
    expect(up.status).toBe(200)
    const { id } = (await up.json()) as { id: string }
    expect(id).not.toMatch(/[\\/]/)
    expect((await fetch(at(`/upload/${line}?name=x.png`, 'wrong'), { method: 'POST', body: png })).status).toBe(403)
    await ask({ t: 'say', id: line, text: 'see this', files: [id] })
    const mine = await until(() => items().find((x) => x.k === 'you' && x.text === 'see this'))
    expect(mine.files).toMatchObject([{ image: true, id }])
    const back = await fetch(at(`/upload/${line}/${id}`))
    expect(Buffer.from(await back.arrayBuffer())).toEqual(png)
    expect((await fetch(at(`/upload/${line}/${id}`, 'wrong'))).ok).toBe(false)
    expect((await fetch(at(`/upload/${line}/${encodeURIComponent('../../switchboard.json')}`))).status).toBeGreaterThanOrEqual(400)
  }, 30000)

  it('shows the agent’s question as choices, and presses only the one that’s still there', async () => {
    await ask({ t: 'say', id: line, text: 'ask' })
    const m = await until(menu)
    expect(m.context).toContain('git push origin main')
    expect((await ask({ t: 'answer', id: line, n: 1, label: 'Something older' })).t).toBe('error')
    expect(menu()).toBeTruthy()
    expect((await ask({ t: 'answer', id: line, n: 1, label: m.options[0]!.label })).t).toBe('done')
    await until(() => items().some((x) => x.text === 'Pushed. You picked 1.'))
    await until(() => !menu())
  }, 30000)

  it('sends a recording to the speech server with its key, and never shows the key', async () => {
    const url = (k?: string): string => at('/voice/transcribe?type=audio%2Fwebm', k)
    expect((await fetch(url(), { method: 'POST', body: 'sound' })).ok).toBe(false)
    let got = { auth: '', body: '' }
    const server = http.createServer((req, res) => {
      const parts: Buffer[] = []
      req.on('data', (d: Buffer) => parts.push(d))
      req.on('end', () => {
        got = { auth: String(req.headers.authorization), body: Buffer.concat(parts).toString() }
        res.setHeader('Content-Type', 'application/json')
        res.end('{"text":"run the tests"}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      send({ t: 'setOptions', options: { voice: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, key: 'sk-secret' } } })
      await until(() => msgs.find((m) => m.t === 'hub' && m.hub.options.voice.hasKey))
      const r = await fetch(url(), { method: 'POST', body: 'sound' })
      expect(await r.json()).toEqual({ text: 'run the tests' })
      expect(got.auth).toBe('Bearer sk-secret')
      expect(got.body).toContain('sound')
      expect((await fetch(url('wrong'), { method: 'POST', body: 'sound' })).status).toBe(403)
      expect(JSON.stringify(msgs)).not.toContain('sk-secret')
    } finally {
      server.close()
    }
  }, 30000)

  it('remembers the lines a line opened, and opens one again after it left the list', async () => {
    type Kids = Extract<HubMsg, { t: 'children' }>
    const kids = async (): Promise<Kids['children']> => ((await ask({ t: 'children', id: line })) as Kids).children
    expect(await kids()).toEqual([])
    // Only a line that proves it's that line counts as the parent.
    await ask({ t: 'create', cwd: dir, cols: 100, rows: 30, parent: { id: line, key: 'made up' } })
    expect(await kids()).toEqual([])
    const child = ((await ask({ t: 'create', cwd: dir, cols: 100, rows: 30, parent: { id: line, key: hub.sessions.get(line)!.key } })) as { id: string }).id
    await ask({ t: 'say', id: child, text: 'check the footer' })
    const open = await until(async () => (await kids()).find((k) => k.id === child && k.chat && k.state === 'idle'), 20000)
    send({ t: 'remove', id: child })
    await until(() => !hub.sessions.has(child))
    const [gone] = await kids()
    expect(gone).toMatchObject({ id: child, chat: open.chat, title: 'check the footer' })
    expect(gone!.state).toBeUndefined()
    const again = (await ask({ t: 'chatResume', agent: 'claude', where: gone!.where, id: gone!.chat! })) as { t: string; id: string }
    expect(again.t).toBe('created')
    expect(hub.sessions.get(again.id)).toMatchObject({ chatId: open.chat, title: 'check the footer', parent: { id: line } })
    expect((await kids()).map((k) => [k.id, !!k.state])).toEqual([[again.id, true]])
  }, 60000)
})
