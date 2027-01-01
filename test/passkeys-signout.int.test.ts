// Signing a device out on a real hub: what removing a passkey or changing the PIN takes with it
// (notifications, the screen, tickets), and what Face ID and `sb` sessions are refused.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ClientMsg, HubMsg } from '../src/shared/protocol'
import { Authenticator } from './fixtures/authenticator'

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}

const root = path.join(__dirname, '..')
const RP = 'desk.example-tailnet.ts.net'
const ORIGIN = `https://${RP}:7996`
/** Tests that type several PINs: each PIN check is deliberately slow (a key-stretching hash), about 5 s in all. */
const PIN_WORK_MS = 20_000
async function until<T>(fn: () => T | undefined | false | null, ms = 15000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 40))
  }
}
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!pty)('signing devices out on a hub', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-signout-'))
  const data = path.join(dir, 'data')
  const ada = 'aaaaaaaaaa'
  const bob = 'dddddddddd'
  let pin = '1357'
  const home = process.env.HOME
  let hub: import('../src/main/hub/hub').Hub
  const open: WebSocket[] = []
  const posts: string[] = []
  const FAR = { 'tailscale-user-login': 'ada@example.com', 'x-forwarded-for': '100.99.0.9', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', origin: ORIGIN }
  // A real-looking subscription: a 65-byte P-256 point and a 16-byte secret.
  const p256dh = crypto.createECDH('prime256v1').generateKeys().toString('base64url')
  const auth = Buffer.alloc(16, 3).toString('base64url')

  class Dev {
    msgs: HubMsg[] = []
    ws: WebSocket
    rid = 0
    constructor(q = '', headers: Record<string, string> = {}) {
      this.ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=${hub.token}${q}`, { headers })
      open.push(this.ws)
      this.ws.on('message', (raw, bin) => !bin && this.msgs.push(JSON.parse(String(raw))))
    }
    send(m: ClientMsg): void {
      this.ws.send(JSON.stringify(m))
    }
    next<T extends HubMsg['t']>(t: T, pred: (m: Extract<HubMsg, { t: T }>) => boolean = () => true): Promise<Extract<HubMsg, { t: T }>> {
      const from = this.msgs.length
      return until(() => this.msgs.slice(from).find((m): m is Extract<HubMsg, { t: T }> => m.t === t && pred(m as Extract<HubMsg, { t: T }>)))
    }
    async ask<T extends HubMsg['t']>(t: T, m: ClientMsg, pred?: (m: Extract<HubMsg, { t: T }>) => boolean): Promise<Extract<HubMsg, { t: T }>> {
      const p = this.next(t, pred)
      this.send(m)
      return p
    }
    get me(): string | undefined {
      const last = this.msgs.filter((m) => m.t === 'welcome' || m.t === 'people').at(-1) as { me?: { id: string } | null } | undefined
      return last?.me?.id
    }
    get ticket(): string {
      return (this.msgs.findLast((m) => m.t === 'welcome' && m.me) as Extract<HubMsg, { t: 'welcome' }>).hub.ticket!
    }
    /** Turns notifications on, the way the page does. */
    async subscribe(endpoint: string): Promise<void> {
      await this.ask('pushDevices', { t: 'pushSubscribe', rid: ++this.rid, sub: { endpoint, keys: { p256dh, auth } }, device: 'iPhone' })
    }
  }
  const dev = async (q = '', headers: Record<string, string> = FAR): Promise<Dev> => {
    const d = new Dev(q, headers)
    await until(() => d.msgs.find((m) => m.t === 'welcome'))
    return d
  }
  const signedIn = async (headers: Record<string, string> = FAR, q = ''): Promise<Dev> => {
    const d = await dev(q, headers)
    await d.ask('welcome', { t: 'signIn', personId: ada, pin }, (m) => m.me?.id === ada)
    return d
  }
  const addKey = async (d: Dev): Promise<Authenticator> => {
    const start = await d.ask('passkeyCreate', { t: 'passkeyStart', rid: ++d.rid, pin })
    expect(start.error).toBeUndefined()
    const a = new Authenticator(start.options!.rpId, ORIGIN)
    const done = await d.ask('passkeyCreate', { t: 'passkeyAdd', rid: ++d.rid, credential: a.create(start.options!.challenge) })
    expect(done.error).toBeUndefined()
    return a
  }
  const faceId = async (a: Authenticator): Promise<Dev> => {
    const d = await dev()
    const ch = await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
    await d.ask('welcome', { t: 'signIn', personId: ada, passkey: a.get(ch.options!.challenge) }, (m) => m.me?.id === ada)
    return d
  }
  const remove = async (by: Dev, a: Authenticator): Promise<void> => {
    expect((await by.ask('notice', { t: 'passkeyRemove', id: a.credentialId, pin })).message).toMatch(/Removed the passkey/)
  }
  const endpoints = (): string[] =>
    (hub as unknown as { push: { list(id: string): { endpoint: string }[] } }).push
      .list(ada)
      .map((s) => s.endpoint)
      .sort()
  const forgive = (): void => (hub as unknown as { attempts: { ok(id: string): void } }).attempts.ok(ada)

  beforeAll(async () => {
    process.env.HOME = path.join(dir, 'home')
    fs.mkdirSync(process.env.HOME, { recursive: true })
    fs.mkdirSync(path.join(dir, 'static'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'static', 'index.html'), '<!doctype html><title>t</title>')
    fs.mkdirSync(data, { recursive: true })
    const { hashPin } = await import('../src/main/hub/people')
    const space = { profiles: [], defaultProfileId: '', projectRoots: [] }
    fs.writeFileSync(
      path.join(data, 'switchboard.json'),
      JSON.stringify({
        version: 2,
        token: 'tok',
        port: 47373,
        httpsPort: 7996,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [
          { id: ada, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1, pin: hashPin(pin) },
          { id: bob, name: 'Bob', color: '#8EB1FF', admin: false, createdAt: 2, pin: hashPin('8642') }
        ],
        spaces: { [ada]: space, [bob]: space }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({
      dataDir: data,
      staticDir: path.join(dir, 'static'),
      resourcesDir: path.join(root, 'resources'),
      version: 'test',
      pushPost: async (url) => {
        posts.push(url)
        return { status: 201 }
      },
      passkeyOrigin: ORIGIN,
      // Not this machine's own Tailscale: nobody here is one of the owner's devices.
      tailnetId: { whois: async () => undefined, owner: async () => undefined }
    })
    await hub.start()
  }, 30000)
  afterAll(async () => {
    for (const w of open) w.terminate()
    await hub?.stop()
    process.env.HOME = home
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('removing a passkey from the computer signs out the phone it was added from, its ticket and its notifications', async () => {
    // The lost phone: signed in with the PIN, added Face ID, notifications on, then opened with Face ID too.
    const lost = await signedIn()
    const ticket = lost.ticket
    const a = await addKey(lost)
    await lost.subscribe('https://push.example/lost-pin')
    const lostFace = await faceId(a)
    await lostFace.subscribe('https://push.example/lost-face')
    const pc = await signedIn({})
    await pc.subscribe('https://push.example/pc')
    expect(endpoints()).toEqual(['https://push.example/lost-face', 'https://push.example/lost-pin', 'https://push.example/pc'])

    const out = [lost.next('welcome', (m) => !m.me), lostFace.next('welcome', (m) => !m.me)]
    await remove(pc, a)
    await Promise.all(out)
    expect(pc.me).toBe(ada)
    // Neither of the lost phone's subscriptions is left to get (and answer) approvals.
    expect(endpoints()).toEqual(['https://push.example/pc'])
    posts.length = 0
    await pc.ask('notice', { t: 'pushTest' })
    expect(posts).toEqual(['https://push.example/pc'])
    // The PIN ticket the passkey was added from is gone: back to the PIN.
    const back = await dev()
    back.send({ t: 'signIn', personId: ada, ticket })
    expect((await back.next('signInFailed')).message).toBe('A PIN is needed.')
    forgive()
  })

  it('the phone that removes its own passkey with the PIN stays signed in', async () => {
    const phone = await signedIn()
    const a = await addKey(phone)
    await remove(phone, a)
    await pause(200)
    expect(phone.me).toBe(ada)
    const back = await dev()
    await back.ask('welcome', { t: 'signIn', personId: ada, ticket: phone.ticket }, (m) => m.me?.id === ada)
  })

  it('a PIN change turns notifications off for the other devices and keeps the one that changed it', async () => {
    const phone = await signedIn()
    await phone.subscribe('https://push.example/phone')
    const pc = await signedIn({})
    await pc.subscribe('https://push.example/pc2')
    const n = pc.msgs.length
    pc.send({ t: 'setPin', pin: '2580', current: pin })
    await until(() => pc.msgs.slice(n).find((m) => m.t === 'people' || m.t === 'welcome' || m.t === 'notice'))
    pin = '2580'
    await until(() => endpoints().length === 1)
    expect(endpoints()).toEqual(['https://push.example/pc2'])
    posts.length = 0
    await pc.ask('notice', { t: 'pushTest' })
    expect(posts).toEqual(['https://push.example/pc2'])
  })

  it('a device signed out while it drives the screen stops driving it', async () => {
    const desktop = await dev('&role=desktop', {})
    const phone = await signedIn()
    const a = await addKey(phone)
    const viewer = await faceId(a)
    const started = desktop.next('screenStart')
    viewer.send({ t: 'screen', action: 'start', device: { id: 'p1', name: 'iPhone' } })
    await started
    const moved = desktop.next('screenInput')
    viewer.send({ t: 'screenInput', e: { k: 'move', dx: 1, dy: 1 } })
    await moved

    const stopped = desktop.next('screenStop')
    const forgot = desktop.next('screenForget')
    const pc = await signedIn({})
    await remove(pc, a)
    await stopped
    // The desktop app stops always allowing the lost phone.
    expect((await forgot).id).toBe('p1')
    const before = desktop.msgs.filter((m) => m.t === 'screenInput').length
    viewer.send({ t: 'screenInput', e: { k: 'move', dx: 5, dy: 5 } })
    viewer.send({ t: 'screenClip', text: 'typed by a signed-out phone' })
    await pause(300)
    expect(desktop.msgs.filter((m) => m.t === 'screenInput').length).toBe(before)
    expect(desktop.msgs.some((m) => m.t === 'screenClipIn')).toBe(false)

    // Switching profile does the same.
    const again = await signedIn()
    const started2 = desktop.next('screenStart')
    again.send({ t: 'screen', action: 'start', device: { id: 'p2', name: 'iPhone' } })
    await started2
    const stopped2 = desktop.next('screenStop')
    again.send({ t: 'signIn', personId: bob, pin: '8642' })
    await stopped2
    const n = desktop.msgs.filter((m) => m.t === 'screenInput').length
    again.send({ t: 'screenInput', e: { k: 'move', dx: 2, dy: 2 } })
    await pause(300)
    expect(desktop.msgs.filter((m) => m.t === 'screenInput').length).toBe(n)
    desktop.ws.close()
  }, PIN_WORK_MS)

  it('a Face ID session can’t turn auto-continue on or add a model server', async () => {
    const phone = await signedIn()
    const a = await addKey(phone)
    const d = await faceId(a)
    expect((await d.ask('error', { t: 'setAutoContinue', on: true })).message).toMatch(/Sign in with your PIN/)
    expect((await d.ask('error', { t: 'remoteAdd', rid: 1, url: 'http://127.0.0.1:9/v1', model: 'm', name: 'x' })).message).toMatch(/Sign in with your PIN/)
    expect(hub.config.data.autoContinue).toBe(false)
  })

  it('`sb` is refused everything a Face ID session is, and notifications', async () => {
    const cli = await signedIn({}, '&role=cli')
    const sub = { endpoint: 'https://push.example/agent', keys: { p256dh, auth } }
    for (const m of [{ t: 'removePerson', personId: bob }, { t: 'telegramUnlink' }, { t: 'setAutoContinue', on: true }, { t: 'pushSubscribe', rid: 1, sub, device: 'x' }, { t: 'pushRemove', rid: 2, id: 'x' }, { t: 'pushTest' }] as ClientMsg[]) {
      expect((await cli.ask('error', m)).message).toMatch(/Only the user/)
    }
    expect(endpoints()).not.toContain('https://push.example/agent')
    expect(hub.config.data.people.some((p) => p.id === bob)).toBe(true)
    expect(hub.config.data.autoContinue).toBe(false)
  })

  it('removing a profile leaves no copy of it in the last good copy', async () => {
    const pc = await signedIn({})
    const n = pc.msgs.length
    pc.send({ t: 'removePerson', personId: bob })
    await until(() => !hub.config.data.people.some((p) => p.id === bob))
    await until(() => pc.msgs.slice(n).find((m) => m.t === 'people'))
    const baks = fs.readdirSync(data).filter((f) => f.startsWith('switchboard.json') && f !== 'switchboard.json')
    expect(baks.length).toBeGreaterThan(0)
    for (const f of baks) expect(fs.readFileSync(path.join(data, f), 'utf8')).not.toContain(bob)
  })

  it('a reset of pairing has the desktop app forget every “Always allow” device, now or when it next connects', async () => {
    const noDesktop = (): boolean => !(hub as unknown as { desktopClient(): unknown }).desktopClient()
    await until(noDesktop)
    const desktop = await dev('&role=desktop', {})
    const pc = await signedIn({})
    const all = desktop.next('screenForgetAll')
    pc.send({ t: 'resetPairing' })
    await all
    expect(hub.config.data.screenForgetAll).toBeUndefined()

    // With the desktop app closed, it waits (saved, so a restart of the hub keeps it) and comes when it connects.
    desktop.ws.close()
    await until(noDesktop)
    const pc2 = await signedIn({})
    const n = pc2.msgs.length
    pc2.send({ t: 'resetPairing' })
    await until(() => JSON.parse(fs.readFileSync(path.join(data, 'switchboard.json'), 'utf8')).screenForgetAll === true)
    await until(() => pc2.msgs.slice(n).find((m) => m.t === 'hub' || m.t === 'welcome' || m.t === 'people'))
    const back = new Dev('&role=desktop', {})
    await until(() => back.msgs.find((m) => m.t === 'screenForgetAll'))
    expect(hub.config.data.screenForgetAll).toBeUndefined()
    // Two resets, each a few seconds of the hub refreshing its remote links.
  }, 30000)

  it('lets Face ID allow one site in Chrome, but every site for a line only with the PIN', async () => {
    const h = hub as unknown as { askApproval(s: object, rule: string, what: string, wait: undefined, o: object): Promise<{ allow: boolean; wide?: boolean }>; browser: { setAlwaysAsk(l: string[] | null): { notify?: string } } }
    const line = { id: 'eeeeeeeeee', name: 'codex', personId: ada, setAgentStep: () => {} }
    const byPin = await signedIn()
    const a = await addKey(byPin)
    const face = await faceId(a)
    const first = h.askApproval(line, 'browser', 'https://shop.example', undefined, { wide: true })
    const seen = await until(() => face.msgs.findLast((m) => m.t === 'approvals' && m.list.length === 1) as Extract<HubMsg, { t: 'approvals' }> | undefined)
    expect(seen.list[0]!.wide).toBeUndefined()
    const offered = await until(() => byPin.msgs.findLast((m) => m.t === 'approvals' && m.list.length === 1) as Extract<HubMsg, { t: 'approvals' }> | undefined)
    expect(offered.list[0]!.wide).toBe(true)
    const id = seen.list[0]!.id
    expect((await face.ask('notice', { t: 'approve', id, allow: true, scope: 'line' })).message).toMatch(/Sign in with your PIN/)
    face.send({ t: 'approve', id, allow: true })
    expect(await first).toMatchObject({ allow: true, wide: false })
    // With the PIN, and only where it was offered.
    const second = h.askApproval(line, 'browser', 'https://news.example', undefined, { wide: true })
    const id2 = (await until(() => byPin.msgs.findLast((m) => m.t === 'approvals' && m.list[0]?.command === 'https://news.example') as Extract<HubMsg, { t: 'approvals' }> | undefined)).list[0]!.id
    byPin.send({ t: 'approve', id: id2, allow: true, scope: 'line' })
    expect(await second).toMatchObject({ allow: true, wide: true })
    // The standing setting and its list: not for Face ID, nor for any device but the computer itself.
    expect((await face.ask('error', { t: 'browserSites', id: 'b1', sites: 'all' })).message).toMatch(/Sign in with your PIN/)
    expect((await byPin.ask('error', { t: 'browserAlwaysAsk', rid: 900, list: [] })).message).toMatch(/hub’s computer/)
    await remove(byPin, a)
  })

})
