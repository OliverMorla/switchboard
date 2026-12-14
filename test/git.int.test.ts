// End-to-end: branches, worktrees, the kill switch, the activity log and `sb ask`, on a real hub and repo.
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ClientMsg, HubMsg } from '../src/shared/protocol'

let ready = true
try {
  require('node-pty')
  execFileSync('git', ['--version'])
} catch {
  ready = false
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

describe.skipIf(!ready)('branches, worktrees and agents talking', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-git-'))
  const data = path.join(dir, 'data')
  const repo = path.join(dir, 'app')
  const git = (...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
  let hub: import('../src/main/hub/hub').Hub
  let ws: WebSocket
  const msgs: HubMsg[] = []
  let rid = 100
  const send = (m: ClientMsg): void => ws.send(JSON.stringify(m))
  const wait = <T extends HubMsg['t']>(t: T, pred: (m: Extract<HubMsg, { t: T }>) => boolean = () => true, ms?: number): Promise<Extract<HubMsg, { t: T }>> =>
    until(() => msgs.find((m): m is Extract<HubMsg, { t: T }> => m.t === t && pred(m as Extract<HubMsg, { t: T }>)), ms)
  /** Send a request; resolve with its answer, or reject with the hub's error text. */
  const ask = async <T extends HubMsg['t']>(m: ClientMsg & { rid: number }, t: T): Promise<Extract<HubMsg, { t: T }>> => {
    send(m)
    const r = await until(() => msgs.find((x) => 'rid' in x && x.rid === m.rid && (x.t === t || x.t === 'error')))
    if (r.t === 'error') throw new Error(r.message)
    return r as Extract<HubMsg, { t: T }>
  }
  const line = async (profileId: string): Promise<import('../src/main/hub/session').Session> => {
    const r = ++rid
    send({ t: 'create', rid: r, profileId, cols: 100, rows: 30 })
    const c = await wait('created', (m) => m.rid === r)
    const s = hub.sessions.get(c.id)!
    await until(() => s.recentLines(10).some((l) => /ready|\$|#/.test(l)), 8000)
    return s
  }

  beforeAll(async () => {
    process.env.SB_HANDOFF_DIR = path.join(dir, 'handoffs')
    fs.mkdirSync(repo, { recursive: true })
    git('init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n')
    git('add', '.')
    git('-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'first')
    git('branch', 'feature')

    const stat = path.join(dir, 'static')
    fs.mkdirSync(stat, { recursive: true })
    fs.writeFileSync(path.join(stat, 'index.html'), '<!doctype html>')
    fs.mkdirSync(data, { recursive: true })
    const id = 'bbbbbbbbbb'
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47901,
        httpsPort: 7998,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [{ id, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: {
          [id]: {
            profiles: [
              { id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], cwd: repo, color: '#8EB1FF', enabled: true, agentKeys: true },
              { id: 'sh', name: 'Shell', kind: 'shell', command: 'bash', args: ['--norc', '-i'], cwd: repo, color: '#999999', enabled: true }
            ],
            defaultProfileId: 'codex',
            projectRoots: []
          }
        }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'test' })
    await hub.start()
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok`)
    ws.on('message', (raw, bin) => !bin && msgs.push(JSON.parse(String(raw))))
    await new Promise((r) => ws.once('open', r))
    await wait('welcome', (m) => !!m.me)
  }, 20000)

  afterAll(async () => {
    ws?.close()
    await hub?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('lists worktrees and branches, and switches branch in place', async () => {
    const a = await line('codex')
    const { refs } = await ask({ t: 'gitRefs', rid: ++rid, id: a.id }, 'gitRefs')
    expect(refs.branch).toBe('main')
    expect(refs.worktrees).toEqual([expect.objectContaining({ branch: 'main', main: true, here: true, lines: [a.name] })])
    expect(refs.branches.map((b) => b.name).sort()).toEqual(['feature', 'main'])
    expect(refs.branches.find((b) => b.name === 'main')?.worktree).toBeTruthy()

    const done = await ask({ t: 'gitSwitch', rid: ++rid, id: a.id, branch: 'feature' }, 'gitDone')
    expect(done.message).toBe('Switched to feature')
    expect(git('branch', '--show-current')).toBe('feature')
    await until(() => a.git?.branch === 'feature', 8000)

    await expect(ask({ t: 'gitSwitch', rid: ++rid, id: a.id, branch: '--orphan' }, 'gitDone')).rejects.toThrow(/isn’t a valid branch name/)
    await expect(ask({ t: 'gitSwitch', rid: ++rid, id: a.id, branch: 'nope' }, 'gitDone')).rejects.toThrow(/nope/)
    const created = await ask({ t: 'gitSwitch', rid: ++rid, id: a.id, branch: 'fix/typo', create: true }, 'gitDone')
    expect(created.message).toBe('Created and switched to fix/typo')
  }, 30000)

  it('moves an agent chat to a new worktree with a hand-over, keeping git quiet about it', async () => {
    const a = [...hub.sessions.values()].find((s) => s.base.id === 'codex')!
    const r = await ask({ t: 'gitWorktree', rid: ++rid, id: a.id, branch: 'exp', mode: 'move' }, 'gitDone')
    const b = hub.sessions.get(r.id!)!
    const wt = path.join(repo, '.worktrees', 'exp')
    expect(fs.existsSync(path.join(wt, 'README.md'))).toBe(true)
    expect(b.cwd).toBe(wt)
    expect(a.handedTo?.id).toBe(b.id)
    expect(r.message).toBe(`@${b.name} took over in exp`)
    expect(b.name).not.toBe(a.name) // same repo, so call signs stay unique across worktrees
    // The new folder is ignored locally, so the main worktree stays clean.
    expect(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8')).toMatch(/^\/\.worktrees\/$/m)
    expect(git('status', '--porcelain')).toBe('')
    await until(() => b.recentLines(40).some((l) => l.includes('handed this work to you')), 10000)

    const { refs } = await ask({ t: 'gitRefs', rid: ++rid, id: b.id }, 'gitRefs')
    expect(refs.branch).toBe('exp')
    expect(refs.worktrees.find((w) => w.here)?.lines).toEqual([b.name])
    expect(refs.branches.find((x) => x.name === 'exp')?.worktree).toBe(wt)
    await expect(ask({ t: 'gitWorktree', rid: ++rid, id: b.id, path: wt, mode: 'move' }, 'gitDone')).rejects.toThrow(/already in that worktree/)
    await expect(ask({ t: 'gitWorktree', rid: ++rid, id: b.id, path: '/etc', mode: 'move' }, 'gitDone')).rejects.toThrow(/gone/)
  }, 40000)

  it('moves a shell by changing its folder, and warns when agents share one', async () => {
    const sh = await line('sh')
    const wt = path.join(repo, '.worktrees', 'exp')
    const r = await ask({ t: 'gitWorktree', rid: ++rid, id: sh.id, path: wt, mode: 'move' }, 'gitDone')
    expect(r.id).toBe(sh.id)
    expect(sh.cwd).toBe(wt)
    sh.write('pwd\r')
    await until(() => sh.recentLines(20).some((l) => l.trim() === fs.realpathSync(wt)), 8000)

    const c1 = await line('codex')
    const c2 = await line('codex')
    const { refs } = await ask({ t: 'gitRefs', rid: ++rid, id: c1.id }, 'gitRefs')
    expect(refs.sharing).toContain(c2.name)
  }, 40000)

  it('lets one agent ask another and get the answer back', async () => {
    const [x, y] = [...hub.sessions.values()].filter((s) => s.base.id === 'codex' && s.alive).slice(-2)
    const sb = (s: typeof x, args: string[]): Promise<string> =>
      new Promise((res) =>
        execFile(process.execPath, [path.join(root, 'resources/cli/sb.mjs'), ...args], { env: { ...process.env, SWITCHBOARD_SESSION: s!.id, SWITCHBOARD_KEY: s!.key, SWITCHBOARD_INBOX: path.join(data, 'inbox') } }, (_e, out, err) =>
          res(out + err)
        )
      )
    const asking = sb(x, ['ask', y!.name, 'Which', 'test', 'framework?', '--wait', '20'])
    const id = await until(() => y!.recentLines(40).join('\n').match(/\[#([0-9a-f]{6})\]/)?.[1], 10000)
    expect(y!.recentLines(40).join(' ')).toContain('another agent (not the user')
    expect(await sb(y, ['reply', id, 'Vitest.'])).toContain(`Answer sent to @${x!.name}`)
    expect(await asking).toContain(`@${y!.name} answered:\nVitest.`)
    expect(await sb(y, ['reply', id, 'again'])).toMatch(/no open question/)
  }, 40000)

  it('lets go of a question, and the lines in it, when one of them is removed', async () => {
    const inside = hub as unknown as { asks: Map<string, unknown>; onInbox(r: object): Promise<{ message: string }> }
    const open = inside.asks.size
    const asks = (from: Awaited<ReturnType<typeof line>>, to: string): Promise<{ message: string }> =>
      inside.onInbox({ session: from.id, key: from.key, cmd: 'ask', args: ['--wait=600', to, 'still', 'there?'] })
    const a = await line('codex')
    const b = await line('codex')
    const c = await line('codex')
    // The one asked goes: whoever waits hears so at once, not in ten minutes.
    const first = asks(a, b.name)
    await until(() => inside.asks.size === open + 1)
    send({ t: 'remove', id: b.id })
    expect((await first).message).toMatch(new RegExp(`^@${b.name} was removed before it answered`))
    // The one asking goes.
    const second = asks(a, c.name)
    await until(() => inside.asks.size === open + 1)
    send({ t: 'remove', id: a.id })
    await second
    expect(inside.asks.size).toBe(open)
    send({ t: 'remove', id: c.id })
  }, 40000)

  it('forgets sign-in tickets that can’t be used anymore, but not an open window’s', () => {
    const inside = hub as unknown as { tickets: Map<string, { personId: string; at: number }>; clients: Set<{ ticket?: string }>; dropTickets(): void }
    const mine = [...inside.clients].find((x) => x.ticket)!.ticket!
    const day = 24 * 3600_000
    const at = inside.tickets.get(mine)!.at
    inside.tickets.get(mine)!.at = Date.now() - day
    inside.tickets.set('old', { personId: 'p', at: Date.now() - day })
    inside.tickets.set('recent', { personId: 'p', at: Date.now() })
    inside.dropTickets()
    expect([inside.tickets.has(mine), inside.tickets.has('old'), inside.tickets.has('recent')]).toEqual([true, false, true])
    inside.tickets.delete('recent')
    inside.tickets.get(mine)!.at = at
  })

  it('stops every line at once and keeps a tamper-evident record of it all', async () => {
    send({ t: 'stopAll' })
    await wait('notice', (m) => /^Stopped \d+ lines?$/.test(m.message))
    await until(() => [...hub.sessions.values()].every((s) => !s.alive), 10000)
    await sleep(300) // "ended" entries follow the exit by a beat
    const { entries } = await ask({ t: 'activity', rid: ++rid }, 'activity')
    const kinds = entries.map((e) => e.kind)
    for (const k of ['line.end', 'stop.all', 'answer', 'ask', 'git.worktree', 'handoff', 'git.switch', 'line.start']) expect(kinds).toContain(k)
    expect(kinds.indexOf('line.end')).toBeLessThan(kinds.indexOf('stop.all') + 2)
    expect(entries.filter((e) => e.kind === 'git.switch').map((e) => e.text)).toEqual([
      'Created fix/typo and switched @codex’s folder to it',
      'Switched @codex’s folder to feature'
    ])
    const audit = (hub as unknown as { audit: import('../src/main/hub/audit').AuditLog }).audit
    expect(audit.verify()).toBe(-1)
  }, 30000)
})
