// The hub's passkey rules (passkey-gate.ts), without a hub: these run in CI, which has no terminals.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Authenticator } from './fixtures/authenticator'
import { PasskeyGate, PIN_SESSION_ONLY } from '../src/main/hub/passkey-gate'
import { Attempts, checkPin, hashPin, type PersonRecord } from '../src/main/hub/people'

const RP = 'desk.example-tailnet.ts.net'
const ORIGIN = `https://${RP}:8443`
const PHONE = { cli: false, desktop: false, device: 'iPhone' }
const SB = { cli: true, desktop: false, device: 'sb command' }

function setup(o: { now?: () => number } = {}) {
  const ada: PersonRecord = { id: 'ada', name: 'Ada', color: '#fff', admin: true, createdAt: 1, pin: hashPin('1357') }
  const sam: PersonRecord = { id: 'sam', name: 'Sam', color: '#fff', admin: false, createdAt: 2, pin: hashPin('2468') }
  const people = [ada, sam]
  const attempts = new Attempts()
  const saves: boolean[] = []
  const gate = new PasskeyGate<object>({ people: () => people, attempts, rp: () => ({ rpId: RP, origin: ORIGIN }), save: (clean) => saves.push(!!clean), hostname: () => 'desk', now: o.now })
  /** Adds a passkey for `p` from a fresh connection, with the PIN. */
  const add = (p: PersonRecord, pin: string): Authenticator => {
    const conn = {}
    const a = new Authenticator(RP, ORIGIN)
    const s = gate.start(conn, p, pin)
    if (!('options' in s)) throw new Error(s.error)
    const r = gate.add(conn, PHONE, p, a.create(s.options.challenge))
    if (!('key' in r)) throw new Error(r.error)
    return a
  }
  /** A connection that asked for a challenge, and signs it with `a`. */
  const signIn = (p: PersonRecord, a: Authenticator, conn: object = {}, tweak: (ch: string) => unknown = (ch) => a.get(ch)) => {
    const ch = gate.challenge(conn, PHONE, p.id)
    if (!('options' in ch)) throw new Error(ch.error)
    return gate.signIn(conn, PHONE, p, tweak(ch.options.challenge))
  }
  return { ada, sam, people, attempts, saves, gate, add, signIn }
}

describe('a session a passkey opened', () => {
  it('can’t take the PIN over: removing passkeys and changing or removing the PIN all need the PIN', () => {
    const { ada, gate, add, signIn, attempts } = setup()
    const a = add(ada, '1357')
    const b = add(ada, '1357')
    expect(signIn(ada, a)).toMatchObject({ ok: true })
    // The route the review found: remove the passkeys, then change the PIN without the current one.
    expect(gate.remove(ada, a.credentialId, undefined)).toEqual({ error: 'Type your PIN to remove it.' })
    expect(gate.remove(ada, a.credentialId, '0000')).toEqual({ error: 'Wrong PIN.' })
    expect(attempts.wait('ada')).toBe(0)
    expect(gate.remove(ada, a.credentialId, '1357')).toMatchObject({ key: { id: a.credentialId } })
    expect(gate.remove(ada, b.credentialId, '1357')).toMatchObject({ key: { id: b.credentialId } })
    expect(ada.passkeys).toBeUndefined()
    expect(gate.setPin(ada, '9999', undefined)).toEqual({ error: 'Type your current PIN too.' })
    expect(gate.setPin(ada, null, undefined)).toEqual({ error: 'Type your current PIN too.' })
    expect(gate.setPin(ada, '9999', '0000')).toEqual({ error: 'Wrong current PIN.' })
    expect(checkPin('1357', ada.pin!)).toBe(true)
    // With the PIN, the owner can.
    expect(gate.setPin(ada, '9999', '1357')).toEqual({ removed: 0 })
    expect(checkPin('9999', ada.pin!)).toBe(true)
  })

  it('keeps the PIN while passkeys exist, and a change removes them', () => {
    const { sam, gate, add, saves } = setup()
    add(sam, '2468')
    expect(gate.setPin(sam, null, '2468')).toEqual({ error: 'Remove your passkeys first. The PIN is the way in when a device is lost.' })
    expect(gate.setPin(sam, '1111', '2468')).toEqual({ removed: 1 })
    expect(sam.passkeys).toBeUndefined()
    // Saved so that the last good copy doesn't keep the old PIN or the passkey.
    expect(saves.at(-1)).toBe(true)
  })

  it('may not change who gets in or the computer’s settings, but may use its lines and answer approvals', () => {
    for (const t of ['setPairPin', 'resetPairing', 'setRemote', 'setOptions', 'telegramLink', 'telegramUnlink', 'pairRemote', 'pairInviteTelegram', 'removePerson', 'saveProfiles', 'sendSetup', 'adminShell', 'cpuSensor'] as const)
      expect(PIN_SESSION_ONLY.has(t)).toBe(true)
    for (const t of ['approve', 'create', 'input', 'savePerson', 'setPin', 'passkeyStart', 'passkeyRemove'] as const) expect(PIN_SESSION_ONLY.has(t)).toBe(false)
  })
})

