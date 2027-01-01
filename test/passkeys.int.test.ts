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
/** The tests that type several PINs: each PIN check is deliberately slow (a key-stretching hash), about 5 s in all. */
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
  /** Wrong tries the hub has counted for a profile. */
  const strikes = (id: string): number => (hub as unknown as { attempts: { fails: Map<string, { n: number }> } }).attempts.fails.get(id)?.n ?? 0
  /** The last reason the hub logged for a refused passkey sign-in. */
  const lastRefusal = async (): Promise<string | undefined> => {
    const { diag } = await import('../src/main/hub/diag')
    return diag.tail(400).reverse().find((l) => l.includes('refused for a sign-in'))?.match(/sign-in: ([\w-]+)/)?.[1]
  }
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
    hub = new Hub({
      dataDir: data,
      staticDir: path.join(dir, 'static'),
      resourcesDir: path.join(root, 'resources'),
      version: 'test',
      pushPost: async () => ({ status: 201 }),
      passkeyOrigin: ORIGIN,
      // Not this machine's own Tailscale: it knows none of these addresses, and answers at once.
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
    expect(Object.keys(rec).sort()).toEqual(['addedAt', 'addedChain', 'device', 'id', 'publicKey', 'signCount', 'synced'])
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
  }, PIN_WORK_MS)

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
    expect(await failed(d)).toMatchObject({ passkey: true, message: 'That took too long. Try again.' })
    expect(await lastRefusal()).toBe('wrong-challenge')

    // Sent on another connection, which holds a challenge of its own: refused, and the owner's still works.
    const victim = await dev()
    const theirs = await victim.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
    const thief = await dev()
    await thief.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
    thief.send({ t: 'signIn', personId: ada, passkey: a.get(theirs.options!.challenge) })
    await failed(thief)
    expect(await lastRefusal()).toBe('wrong-challenge')
    expect(await victim.ask('welcome', { t: 'signIn', personId: ada, passkey: a.get(theirs.options!.challenge) }, (m) => m.me?.id === ada)).toBeTruthy()

    // Sam's own valid passkey doesn't open Ada's profile.
    const samPhone = await signedIn(sam, '2468')
    const { a: samKey } = await add(samPhone, '2468')
    const cross = await passkeyIn(ada, samKey)
    expect(cross.r).toMatchObject({ t: 'signInFailed', message: expect.stringMatching(/isn’t on this profile/) })
    // Wrong origin, and no Face ID check (user verification).
    expect((await passkeyIn(ada, a, (c) => a.get(c, { origin: 'https://evil.example' }))).r).toMatchObject({ t: 'signInFailed' })
    expect((await passkeyIn(ada, a, (c) => a.get(c, { flags: 0x01 }))).r).toMatchObject({ t: 'signInFailed', message: expect.stringMatching(/didn’t check it was you/) })
    forgive(ada)
  }, PIN_WORK_MS)

  it('a session Face ID opened can’t take the PIN over, or change who gets in', async () => {
    const a = (globalThis as Record<string, unknown>).adaKey as Authenticator
    const { d } = await passkeyIn(ada, a)
    expect((await d.ask('error', { t: 'setPairPin', pin: '123456' })).message).toMatch(/Sign in with your PIN/)
    expect((await d.ask('error', { t: 'setOptions', options: { desktopControl: true } } as ClientMsg)).message).toMatch(/Sign in with your PIN/)
    // The route the review found: remove the passkeys, then change or remove the PIN without it.
    expect((await d.ask('notice', { t: 'passkeyRemove', id: a.credentialId })).message).toBe('Type your PIN to remove it.')
    expect((await d.ask('error', { t: 'setPin', pin: '9999' })).message).toBe('Type your current PIN too.')
    expect((await d.ask('error', { t: 'setPin', pin: null })).message).toMatch(/Remove your passkeys first|current PIN/)
    expect(hub.config.data.people.find((p) => p.id === ada)!.passkeys).toHaveLength(1)
    // A ticket that a passkey made stays a passkey session after a reconnect.
    const ticket = (d.msgs.findLast((m) => m.t === 'welcome' && m.me) as Extract<HubMsg, { t: 'welcome' }>).hub.ticket!
    const back = await dev()
    await back.ask('welcome', { t: 'signIn', personId: ada, ticket }, (m) => m.me?.id === ada)
    expect((await back.ask('error', { t: 'setPairPin', pin: '123456' })).message).toMatch(/Sign in with your PIN/)
    // The PIN still opens the profile.
    await signedIn(ada, '1357')
  })

  it('six junk passkey sign-ins don’t lock out the right PIN', async () => {
    forgive(ada)
    const cli = await dev('&role=cli', {})
    const phone = await dev()
    for (const [d, passkey] of [[cli, {}], [cli, null], [phone, {}], [phone, { id: 'x' }], [phone, 'junk'], [cli, { id: 'x', authenticatorData: 'AA', clientDataJSON: 'AA', signature: 'AA' }]] as const) {
      const n = d.msgs.length
      d.send({ t: 'signIn', personId: ada, passkey: passkey as never })
      await until(() => d.msgs.slice(n).find((m) => m.t === 'signInFailed'))
    }
    expect(strikes(ada)).toBe(0)
    await signedIn(ada, '1357')
  })

  it('a challenge the page replaced, or asked for before a reconnect, costs no try', async () => {
    const a = (globalThis as Record<string, unknown>).adaKey as Authenticator
    forgive(ada)
    for (let i = 0; i < 6; i++) {
      // Refreshed while Face ID was open.
      const d = await dev()
      const old = await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
      await d.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
      d.send({ t: 'signIn', personId: ada, passkey: a.get(old.options!.challenge) })
      expect((await failed(d)).message).toBe('That took too long. Try again.')
      // Asked on a socket that has since closed.
      const gone = await dev()
      const was = await gone.ask('passkeyChallenge', { t: 'passkeyChallenge', personId: ada })
      gone.ws.close()
      const now = await dev()
      now.send({ t: 'signIn', personId: ada, passkey: a.get(was.options!.challenge) })
      await failed(now)
    }
    expect(strikes(ada)).toBe(0)
    expect((await passkeyIn(ada, a)).r).toMatchObject({ t: 'welcome', me: { id: ada } })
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

  it('removing a passkey (with the PIN) signs out the device it opened, and a reset of pairing removes all of them', async () => {
    const phone = await signedIn(sam, '1111')
    const { a } = await add(phone, '1111')
    // The lost phone signed in with it, and holds a ticket.
    const { d: lost } = await passkeyIn(sam, a)
    const ticket = (lost.msgs.findLast((m) => m.t === 'welcome' && m.me) as Extract<HubMsg, { t: 'welcome' }>).hub.ticket!
    expect((await phone.ask('notice', { t: 'passkeyRemove', id: a.credentialId, pin: '0000' })).message).toBe('Wrong PIN.')
    const out = lost.next('welcome', (m) => !m.me)
    phone.send({ t: 'passkeyRemove', id: a.credentialId, pin: '1111' })
    await out
    await until(() => phone.me?.passkeyList?.length === 0)
    // The phone that removed it was signed in with the PIN, so it stays.
    expect(phone.me?.id).toBe(sam)
    // The ticket is gone too: back to the PIN.
    const again = await dev()
    again.send({ t: 'signIn', personId: sam, ticket })
    expect((await failed(again)).message).toBe('A PIN is needed.')
    forgive(sam)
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
