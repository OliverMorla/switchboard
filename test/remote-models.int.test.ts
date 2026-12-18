// Models on another machine, through a real hub and a made-up LM Studio: the list, opening, and swapping.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { HubMsg, Profile } from '../src/shared/protocol'

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}
const root = path.join(__dirname, '..')
const me = 'aaaaaaaaaa'

async function until<T>(fn: () => T | undefined | false | null, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 40))
  }
}

describe.skipIf(!pty || process.platform === 'win32')('models on another machine', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-remote-'))
  const data = path.join(dir, 'data')
  const msgs: HubMsg[] = []
  const posts: string[] = []
  /** What LM Studio has in memory: model → the nickname it was loaded under. */
  let loaded: Record<string, string> = { big: 'qwen4' }
  let refuse = ''
  let hub: import('../src/main/hub/hub').Hub
  let ws: WebSocket
  let lm: http.Server
  let url = ''
  let rid = 1
  const call = async (m: Record<string, unknown>, sock = ws, list = msgs): Promise<HubMsg & { message?: string; id?: string }> => {
    const id = ++rid
    sock.send(JSON.stringify({ ...m, rid: id }))
    return (await until(() => list.find((x) => 'rid' in x && x.rid === id))) as never
  }
  const profiles = (): Profile[] => hub['config'].space(me).profiles

  beforeAll(async () => {
    const names: Record<string, string> = { big: 'Qwen4 35B Uncensored', small: 'Qwen3.8 27B' }
    lm = http.createServer((q, r) => {
      let body = ''
      q.on('data', (d) => (body += d))
      q.on('end', () => {
        const j = body ? JSON.parse(body) : {}
        const out = (v: unknown, code = 200): void => void (r.writeHead(code, { 'content-type': 'application/json' }), r.end(JSON.stringify(v)))
        if (q.method === 'POST') {
          posts.push(`${q.url!.split('/').pop()} ${j.instance_id ?? `${j.model} ${j.context_length}`}`)
          if (q.url!.endsWith('/unload')) loaded = Object.fromEntries(Object.entries(loaded).filter(([, as]) => as !== j.instance_id))
          else if (j.model === refuse) return out({ error: 'not enough memory' }, 500)
          else loaded[j.model] = j.model
          return out({ ok: true })
        }
        if (q.url === '/v1/models') return out({ data: [...Object.values(loaded), ...Object.keys(names)].map((id) => ({ id })) })
        if (q.url === '/api/v1/models') return out({ models: Object.keys(names).map((key) => ({ type: 'llm', key, display_name: names[key], max_context_length: 262144, loaded_instances: loaded[key] ? [{ id: loaded[key], config: { context_length: 131072 } }] : [] })) })
        out({}, 404)
      })
    })
    await new Promise<void>((r) => lm.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(lm.address() as { port: number }).port}/v1`
    fs.mkdirSync(data)
    fs.mkdirSync(path.join(dir, 'static'))
    fs.writeFileSync(path.join(dir, 'static', 'index.html'), '<!doctype html><title>t</title>')
    // Stands in for OpenCode: shows the config it was started with.
    const fake = path.join(dir, 'fake.mjs')
    fs.writeFileSync(fake, 'console.log(process.env.OPENCODE_CONFIG_CONTENT); setInterval(() => {}, 1000)\n')
    const agent = { id: 'remote-nex', name: 'qwen4', kind: 'opencode', command: process.execPath, args: [fake], color: '#F2C14E', enabled: true, agentKeys: true, remote: { url, model: 'nex', context: 131072, label: 'Mac Studio' } }
    fs.writeFileSync(path.join(data, 'switchboard.json'), JSON.stringify({ version: 2, token: 'tok', port: 47965, httpsPort: 7995, remote: { enabled: false, mode: 'serve' }, autoContinue: false, people: [{ id: me, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }], spaces: { [me]: { profiles: [agent], defaultProfileId: agent.id, projectRoots: [] } } }))
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok`)
    ws.on('message', (raw, bin) => !bin && msgs.push(JSON.parse(String(raw)) as HubMsg))
    await new Promise((r) => ws.once('open', r))
    ws.send(JSON.stringify({ t: 'signIn', personId: me }))
    await until(() => msgs.some((m) => m.t === 'welcome' && m.me))
  }, 30_000)

  afterAll(async () => {
    ws?.close()
    await hub?.stop()
    lm?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('corrects the saved name and lists every model by itself', async () => {
    await until(() => profiles().length === 2)
    expect(profiles().map((p) => [p.name, p.remote?.model, p.remote?.title, p.remote?.label])).toEqual([
      ['qwen4', 'big', 'Qwen4 35B Uncensored', 'Mac Studio'],
      ['Qwen3.8 27B', 'small', 'Qwen3.8 27B', 'Mac Studio']
    ])
    expect(JSON.parse(fs.readFileSync(path.join(data, 'switchboard.json'), 'utf8')).spaces[me].profiles[0].remote.model).toBe('big')
  })

  it('starts a line under the real name, and not one whose model isn’t loaded', async () => {
    const r = await call({ t: 'create', profileId: 'remote-nex', cols: 400, rows: 30 })
    expect(r.t).toBe('created')
    const s = hub.sessions.get(r.id!)!
    expect(s.label).toBe('Qwen4 35B Uncensored · Mac Studio')
    await until(() => s.recentLines(30).join('').includes('Qwen4 35B Uncensored (Mac Studio)'))
    const no = await call({ t: 'create', profileId: profiles()[1]!.id, cols: 80, rows: 30 })
    expect(no).toMatchObject({ t: 'error', message: expect.stringMatching(/^Qwen3\.8 27B isn’t loaded on Mac Studio \(Qwen4 35B Uncensored is\)\. Load it in Settings/) })
    expect(posts).toEqual([])
  })

  it('swaps models when you ask, never for `sb`, and puts the old one back when it can’t', async () => {
    const cli = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok&role=cli`)
    const got: HubMsg[] = []
    cli.on('message', (x, bin) => !bin && got.push(JSON.parse(String(x)) as HubMsg))
    await until(() => got.some((m) => m.t === 'welcome' && m.me))
    expect(await call({ t: 'remoteLoad', url, model: 'small' }, cli, got)).toMatchObject({ t: 'error', message: expect.stringMatching(/Only the user/) })
    cli.close()
    // Nor a server that isn't in your list.
    expect(await call({ t: 'remoteLoad', url: 'http://127.0.0.1:9/v1', model: 'small' })).toMatchObject({ t: 'error', message: 'Add that server first.' })
    expect(posts).toEqual([])

    refuse = 'small'
    const failed = await call({ t: 'remoteLoad', url, model: 'small' })
    expect(failed).toMatchObject({ t: 'error', message: expect.stringMatching(/couldn’t load Qwen3\.8 27B: .*not enough memory.* Qwen4 35B Uncensored is loaded again\./) })
    expect(posts.splice(0)).toEqual(['unload qwen4', 'load small 65536', 'load big 131072'])

    refuse = ''
    expect(await call({ t: 'remoteLoad', url, model: 'small' })).toMatchObject({ t: 'done', message: 'Qwen3.8 27B is loaded on Mac Studio' })
    expect(posts.splice(0)).toEqual(['unload big', 'load small 65536'])
    expect((await call({ t: 'create', profileId: profiles()[1]!.id, cols: 80, rows: 30 })).t).toBe('created')
    // Back again, with the context it had.
    expect((await call({ t: 'remoteLoad', url, model: 'big' })).t).toBe('done')
    expect(posts).toEqual(['unload small', 'load big 131072'])
  }, 30_000)

  it('keeps a removed model away', async () => {
    ws.send(JSON.stringify({ t: 'saveProfiles', profiles: profiles().slice(0, 1), defaultProfileId: 'remote-nex' }))
    await until(() => profiles().length === 1)
    expect(await call({ t: 'remoteProbe', url })).toMatchObject({ t: 'remoteModels', models: [{ id: 'big' }, { id: 'small' }] })
    expect(profiles().map((p) => p.id)).toEqual(['remote-nex'])
  })
})
