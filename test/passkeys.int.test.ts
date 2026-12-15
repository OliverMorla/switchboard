// Passkeys on a real hub: adding one with the PIN, signing in with it, and what can't.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ClientMsg, HubMsg, PasskeyOptions } from '../src/shared/protocol'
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
async function until<T>(fn: () => T | undefined | false | null, ms = 15000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 40))
  }
}

describe.skipIf(!pty)('passkeys on a hub', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-passkey-'))
  const data = path.join(dir, 'data')
  const ada = 'aaaaaaaaaa'
  const sam = 'bbbbbbbbbb'
  const kim = 'cccccccccc'
  const home = process.env.HOME
  let hub: import('../src/main/hub/hub').Hub
  const open: WebSocket[] = []
  // What `tailscale serve` adds: the phone is another device, on the tailnet.
  const FAR = { 'tailscale-user-login': 'ada@example.com', 'x-forwarded-for': '100.99.0.9', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', origin: ORIGIN }

  class Dev {
    msgs: HubMsg[] = []
    ws: WebSocket
    code = 0
    rid = 0
    constructor(q = '', headers: Record<string, string> = {}) {
      this.ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?t=${hub.token}${q}`, { headers })
      open.push(this.ws)
      this.ws.on('message', (raw, bin) => !bin && this.msgs.push(JSON.parse(String(raw))))
      this.ws.on('close', (c) => (this.code = c))
    }
    send(m: ClientMsg): void {
      this.ws.send(JSON.stringify(m))
    }
    /** The next message of this kind that arrives from now on. */
    next<T extends HubMsg['t']>(t: T, pred: (m: Extract<HubMsg, { t: T }>) => boolean = () => true): Promise<Extract<HubMsg, { t: T }>> {
      const from = this.msgs.length
      return until(() => this.msgs.slice(from).find((m): m is Extract<HubMsg, { t: T }> => m.t === t && pred(m as Extract<HubMsg, { t: T }>)))
    }
    async ask<T extends HubMsg['t']>(t: T, m: ClientMsg, pred?: (m: Extract<HubMsg, { t: T }>) => boolean): Promise<Extract<HubMsg, { t: T }>> {
      const p = this.next(t, pred)
      this.send(m)
      return p
    }
    get me(): Extract<HubMsg, { t: 'welcome' }>['me'] {
      const last = this.msgs.filter((m) => m.t === 'welcome' || m.t === 'people').at(-1) as { me: Extract<HubMsg, { t: 'welcome' }>['me'] } | undefined
      return last?.me ?? null
    }
  }
  const dev = async (q = '', headers: Record<string, string> = FAR): Promise<Dev> => {
    const d = new Dev(q, headers)
    await until(() => d.msgs.find((m) => m.t === 'welcome'))
    return d
  }
  const signedIn = async (id: string, pin: string, headers: Record<string, string> = FAR): Promise<Dev> => {
    const d = await dev('', headers)
    await d.ask('welcome', { t: 'signIn', personId: id, pin }, (m) => m.me?.id === id)
    return d
  }
  /** Adds a passkey for `id` from a signed-in phone, the way the page does. */
  const add = async (d: Dev, pin: string, a?: Authenticator): Promise<{ a: Authenticator; options: PasskeyOptions }> => {
    const start = await d.ask('passkeyCreate', { t: 'passkeyStart', rid: ++d.rid, pin })
    expect(start.error).toBeUndefined()
    const auth = a ?? new Authenticator(start.options!.rpId, ORIGIN)
    const done = await d.ask('passkeyCreate', { t: 'passkeyAdd', rid: ++d.rid, credential: auth.create(start.options!.challenge) })
    expect(done.error).toBeUndefined()
    return { a: auth, options: start.options! }
  }
  /** A fresh phone that signs in to `id` with the passkey `a`. */
  const passkeyIn = async (id: string, a: Authenticator, tweak: (ch: string) => ReturnType<Authenticator['get']> = (ch) => a.get(ch)): Promise<{ d: Dev; r: HubMsg }> => {
    const d = await dev()
    const ch = await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: id })
    expect(ch.error).toBeUndefined()
    const from = d.msgs.length
    d.send({ t: 'signIn', personId: id, passkey: tweak(ch.options!.challenge) })
    const r = await until(() => d.msgs.slice(from).find((m) => (m.t === 'welcome' && m.me?.id === id) || m.t === 'signInFailed'))
    return { d, r }
  }
  const failed = (d: Dev): Promise<Extract<HubMsg, { t: 'signInFailed' }>> => until(() => d.msgs.findLast((m): m is Extract<HubMsg, { t: 'signInFailed' }> => m.t === 'signInFailed'))
  /** Wrong tries made on purpose in one test mustn't lock the next one out. */
  const forgive = (id: string): void => (hub as unknown as { attempts: { ok(id: string): void } }).attempts.ok(id)
  const stored = (): { people: { id: string; passkeys?: Record<string, unknown>[] }[] } => JSON.parse(fs.readFileSync(path.join(data, 'switchboard.json'), 'utf8'))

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
        port: 47371,
        httpsPort: 7996,
        remote: { enabled: false, mode: 'serve' },
        autoContinue: false,
        people: [
          { id: ada, name: 'Ada', color: '#E8875D', admin: true, createdAt: 1, pin: hashPin('1357') },
          { id: sam, name: 'Sam', color: '#8EB1FF', admin: false, createdAt: 2, pin: hashPin('2468') },
          { id: kim, name: 'Kim', color: '#7DD3A8', admin: false, createdAt: 3 }
        ],
        spaces: { [ada]: space, [sam]: space, [kim]: space }
      })
    )
    const { Hub } = await import('../src/main/hub/hub')
    hub = new Hub({ dataDir: data, staticDir: path.join(dir, 'static'), resourcesDir: path.join(root, 'resources'), version: 'test', pushPost: async () => ({ status: 201 }), passkeyOrigin: ORIGIN })
    await hub.start()
  }, 30000)
  afterAll(async () => {
    for (const w of open) w.terminate()
    await hub?.stop()
    process.env.HOME = home
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('says where passkeys work, and that a profile has them', async () => {
    const d = await dev()
    const w = d.msgs.find((m) => m.t === 'welcome') as Extract<HubMsg, { t: 'welcome' }>
    expect(w.hub.passkeyRp).toBe(RP)
    expect(w.people.map((p) => p.passkeys)).toEqual([0, 0, 0])
    // Nothing to ask with yet.
    expect((await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })).error).toMatch(/no passkeys/)
  })

  it('adds one only with the profile’s PIN typed now, and never to a profile without a PIN', async () => {
    const phone = await signedIn(ada, '1357')
    expect((await phone.ask('passkeyCreate', { t: 'passkeyStart', rid: 1, pin: '0000' })).error).toBe('Wrong PIN.')
    // A key made without a challenge from the PIN step is refused.
    const stray = new Authenticator(RP, ORIGIN)
    expect((await phone.ask('passkeyCreate', { t: 'passkeyAdd', rid: 2, credential: stray.create('x'.repeat(43)) })).error).toMatch(/took too long/)
    const kimPhone = await dev()
    await kimPhone.ask('welcome', { t: 'signIn', personId: kim }, (m) => m.me?.id === kim)
    expect((await kimPhone.ask('passkeyCreate', { t: 'passkeyStart', rid: 1, pin: '' })).error).toMatch(/Set a PIN first/)

    const { a, options } = await add(phone, '1357')
    expect(options.rpId).toBe(RP)
    expect(options.user?.displayName).toBe('Ada')
    expect(options.user?.id).not.toContain('Ada')
    // A challenge is good for one key: the same answer again is refused.
    expect((await phone.ask('passkeyCreate', { t: 'passkeyAdd', rid: 9, credential: a.create(options.challenge) })).error).toMatch(/took too long/)
    await until(() => phone.me?.passkeyList?.length === 1)
    expect(phone.me!.passkeyList![0]).toMatchObject({ id: a.credentialId, device: 'iPhone', synced: true })
    const rec = stored().people.find((p) => p.id === ada)!.passkeys![0]!
    expect(Object.keys(rec).sort()).toEqual(['addedAt', 'device', 'id', 'publicKey', 'signCount', 'synced'])
    expect(rec.id).toBe(a.credentialId)
    // Everyone's picker learns that Ada can use one.
    expect(phone.msgs.findLast((m) => m.t === 'people')).toMatchObject({ people: [{ id: ada, passkeys: 1 }, { passkeys: 0 }, { passkeys: 0 }] })
    // The same device can't add a second one.
    const again = await phone.ask('passkeyCreate', { t: 'passkeyStart', rid: 10, pin: '1357' })
    expect(again.options!.credentials).toEqual([a.credentialId])
    const dup = await phone.ask('passkeyCreate', { t: 'passkeyAdd', rid: 11, credential: a.create(again.options!.challenge) })
    expect(dup.error).toMatch(/already has a passkey/)
    expect(stored().people.find((p) => p.id === ada)!.passkeys).toHaveLength(1)
    ;(globalThis as Record<string, unknown>).adaKey = a
  })

  it('signs in with it, once per challenge, and only to the profile it belongs to', async () => {
    const a = (globalThis as Record<string, unknown>).adaKey as Authenticator
    const ok = await passkeyIn(ada, a)
    expect(ok.r).toMatchObject({ t: 'welcome', me: { id: ada } })
    expect(stored().people.find((p) => p.id === ada)!.passkeys![0]!.usedAt).toBeGreaterThan(0)

    // Replayed: the same signed answer on a new challenge.
    const d = await dev()
    const ch = await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
    const answer = a.get(ch.options!.challenge)
    d.send({ t: 'signIn', personId: ada, passkey: answer })
    await d.next('welcome', (m) => m.me?.id === ada)
    d.send({ t: 'signOut' })
    await d.next('welcome', (m) => !m.me)
    await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
    d.send({ t: 'signIn', personId: ada, passkey: answer })
    expect((await failed(d)).passkey).toBe(true)

    // Without asking for a challenge first, or on another connection's.
    const thief = await dev()
    const theirs = await thief.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
    const other = await dev()
    other.send({ t: 'signIn', personId: ada, passkey: a.get(theirs.options!.challenge) })
    expect((await failed(other)).message).toMatch(/took too long/)

    // Sam's own valid passkey doesn't open Ada's profile.
    const samPhone = await signedIn(sam, '2468')
    const { a: samKey } = await add(samPhone, '2468')
    const cross = await passkeyIn(ada, samKey)
    expect(cross.r).toMatchObject({ t: 'signInFailed', message: expect.stringMatching(/isn’t on this profile/) })
    // Wrong origin, and no Face ID check (user verification).
    expect((await passkeyIn(ada, a, (c) => a.get(c, { origin: 'https://evil.example' }))).r).toMatchObject({ t: 'signInFailed' })
    expect((await passkeyIn(ada, a, (c) => a.get(c, { flags: 0x01 }))).r).toMatchObject({ t: 'signInFailed', message: expect.stringMatching(/didn’t check it was you/) })
    forgive(ada)
  })

  it('keeps `sb` from adding, removing or using passkeys', async () => {
    const cli = await dev('&role=cli', {})
    await cli.ask('welcome', { t: 'signIn', personId: ada, pin: '1357' }, (m) => m.me?.id === ada)
    for (const m of [{ t: 'passkeyStart', rid: 1, pin: '1357' }, { t: 'passkeyAdd', rid: 2, credential: {} }, { t: 'passkeyRemove', id: 'x' }] as ClientMsg[]) expect((await cli.ask('error', m)).message).toMatch(/Only the user/)
    expect((await cli.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })).error).toMatch(/for people/)
  })

  it('keeps the PIN while passkeys exist, and a PIN change takes them away', async () => {
    const phone = await signedIn(sam, '2468')
    expect((await phone.ask('error', { t: 'setPin', pin: null })).message).toMatch(/Remove your passkeys first/)
    expect((await phone.ask('error', { t: 'setPin', pin: '1111' })).message).toMatch(/current PIN/)
    expect((await phone.ask('error', { t: 'setPin', pin: '1111', current: '0000' })).message).toMatch(/Wrong current PIN/)
    const n = phone.msgs.length
    phone.send({ t: 'setPin', pin: '1111', current: '2468' })
    await until(() => phone.msgs.slice(n).find((m) => m.t === 'notice' && /Add Face ID again/.test(m.message)))
    expect(stored().people.find((p) => p.id === sam)!.passkeys).toBeUndefined()
  })

  it('removes a passkey from Settings, and a reset of pairing removes all of them', async () => {
    const phone = await signedIn(sam, '1111')
    const { a } = await add(phone, '1111')
    phone.send({ t: 'passkeyRemove', id: a.credentialId })
    await until(() => phone.me?.passkeyList?.length === 0)
    const after = await dev()
    expect((await after.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: sam })).error).toMatch(/no passkeys/)
    await add(phone, '1111')
    const pc = await signedIn(ada, '1357', {})
    pc.send({ t: 'resetPairing' })
    await until(() => !stored().people.some((p) => p.passkeys?.length))
    expect(hub.config.data.people.every((p) => !p.passkeys?.length)).toBe(true)
  })

  it('writes no keys, signatures or challenges to the log', async () => {
    const { diag } = await import('../src/main/hub/diag')
    const log = diag.tail(2000).join('\n')
    expect(log).toMatch(/passkey/)
    expect(log).not.toMatch(/publicKey|signature|clientDataJSON|authenticatorData|attestationObject/)
    const a = (globalThis as Record<string, unknown>).adaKey as Authenticator
    expect(log).not.toContain(a.credentialId)
  })

  it('counts passkey failures in the same lockout as wrong PINs', async () => {
    const a = new Authenticator(RP, ORIGIN)
    // Ada has no passkeys anymore (the reset): give her one, then fail five times with it.
    hub.config.data.people.find((p) => p.id === ada)!.passkeys = [{ id: a.credentialId, publicKey: a.keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), signCount: 0, device: 'iPhone', addedAt: 1 }]
    for (let i = 0; i < 5; i++) expect((await passkeyIn(ada, a, (c) => a.get(c, { rpId: 'evil.example' }))).r).toMatchObject({ t: 'signInFailed' })
    const d = await dev()
    d.send({ t: 'signIn', personId: ada, pin: '1357' })
    expect((await failed(d)).message).toMatch(/Too many tries/)
    // And a good passkey waits as well.
    expect((await passkeyIn(ada, a)).r).toMatchObject({ t: 'signInFailed', message: expect.stringMatching(/Too many tries/) })
  })
})