describe('what counts as a wrong try', () => {
  it('six junk passkey sign-ins don’t lock out the right PIN', () => {
    let now = 1000
    const { ada, sam, gate, add, attempts } = setup({ now: () => now })
    const a = add(ada, '1357')
    const results = [
      gate.signIn({}, PHONE, ada, {}), // no challenge asked for
      gate.signIn({}, PHONE, ada, null),
      gate.signIn({}, SB, ada, a.get('x')), // `sb`
      gate.signIn({}, PHONE, sam, {}) // a profile without passkeys
    ]
    const conn = {}
    const ch = gate.challenge(conn, PHONE, ada.id) as { options: { challenge: string } }
    now += 3 * 60_000
    results.push(gate.signIn(conn, PHONE, ada, a.get(ch.options.challenge))) // expired
    const c2 = {}
    gate.challenge(c2, PHONE, ada.id)
    results.push(gate.signIn(c2, PHONE, ada, 'not an answer'))
    expect(results.map((r) => !r.ok && r.reason)).toEqual(['no-challenge', 'no-challenge', 'no-challenge', 'no-challenge', 'expired', 'missing'])
    expect(results.every((r) => !r.ok && !r.counted)).toBe(true)
    expect(attempts.wait('ada', now)).toBe(0)
    expect(attempts.wait('sam', now)).toBe(0)
  })

  it('a challenge the page replaced, or one from before a reconnect, costs nothing', () => {
    const { ada, gate, add, attempts } = setup()
    const a = add(ada, '1357')
    // Refreshed while Face ID was open: the answer signs the old challenge.
    const conn = {}
    const old = gate.challenge(conn, PHONE, ada.id) as { options: { challenge: string } }
    gate.challenge(conn, PHONE, ada.id)
    const r = gate.signIn(conn, PHONE, ada, a.get(old.options.challenge))
    expect(r).toMatchObject({ ok: false, reason: 'wrong-challenge', counted: false, message: 'That took too long. Try again.' })
    // Asked on a socket that has since closed: the new socket has no challenge.
    const before = {}
    const ch = gate.challenge(before, PHONE, ada.id) as { options: { challenge: string } }
    expect(gate.signIn({}, PHONE, ada, a.get(ch.options.challenge))).toMatchObject({ ok: false, reason: 'no-challenge', counted: false })
    expect(attempts.wait('ada')).toBe(0)
  })

  it('a real answer that’s wrong does count: a forged signature, the wrong site, a copied key', () => {
    const { ada, gate, add, signIn, attempts } = setup()
    const a = add(ada, '1357')
    const forger = new Authenticator(RP, ORIGIN)
    const r1 = signIn(ada, a, {}, (ch) => ({ ...forger.get(ch), id: a.credentialId }))
    expect(r1).toMatchObject({ ok: false, reason: 'bad-signature', counted: true })
    expect(signIn(ada, a, {}, (ch) => a.get(ch, { origin: 'https://evil.example' }))).toMatchObject({ reason: 'wrong-origin', counted: true })
    expect(signIn(ada, a, {}, (ch) => a.get(ch, { flags: 0x01 }))).toMatchObject({ reason: 'not-verified', counted: true })
    // A counter that goes backwards, through the hub's rules.
    ada.passkeys![0]!.signCount = 5
    expect(signIn(ada, a, {}, (ch) => a.get(ch, { counter: 3 }))).toMatchObject({ reason: 'counter', counted: true })
    expect(signIn(ada, a, {}, (ch) => a.get(ch, { counter: 6 }))).toMatchObject({ ok: true })
    expect(ada.passkeys![0]!.signCount).toBe(6)
    // Four strikes, then a success clears them.
    expect(attempts.wait('ada')).toBe(0)
    for (let i = 0; i < 5; i++) signIn(ada, a, {}, (ch) => a.get(ch, { rpId: 'evil.example' }))
    expect(attempts.wait('ada')).toBeGreaterThan(0)
    // And a locked profile refuses a good passkey too, without taking its challenge.
    expect(signIn(ada, a)).toMatchObject({ ok: false, reason: 'locked', counted: false })
  })

  it('someone else’s passkey, or an answer on another connection, opens nothing', () => {
    const { ada, sam, gate, add, signIn } = setup()
    add(ada, '1357')
    const samKey = add(sam, '2468')
    expect(signIn(ada, samKey)).toMatchObject({ ok: false, reason: 'unknown-credential' })
    // The thief holds a challenge of its own and sends the answer to the victim's.
    const a = add(ada, '1357')
    const victim = {}
    const thief = {}
    const theirs = gate.challenge(victim, PHONE, ada.id) as { options: { challenge: string } }
    gate.challenge(thief, PHONE, ada.id)
    expect(gate.signIn(thief, PHONE, ada, a.get(theirs.options.challenge))).toMatchObject({ ok: false, reason: 'wrong-challenge' })
    // The victim's own challenge still works.
    expect(gate.signIn(victim, PHONE, ada, a.get(theirs.options.challenge))).toMatchObject({ ok: true })
  })

  it('a replayed answer is refused because its challenge is gone', () => {
    const { ada, gate, add } = setup()
    const a = add(ada, '1357')
    const conn = {}
    const ch = gate.challenge(conn, PHONE, ada.id) as { options: { challenge: string } }
    const answer = a.get(ch.options.challenge)
    expect(gate.signIn(conn, PHONE, ada, answer)).toMatchObject({ ok: true })
    expect(gate.signIn(conn, PHONE, ada, answer)).toMatchObject({ ok: false, reason: 'no-challenge' })
    gate.challenge(conn, PHONE, ada.id)
    expect(gate.signIn(conn, PHONE, ada, answer)).toMatchObject({ ok: false, reason: 'wrong-challenge' })
  })
})

