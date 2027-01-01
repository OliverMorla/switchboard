import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { HubMsg } from '../src/shared/protocol'
import { trustedOwnDevice, type TailnetCaller } from '../src/main/hub/tailnet-id'

// Your own devices, like Parsec with one account: a phone or another computer signed in to
// Tailscale with the owner's account pairs without a PIN and sees the screen without a prompt.
// Anyone else (another account, a tagged machine, a web page) still has to pair and be allowed.

// The hub needs node-pty, which CI's `npm ci --ignore-scripts` leaves out: skip the hub part there.
let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}

const root = path.join(__dirname, '..')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | undefined | false | null, ms = 8000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(40)
  }
}

const ME = 'ada@example.com'
/** Tailscale, as these tests see it: .2 is Ada's phone, .3 someone else's laptop, .4 a tagged server, .5 Ada's tablet that Tailscale is slow to answer for. */
const whois = async (ip: string): Promise<{ login?: string; node?: string; tags?: string[] } | undefined> => {
  if (ip === '100.100.1.5') return sleep(4000).then(() => ({ login: ME, node: 'tablet' }))
  return ip === '100.100.1.2' ? { login: ME, node: 'phone' } : ip === '100.100.1.3' ? { login: 'mallory@example.com', node: 'evil' } : ip === '100.100.1.4' ? { tags: ['tag:server'], node: 'srv' } : undefined
}

/** Headers `tailscale serve` adds for a caller at `ip` (the hub listens on loopback behind it). */
const served = (ip: string, login?: string): Record<string, string> => ({ 'X-Forwarded-For': ip, ...(login ? { 'Tailscale-User-Login': login } : {}) })
const PHONE = served('100.100.1.2', ME)
const OTHER = served('100.100.1.3', 'mallory@example.com')
const TAGGED = served('100.100.1.4')

describe('trustedOwnDevice', () => {
  const own: TailnetCaller = { kind: 'tailnet', login: ME, node: 'phone', ip: '100.100.1.2' }
  it('trusts only the owner’s own account, vouched for, while allowed', () => {
    expect(trustedOwnDevice(own, ME, true)).toBe(true)
    expect(trustedOwnDevice({ ...own, login: 'ADA@example.com' }, ME, true)).toBe(true)
    expect(trustedOwnDevice(own, ME, false)).toBe(false)
    expect(trustedOwnDevice(own, undefined, true)).toBe(false)
    expect(trustedOwnDevice({ kind: 'local' }, ME, true)).toBe(false)
    expect(trustedOwnDevice({ ...own, login: 'mallory@example.com' }, ME, true)).toBe(false)
    expect(trustedOwnDevice({ kind: 'tailnet', tags: ['tag:ci'], doubt: 'tagged' }, ME, true)).toBe(false)
    expect(trustedOwnDevice({ ...own, doubt: 'The account Tailscale names doesn’t match the request.' }, ME, true)).toBe(false)
  })
})

