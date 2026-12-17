// A real hub with stand-ins for the network cards, the magic packet and the restart: wake, restart
// and scheduled lines end to end, without touching this computer's network or power.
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
  constructor(port: number, token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?t=${token}`)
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
  /** The `done` or `error` answering this rid. */
  answer(rid: number): Promise<HubMsg> {
    return until(() => this.msgs.find((m) => (m.t === 'done' || m.t === 'error') && 'rid' in m && m.rid === rid))
  }
}

const pad = (n: number): string => String(n).padStart(2, '0')
// A well-formed ed25519 host key (length-prefixed type name, then 32 key bytes).
const keyBlob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 7)])
const HOST_KEY = `ssh-ed25519 ${keyBlob.toString('base64')}`
const RIGHT = 'correct horse 7!'
const WRONG = 'not-it-9f3k2'

describe.skipIf(!pty)('wake, restart and schedules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-power-'))
  const data = path.join(dir, 'data')
  const projects = path.join(dir, 'projects')
  const stat = path.join(dir, 'static')
  type HubT = import('../src/main/hub/hub').Hub
  let hub: HubT
  let c: Client
  const adminId = 'bbbbbbbbbb'
  const packets: { mac: string; broadcast: string }[] = []
  let restarts = 0
  const unlocks: { host: string; user: string }[] = []
  const authRestarts: string[] = []
  // Due yesterday at this time, every day: missed while "the computer was off".
  const missedAt = new Date(Date.now() - 2 * 3600_000)
  const missedTime = `${pad(missedAt.getHours())}:${pad(missedAt.getMinutes())}`

  beforeAll(async () => {
    fs.mkdirSync(stat, { recursive: true })
    fs.writeFileSync(path.join(stat, 'index.html'), '<!doctype html><title>t</title>')
    fs.mkdirSync(path.join(projects, 'site', '.git'), { recursive: true })
    fs.writeFileSync(path.join(projects, 'site', 'package.json'), '{"name":"site"}')
    fs.mkdirSync(data, { recursive: true })
    const projectId = `local:${path.join(projects, 'site')}`
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47910,
        httpsPort: 7998,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [{ id: adminId, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        machines: {
          nas: { name: 'nas', nics: [{ mac: 'aa:bb:cc:dd:ee:f0', ip: '192.168.1.50', netmask: '255.255.255.0' }], seenAt: 1 },
          studio: { name: 'studio', nics: [{ mac: 'aa:bb:cc:dd:ee:60', ip: '192.168.1.60', netmask: '255.255.255.0' }], seenAt: 1, unlock: { user: 'ada', hostKey: HOST_KEY } },
          // Learnt by 0.5.12, which named machines by the name they give themselves.
          'ada’s mac studio': { name: 'Ada’s Mac Studio', dnsName: 'adas-mac-studio.example.ts.net', nics: [{ mac: 'aa:bb:cc:dd:ee:70', ip: '192.168.1.70', netmask: '255.255.255.0' }], seenAt: 1, unlock: { user: 'ada', hostKey: HOST_KEY } }
        },
        spaces: {
          [adminId]: {
            profiles: [{ id: 'codex', name: 'Codex', kind: 'codex', command: process.execPath, args: [fake], color: '#8EB1FF', enabled: true, agentKeys: true }],
            defaultProfileId: 'codex',
            projectRoots: [{ where: 'local', path: projects }],
            schedules: [
              {
                id: 'missed0001',
                prompt: 'nightly check',
                profileId: 'codex',
                projectId,
                repeat: 'daily',
                time: missedTime,
                paused: false,
                createdAt: Date.now() - 3 * 86_400_000,
                since: Date.now() - 3 * 86_400_000,
                lastRunAt: Date.now() - 2 * 86_400_000
              }
            ]
          }
        }
      })
    )
    // The project list comes from a scan; seed its cache so the schedule finds its project at start.
    fs.writeFileSync(path.join(data, `projects-cache-${adminId}.json`), JSON.stringify({ list: [{ id: projectId, name: 'site', path: path.join(projects, 'site'), display: path.join(projects, 'site'), where: 'local', changedAt: 1 }] }))
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({
      dataDir: data,
      staticDir: stat,
      resourcesDir: path.join(root, 'resources'),
      version: 'test',
      power: {
        nics: () => [{ mac: '11:22:33:44:55:66', ip: '192.168.1.10', netmask: '255.255.255.0' }],
        magic: async (mac, broadcast) => void packets.push({ mac, broadcast }),
        restart: async () => void restarts++,
        // This hub plays a Mac with FileVault too, for the restart that comes back signed in.
        unlockInfo: async () => ({ user: 'ada', hostKey: HOST_KEY }),
        authRestart: async (pw) => void authRestarts.push(pw),
        unlock: async (host, info, pw) => {
          unlocks.push({ host, user: info.user })
          return pw === RIGHT ? { ok: true } : { ok: false, reason: 'wrong-password', message: 'Wrong password. The Mac is still locked.' }
        }
      }
    })
    await hub.start()
    c = new Client(hub.port, 'tok')
    await c.open()
    await c.wait('welcome', (m) => m.me?.id === adminId)
  }, 20000)

  afterAll(async () => {
    c?.ws.close()
    await hub?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('runs a schedule missed while the computer was off, once, and says so in the line', async () => {
    const line = await until(() => [...hub.sessions.values()].find((s) => s.project?.name === 'site'), 8000)
    await until(() => line.recentLines(40).some((l) => l.includes('running late')), 8000)
    await until(() => line.recentLines(40).some((l) => l.includes('nightly check')), 15000)
    const hubMsg = await c.wait('hub', (m) => !!m.hub.schedules?.[0]?.lastRunAt)
    const s = hubMsg.hub.schedules![0]!
    expect(s.lastLineId).toBe(line.id)
    expect(s.nextAt).toBeGreaterThan(Date.now()) // tomorrow, not again now
    expect([...hub.sessions.values()].filter((x) => x.project?.name === 'site').length).toBe(1)
    c.send({ t: 'activity', rid: 301 })
    const log = await c.wait('activity', (m) => m.rid === 301)
    expect(log.entries.some((e) => e.kind === 'schedule' && /missed at/.test(e.text))).toBe(true)
  }, 30000)

  it('adds, pauses, runs and deletes schedules', async () => {
    c.send({ t: 'saveSchedule', rid: 302, schedule: { prompt: 'weekly tidy', profileId: 'codex', repeat: 'weekdays', time: '06:15', paused: false } })
    expect(await c.answer(302)).toMatchObject({ t: 'done', message: 'Scheduled weekdays at 06:15' })
    const added = (await c.wait('hub', (m) => !!m.hub.schedules?.some((s) => s.prompt === 'weekly tidy'))).hub.schedules!.find((s) => s.prompt === 'weekly tidy')!
    expect(new Date(added.nextAt!).getHours()).toBe(6)
    expect([1, 2, 3, 4, 5]).toContain(new Date(added.nextAt!).getDay())

    c.send({ t: 'saveSchedule', rid: 303, schedule: { prompt: 'x', profileId: 'codex', repeat: 'daily', time: '25:00', paused: false } })
    expect(await c.answer(303)).toMatchObject({ t: 'error', message: expect.stringMatching(/time/) })

    c.send({ t: 'pauseSchedule', rid: 304, id: added.id, paused: true })
    await c.answer(304)
    await c.wait('hub', (m) => !!m.hub.schedules?.some((s) => s.id === added.id && s.paused && !s.nextAt))

    const before = hub.sessions.size
    c.send({ t: 'runSchedule', rid: 305, id: 'missed0001' })
    const ran = await c.answer(305)
    expect(ran).toMatchObject({ t: 'done', id: expect.stringMatching(/^[0-9a-f]{10}$/) })
    expect(hub.sessions.size).toBe(before + 1)

    c.send({ t: 'deleteSchedule', rid: 306, id: added.id })
    await c.answer(306)
    await c.wait('hub', (m) => !m.hub.schedules?.some((s) => s.id === added.id) && !!m.hub.schedules?.length)
  }, 30000)

  it('wakes a sleeping machine on this network, and says plainly when it can’t', async () => {
    c.send({ t: 'wake', rid: 310, name: 'nas' })
    expect(await c.answer(310)).toMatchObject({ t: 'done', message: expect.stringMatching(/Sent a wake-up to nas from this computer/) })
    expect(packets).toContainEqual({ mac: 'aa:bb:cc:dd:ee:f0', broadcast: '192.168.1.255' })
    c.send({ t: 'wake', rid: 311, name: 'never-seen' })
    expect(await c.answer(311)).toMatchObject({ t: 'error', message: expect.stringMatching(/learns while the machine is on/) })

    // Another machine's Switchboard asking this one to send the packet for it (same LAN only).
    const url = `http://127.0.0.1:${hub.port}/wake`
    const nics = (await (await fetch(url)).json()) as { nics: unknown[] }
    expect(nics.nics).toEqual([{ mac: '11:22:33:44:55:66', ip: '192.168.1.10', netmask: '255.255.255.0' }])
    const away = await fetch(url, { method: 'POST', body: JSON.stringify({ name: 'cabin', nics: [{ mac: 'aa:bb:cc:dd:ee:01', ip: '10.9.0.4', netmask: '255.255.255.0' }] }) })
    expect(away.status).toBe(409)
    const near = await fetch(url, { method: 'POST', body: JSON.stringify({ name: 'pi', nics: [{ mac: 'aa:bb:cc:dd:ee:02', ip: '192.168.1.77', netmask: '255.255.255.0' }] }) })
    expect(near.status).toBe(200)
    expect(packets).toContainEqual({ mac: 'aa:bb:cc:dd:ee:02', broadcast: '192.168.1.255' })
  }, 20000)

  it('restarts only when asked by the owner, confirmed, and writes it to Activity', async () => {
    const url = `http://127.0.0.1:${hub.port}/restart`
    expect((await fetch(url, { method: 'POST', body: '{"confirm":true}' })).status).toBe(401)
    expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer tok' }, body: '{}' })).status).toBe(400)
    expect(restarts).toBe(0)
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer tok' }, body: '{"confirm":true,"from":"laptop"}' })
    expect(r.status).toBe(200)
    expect(((await r.json()) as { live: number }).live).toBe(hub.liveCount)
    expect(restarts).toBe(1)

    c.send({ t: 'restartComputer', rid: 320 })
    expect(await c.answer(320)).toMatchObject({ t: 'done', message: expect.stringMatching(/Restarting this computer/) })
    expect(restarts).toBe(2)
    c.send({ t: 'activity', rid: 321 })
    const log = await c.wait('activity', (m) => m.rid === 321)
    expect(log.entries.filter((e) => e.kind === 'restart' && /lines? running/.test(e.text)).length).toBe(2)
    // Restarting isn't a deliberate stop: the lines it interrupts are saved as running.
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'lines.json'), 'utf8')) as { running?: boolean }[]
    expect(saved.some((x) => x.running)).toBe(true)
  }, 20000)

  it('unlocks a Mac after a restart over this network, and keeps the password nowhere', async () => {
    // What this "Mac" tells the others about itself, so they can unlock it later.
    const wake = (await (await fetch(`http://127.0.0.1:${hub.port}/wake`)).json()) as { unlock?: unknown }
    expect(wake.unlock).toEqual({ user: 'ada', hostKey: HOST_KEY })

    c.send({ t: 'unlockMachine', rid: 330, name: 'studio', password: WRONG })
    expect(await c.answer(330)).toMatchObject({ t: 'error', message: 'Wrong password. The Mac is still locked.' })
    c.send({ t: 'unlockMachine', rid: 331, name: 'studio', password: RIGHT })
    expect(await c.answer(331)).toMatchObject({ t: 'done', message: expect.stringMatching(/studio is unlocked/) })
    expect(unlocks).toEqual([
      { host: '192.168.1.60', user: 'ada' },
      { host: '192.168.1.60', user: 'ada' }
    ])
    c.send({ t: 'unlockMachine', rid: 332, name: 'nas', password: RIGHT })
    expect(await c.answer(332)).toMatchObject({ t: 'error', message: expect.stringMatching(/doesn’t know how to unlock/) })

    // Another of your computers asking this one to do it (same home network only).
    const url = `http://127.0.0.1:${hub.port}/unlock`
    const body = (name: string, ip: string, password: string): string =>
      JSON.stringify({ name, nics: [{ mac: 'aa:bb:cc:dd:ee:61', ip, netmask: '255.255.255.0' }], unlock: { user: 'ada', hostKey: HOST_KEY }, password })
    expect((await fetch(url, { method: 'POST', body: body('mini', '192.168.1.61', RIGHT) })).status).toBe(200)
    expect((await fetch(url, { method: 'POST', body: body('far', '10.9.0.4', RIGHT) })).status).toBe(409)
    expect((await fetch(url, { method: 'POST', body: JSON.stringify({ name: 'mini', password: RIGHT }) })).status).toBe(400)

    // Guessing is cut off: five wrong ones lock that Mac out, even for the right one.
    for (let i = 0; i < 5; i++) await fetch(url, { method: 'POST', body: body('guessed', '192.168.1.62', WRONG) })
    const locked = await fetch(url, { method: 'POST', body: body('guessed', '192.168.1.62', RIGHT) })
    expect(locked.status).toBe(409)
    expect(((await locked.json()) as { error: string }).error).toMatch(/Too many wrong passwords/)

    c.send({ t: 'activity', rid: 333 })
    const log = await c.wait('activity', (m) => m.rid === 333)
    expect(log.entries.some((e) => e.kind === 'unlock' && /Unlocked studio after a restart/.test(e.text))).toBe(true)
    await sleep(600)
    // Nothing the hub wrote anywhere (settings, Activity, logs, saved lines) holds either password.
    const files: string[] = []
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))
    }
    walk(dir)
    expect(files.length).toBeGreaterThan(3)
    for (const f of files) {
      const text = fs.readFileSync(f).toString('latin1')
      expect(text.includes(RIGHT) || text.includes(WRONG), f).toBe(false)
    }
  }, 30000)

  it('still wakes and unlocks a machine stored under the name it had before (now its MagicDNS name)', async () => {
    c.send({ t: 'wake', rid: 350, name: 'adas-mac-studio' })
    expect(await c.answer(350)).toMatchObject({ t: 'done', message: expect.stringMatching(/Sent a wake-up to/) })
    expect(packets).toContainEqual({ mac: 'aa:bb:cc:dd:ee:70', broadcast: '192.168.1.255' })
    c.send({ t: 'wake', rid: 351, name: 'Ada’s Mac Studio' })
    expect(await c.answer(351)).toMatchObject({ t: 'done' })
    const before = unlocks.length
    c.send({ t: 'unlockMachine', rid: 352, name: 'adas-mac-studio', password: RIGHT })
    expect(await c.answer(352)).toMatchObject({ t: 'done', message: expect.stringMatching(/is unlocked/) })
    expect(unlocks.slice(before)).toEqual([{ host: '192.168.1.70', user: 'ada' }])

    // Seen on the tailnet under its new name: what was learnt moves to it, and it still wakes.
    const status = path.join(dir, 'status.json')
    fs.writeFileSync(
      status,
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'desk.example.ts.net.', TailscaleIPs: ['100.64.0.1'] },
        Peer: {
          a: { HostName: 'Ada’s Mac Studio', DNSName: 'adas-mac-studio.example.ts.net.', OS: 'macOS', Online: false, TailscaleIPs: ['100.64.0.2'] },
          b: { HostName: 'localhost', DNSName: 'my-iphone.example.ts.net.', OS: 'iOS', Online: false, TailscaleIPs: ['100.64.0.3'] }
        }
      })
    )
    const bin = path.join(dir, 'tailscale')
    fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = status ] && cat '${status}'\n`, { mode: 0o755 })
    process.env.SB_TAILSCALE = bin
    try {
      c.send({ t: 'machines', rid: 353, fresh: true })
      const got = await c.wait('machines', (m) => m.rid === 353)
      expect(got.machines.map((m) => m.name).sort()).toEqual(['adas-mac-studio', 'my-iphone'])
      const mac = got.machines.find((m) => m.name === 'adas-mac-studio')!
      expect(mac).toMatchObject({ hostName: 'Ada’s Mac Studio', fileVault: true, wake: { via: 'this computer' } })
      expect(got.machines.find((m) => m.name === 'my-iphone')!.hostName).toBeUndefined()
      const saved = JSON.parse(fs.readFileSync(path.join(data, 'switchboard.json'), 'utf8')) as { machines: Record<string, { name: string }> }
      expect(saved.machines['adas-mac-studio']).toMatchObject({ name: 'adas-mac-studio', nics: [{ ip: '192.168.1.70' }] })
      expect(saved.machines['ada’s mac studio']).toBeUndefined()
      expect(saved.machines.studio).toBeDefined()
    } finally {
      delete process.env.SB_TAILSCALE
    }
  }, 20000)

  it('restarts a FileVault Mac so it comes back signed in, only when given the password', async () => {
    const before = restarts
    c.send({ t: 'restartComputer', rid: 340, authPassword: RIGHT })
    expect(await c.answer(340)).toMatchObject({ t: 'done', message: expect.stringMatching(/Restarting this computer/) })
    expect(authRestarts).toEqual([RIGHT])
    expect(restarts).toBe(before)
    c.send({ t: 'activity', rid: 341 })
    const log = await c.wait('activity', (m) => m.rid === 341)
    expect(log.entries.some((e) => e.kind === 'restart' && /coming back signed in/.test(e.text))).toBe(true)
    expect(JSON.stringify(log.entries)).not.toContain(RIGHT)
    // Asked by another machine with this hub's pairing token, the same way.
    const r = await fetch(`http://127.0.0.1:${hub.port}/restart`, { method: 'POST', headers: { Authorization: 'Bearer tok' }, body: JSON.stringify({ confirm: true, from: 'laptop', authPassword: RIGHT }) })
    expect(r.status).toBe(200)
    expect(authRestarts).toEqual([RIGHT, RIGHT])
  }, 20000)
})
