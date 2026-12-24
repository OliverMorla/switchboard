// An OpenCode 2 line started with a model, before the hub's own version check has answered:
// a real hub, a real PTY, and a stand-in `opencode` on PATH that is slow to say its version.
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
async function until<T>(fn: () => T | undefined | false | null, ms = 10000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(60)
  }
}

describe.skipIf(!pty || process.platform === 'win32')('OpenCode 2 launches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-oc2-'))
  const data = path.join(dir, 'data')
  const bin = path.join(dir, 'bin')
  const adminId = 'aaaaaaaaaa'
  const was = { PATH: process.env.PATH, HOME: process.env.HOME, SHELL: process.env.SHELL }
  let hub: import('../src/main/hub/hub').Hub
  let ws: WebSocket
  const msgs: HubMsg[] = []
  const send = (m: ClientMsg): void => ws.send(JSON.stringify(m))
  const reply = (rid: number): Promise<HubMsg> => until(() => msgs.find((m) => (m as { rid?: number }).rid === rid), 15000)
  const screen = (id: string, tag: string): string => hub.sessions.get(id)?.logicalLines().filter((x) => x.startsWith(tag)).at(-1) ?? ''
  const asked = (): number => (fs.existsSync(path.join(dir, 'asked')) ? fs.readFileSync(path.join(dir, 'asked'), 'utf8').length : 0)

  beforeAll(async () => {
    // `opencode`: 1.5 s to say it is 2.4.5 (the hub asks as it starts); otherwise the fake agent,
    // which prints its arguments, after the config it was given.
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(
      path.join(bin, 'opencode'),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then printf x >> '${dir}/asked'; sleep 1.5; echo "opencode v2.4.5"; exit 0; fi\n` +
        `printf 'CONFIG: %s\\r\\n' "$OPENCODE_CONFIG_CONTENT"\nexec '${process.execPath}' '${fake}' "$@"\n`,
      { mode: 0o755 }
    )
    // Nothing may reach the real OpenCode or its data: a home of its own, and a "login shell" that
    // reports the PATH it was given (the hub reads PATH from one) holding the stand-in only.
    fs.writeFileSync(path.join(bin, 'shell'), `#!/bin/sh\nprintf '__SB_PATH__%s__SB_PATH__' "$PATH"\n`, { mode: 0o755 })
    fs.mkdirSync(path.join(dir, 'home'), { recursive: true })
    Object.assign(process.env, { PATH: `${bin}:/usr/bin:/bin`, HOME: path.join(dir, 'home'), SHELL: path.join(bin, 'shell') })
    fs.mkdirSync(path.join(dir, 'proj'), { recursive: true })
    fs.mkdirSync(data, { recursive: true })
    const prof = { id: 'oc', name: 'OpenCode', kind: 'opencode', command: 'opencode', args: [], cwd: path.join(dir, 'proj'), color: '#F2C14E', enabled: true, agentKeys: true }
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47915,
        httpsPort: 7999,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [{ id: adminId, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: { [adminId]: { profiles: [prof], defaultProfileId: 'oc', projectRoots: [] } }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(root, 'resources'), resourcesDir: path.join(root, 'resources'), version: 'test', receivedDir: path.join(dir, 'received') })
    await hub.start()
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok`)
    ws.on('message', (raw, bin) => !bin && msgs.push(JSON.parse(String(raw))))
    await until(() => msgs.some((m) => m.t === 'welcome'))
  }, 20000)

  afterAll(async () => {
    ws?.close()
    await hub?.stop()
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('waits for the version, then gives the model in the config, not as --model', async () => {
    // The hub's own check is still waiting on `opencode --version`.
    expect(asked()).toBe(1)
    send({ t: 'create', rid: 1, profileId: 'oc', cols: 160, rows: 30, model: 'opencode/deepseek-v4.1-flash-free' })
    const r = (await reply(1)) as { id?: string; message?: string }
    expect(r.message).toBeUndefined()
    const id = r.id!
    const args = await until(() => screen(id, 'ARGS:'))
    // OpenCode 2's terminal app prints its help for --model, and for --standalone given twice.
    expect(args).not.toMatch(/--model|(^|\s)-m(\s|$)/)
    expect(args.split(/\s+/).filter((a) => a === '--standalone')).toHaveLength(1)
    const config = JSON.parse(screen(id, 'CONFIG:').slice('CONFIG:'.length).trim())
    // Merged with Switchboard's own MCP servers, in OpenCode 2's shape.
    expect(config).toMatchObject({ model: 'opencode/deepseek-v4.1-flash-free', mcp: { servers: { switchboard: { type: 'local', disabled: false } } } })
    // The launch asked once more itself, rather than starting as OpenCode 1.
    expect(asked()).toBe(2)
    // Kept with the line as OpenCode 1 writes it, so an older OpenCode would get the flag.
    expect(hub.sessions.get(id)!.base.args).toEqual(['--model', 'opencode/deepseek-v4.1-flash-free'])
    send({ t: 'remove', id })
  }, 30000)

  it('says plainly that OpenCode 2 can’t start with a copy of a conversation', async () => {
    send({ t: 'create', rid: 2, profileId: 'oc', cols: 120, rows: 30 })
    const id = ((await reply(2)) as { id: string }).id
    await until(() => screen(id, 'ARGS:'))
    send({ t: 'duplicate', rid: 3, id, fork: true })
    expect(((await reply(3)) as { message?: string }).message).toMatch(/OpenCode 2 can’t start with a copy of a conversation/)
    // Without the chat it still works, and nothing waits for the version again.
    send({ t: 'duplicate', rid: 4, id })
    const dup = (await reply(4)) as { id?: string }
    expect(dup.id).toBeTruthy()
    expect(await until(() => screen(dup.id!, 'ARGS:'))).not.toContain('--fork')
    expect(asked()).toBe(2)
  }, 30000)
})