describe.skipIf(!pty)('your own devices get in without a PIN or a prompt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-own-'))
  const data = path.join(dir, 'data')
  const stat = path.join(dir, 'static')
  let hub: import('../src/main/hub/hub').Hub
  /** The managing profile at this computer (Settings). */
  let admin: WebSocket
  /** The desktop app here: it gets `screenStart`. */
  let desk: WebSocket
  const deskMsgs: HubMsg[] = []
  const adminMsgs: HubMsg[] = []
  const sockets: WebSocket[] = []
  const base = (): string => `http://127.0.0.1:${hub.port}`

  const connect = (headers: Record<string, string> = {}, role = '', into?: HubMsg[]): Promise<WebSocket> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=tok${role ? `&role=${role}` : ''}`, { headers })
      sockets.push(ws)
      if (into) ws.on('message', (raw) => into.push(JSON.parse(String(raw))))
      ws.once('open', () => resolve(ws))
      ws.once('error', reject)
    })
  const pairGet = (headers: Record<string, string>): Promise<Record<string, unknown>> => fetch(`${base()}/pair`, { headers }).then((r) => r.json())
  const pairPost = (headers: Record<string, string>, body: unknown = { device: 'iPhone' }): Promise<Response> =>
    fetch(`${base()}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const setTrust = async (on: boolean): Promise<void> => {
    admin.send(JSON.stringify({ t: 'setOptions', options: { trustOwnDevices: on } }))
    await until(() => adminMsgs.some((m) => m.t === 'hub' && m.hub.options.trustOwnDevices === on))
  }
  /** Ask for the screen from a device, and return the `screenStart` the desktop app got for it. */
  const askScreen = async (ws: WebSocket, id: string): Promise<Extract<HubMsg, { t: 'screenStart' }>> => {
    ws.send(JSON.stringify({ t: 'screen', action: 'start', device: { id, name: `Device ${id}` } }))
    return until(() => deskMsgs.find((m): m is Extract<HubMsg, { t: 'screenStart' }> => m.t === 'screenStart' && m.device.id === id))
  }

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
        port: 47931,
        httpsPort: 7997,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [{ id: 'aaaaaaaaaa', name: 'Ada', color: '#E8875D', admin: true, createdAt: 1 }],
        spaces: { aaaaaaaaaa: { profiles: [], defaultProfileId: '', projectRoots: [] } }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: stat, resourcesDir: path.join(root, 'resources'), version: 'test', tailnetId: { whois, owner: async () => ME } })
    await hub.start()
    admin = await connect({}, '', adminMsgs)
    desk = await connect({}, 'desktop', deskMsgs)
    await until(() => adminMsgs.some((m) => m.t === 'welcome' && m.me))
  })

  afterAll(async () => {
    for (const s of sockets) s.close()
    await hub?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('is on by default, and says so to an own device before it pairs', async () => {
    expect(adminMsgs.find((m) => m.t === 'welcome' && m.hub.options.trustOwnDevices === true)).toBeTruthy()
    expect(await pairGet(PHONE)).toMatchObject({ own: true })
    expect((await pairGet(OTHER)).own).toBeUndefined()
    expect((await pairGet(TAGGED)).own).toBeUndefined()
  })

  it('pairs an own device with no PIN, and nobody else', async () => {
    const ok = await pairPost(PHONE)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ token: 'tok' })

    for (const who of [OTHER, TAGGED]) {
      const r = await pairPost(who)
      expect(r.status).toBe(403)
      expect((await r.json()).token).toBeUndefined()
    }
    // A web page somewhere else can't ask on the phone's behalf.
    const site = await pairPost({ ...PHONE, Origin: 'https://evil.example' })
    expect(site.status).toBe(403)
    expect((await site.json()).token).toBeUndefined()
    // This computer itself isn't a device on the tailnet.
    expect((await pairPost({})).status).toBe(403)
  })

  it('shows the screen to an own device without a prompt, and asks for anyone else', async () => {
    const phone = await connect(PHONE)
    expect((await askScreen(phone, 'phone-1')).trusted).toBe(true)
    const other = await connect(OTHER)
    expect((await askScreen(other, 'other-1')).trusted).toBeUndefined()
    const tagged = await connect(TAGGED)
    expect((await askScreen(tagged, 'tagged-1')).trusted).toBeUndefined()
  })

  it('doesn’t hold the screen up for a slow Tailscale: it asks as usual instead', async () => {
    const tablet = await connect(served('100.100.1.5', ME))
    const asked = Date.now()
    expect((await askScreen(tablet, 'tablet-1')).trusted).toBeUndefined()
    expect(Date.now() - asked).toBeLessThan(3500)
  })

  it('tells an own device it is trusted, so it doesn’t say to allow it on the computer', async () => {
    const msgs: HubMsg[] = []
    const phone = await connect(PHONE, '', msgs)
    await askScreen(phone, 'phone-3')
    await until(() => msgs.some((m) => m.t === 'hub' && m.hub.ownDevice === true))
    const other: HubMsg[] = []
    const ws = await connect(OTHER, '', other)
    await askScreen(ws, 'other-3')
    await sleep(200)
    expect(other.some((m) => (m.t === 'hub' || m.t === 'welcome') && m.hub.ownDevice)).toBe(false)
  })

  it('turned off at this computer: own devices need the PIN, and the screen asks first', async () => {
    await setTrust(false)
    expect((await pairGet(PHONE)).own).toBeUndefined()
    const r = await pairPost(PHONE)
    expect(r.status).toBe(403)
    expect((await r.json()).token).toBeUndefined()
    const phone = await connect(PHONE)
    expect((await askScreen(phone, 'phone-2')).trusted).toBeUndefined()
    await setTrust(true)
  })

  it('can be changed only at this computer, not from a device', async () => {
    const msgs: HubMsg[] = []
    const phone = await connect(PHONE, '', msgs)
    await until(() => msgs.some((m) => m.t === 'welcome' && m.me))
    phone.send(JSON.stringify({ t: 'setOptions', options: { trustOwnDevices: false } }))
    await until(() => msgs.some((m) => m.t === 'error'))
    expect(await pairGet(PHONE)).toMatchObject({ own: true })
  })
})