describe('adding', () => {
  it('needs the PIN now, and a profile with a PIN', () => {
    const { ada, gate, attempts } = setup()
    expect(gate.start({}, ada, '0000')).toMatchObject({ error: 'Wrong PIN.', wrongPin: true })
    expect(gate.start({}, ada, '')).toMatchObject({ error: 'Type your PIN.' })
    const kim: PersonRecord = { id: 'kim', name: 'Kim', color: '#fff', admin: false, createdAt: 3 }
    expect(gate.start({}, kim, '')).toMatchObject({ error: /Set a PIN first/ })
    for (let i = 0; i < 4; i++) gate.start({}, ada, '0000')
    expect(attempts.wait('ada')).toBeGreaterThan(0)
  })
})

describe('the last good copy', () => {
  it('doesn’t keep a removed passkey', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-gate-'))
    try {
      const { ConfigStore } = await import('../src/main/hub/config')
      const cfg = new ConfigStore(dir)
      const ada = cfg.data.people[0]!
      ada.pin = hashPin('1357')
      const attempts = new Attempts()
      const gate = new PasskeyGate<object>({ people: () => cfg.data.people, attempts, rp: () => ({ rpId: RP, origin: ORIGIN }), save: (clean) => (clean ? cfg.saveClean() : cfg.save()), hostname: () => 'desk' })
      const conn = {}
      const a = new Authenticator(RP, ORIGIN)
      const s = gate.start(conn, ada, '1357') as { options: { challenge: string } }
      gate.add(conn, PHONE, ada, a.create(s.options.challenge))
      cfg.save()
      expect(fs.readFileSync(path.join(dir, 'switchboard.json.bak'), 'utf8')).toContain(a.credentialId)
      gate.remove(ada, a.credentialId, '1357')
      expect(fs.readFileSync(path.join(dir, 'switchboard.json'), 'utf8')).not.toContain(a.credentialId)
      expect(fs.readFileSync(path.join(dir, 'switchboard.json.bak'), 'utf8')).not.toContain(a.credentialId)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
