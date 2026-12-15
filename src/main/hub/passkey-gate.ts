import crypto from 'node:crypto'
import type { ClientMsg, PasskeyOptions } from '../../shared/protocol'
import { b64u, Challenges, CHALLENGE_MS, deviceLabel, PasskeyError, verifyAssertion, verifyRegistration, type PasskeyRecord } from './passkeys'
import { checkPin, hashPin, PIN_RE, type Attempts, type PersonRecord } from './people'

/**
 * The hub's rules for passkeys, apart from the hub so they run anywhere the tests do (CI has no
 * terminals). The hub only carries messages, signs connections in and out, and writes the logs.
 */

/** Passkeys per profile: one per device is plenty, and the list stays readable. */
export const MAX_PASSKEYS = 10

/**
 * What a session opened by a passkey (or by a ticket a passkey made) may not do: change who gets
 * in, or the computer's settings. A passkey can fall back to the phone's own passcode, so it opens
 * the lines, not the locks. The PIN steps (`setPin`, `passkeyStart`, `passkeyRemove`) ask for the
 * PIN themselves, so they aren't here.
 */
export const PIN_SESSION_ONLY = new Set<ClientMsg['t']>([
  'setPairPin',
  'resetPairing',
  'setRemote',
  'setOptions',
  'telegramLink',
  'telegramUnlink',
  'pairRemote',
  'pairInviteTelegram',
  'removePerson',
  'saveProfiles',
  'sendSetup',
  'adminShell',
  'cpuSensor'
])

/** Refusals that are a real try: an answer checked against a live challenge and found wrong. */
const COUNTED = new Set(['wrong-origin', 'cross-origin', 'wrong-rp', 'wrong-type', 'not-present', 'not-verified', 'backup-flags', 'bad-signature', 'counter', 'wrong-user'])

/** Who is asking, as far as passkeys care. */
export interface Asker {
  cli: boolean
  desktop: boolean
  device: string
}

export interface GateDeps {
  people: () => PersonRecord[]
  attempts: Attempts
  /** The RP ID and origin, when passkeys work (Tailscale HTTPS only). */
  rp: () => { rpId: string; origin: string } | undefined
  /** Saves the profiles; `clean` also leaves nothing removed in the last good copy. */
  save: (clean?: boolean) => void
  hostname: () => string
  now?: () => number
}

export type SignIn = { ok: true; key: PasskeyRecord } | { ok: false; message: string; reason: string; counted: boolean; wait?: number }

const waitText = (ms: number): string => `Too many tries. Wait ${Math.ceil(ms / 1000)} s.`

export class PasskeyGate<C extends object> {
  readonly challenges: Challenges<C>

  constructor(private d: GateDeps) {
    this.challenges = new Challenges<C>(CHALLENGE_MS, d.now)
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  /** A sign-in challenge for `personId`, asked for before the tap (Safari opens Face ID only from the tap). */
  challenge(c: C, who: Asker, personId: unknown): { options: PasskeyOptions } | { error: string } {
    const p = this.d.people().find((x) => x.id === personId)
    if (!p) return { error: 'That profile was removed.' }
    if (who.cli || who.desktop) return { error: 'Passkeys are for people, on their own devices.' }
    const rp = this.d.rp()
    if (!rp) return { error: 'Passkeys work only when Switchboard is opened at this computer’s Tailscale HTTPS address.' }
    if (!p.pin || !p.passkeys?.length) return { error: 'This profile has no passkeys. Use the PIN.' }
    const { challenge } = this.challenges.issue(c, 'get', p.id)
    return { options: { challenge, rpId: rp.rpId, timeout: CHALLENGE_MS, credentials: p.passkeys.map((k) => k.id) } }
  }

  /**
   * Signing in with a passkey. Only an answer checked against this connection's live challenge,
   * for one of this profile's own passkeys, and found wrong counts as a wrong try: anything that
   * could never have worked (no challenge, a stale one, junk, `sb`) is turned away without a strike,
   * like an empty PIN, so it can't be used to lock the owner out.
   */
  signIn(c: C, who: Asker, p: PersonRecord, answer: unknown): SignIn {
    const wait = this.d.attempts.wait(p.id, this.now())
    if (wait) return { ok: false, message: waitText(wait), reason: 'locked', counted: false, wait }
    try {
      // Used up whatever happens next, so an answer can't be tried twice.
      const challenge = this.challenges.take(c, 'get', p.id)
      if (who.cli || who.desktop) throw new PasskeyError('not-a-person', 'Passkeys are for people, on their own devices.')
      if (!answer || typeof answer !== 'object') throw new PasskeyError('missing')
      if (!p.pin || !p.passkeys?.length) throw new PasskeyError('none', 'This profile has no passkeys. Use the PIN.')
      const rp = this.d.rp()
      if (!rp) throw new PasskeyError('no-rp', 'Passkeys work only at this computer’s Tailscale HTTPS address. Use your PIN.')
      const a = answer as Record<string, unknown>
      const key = p.passkeys.find((k) => typeof a.id === 'string' && k.id === a.id)
      if (!key) throw new PasskeyError('unknown-credential', 'This device’s passkey isn’t on this profile. Use your PIN.')
      const r = verifyAssertion(a as never, { challenge, ...rp }, key, p.passkeyUser)
      key.signCount = r.signCount
      key.usedAt = this.now()
      this.d.attempts.ok(p.id)
      this.d.save()
      return { ok: true, key }
    } catch (e) {
      if (!(e instanceof PasskeyError)) throw e
      const counted = COUNTED.has(e.reason)
      if (counted) this.d.attempts.fail(p.id, this.now())
      const message = e.reason === 'wrong-challenge' ? 'That took too long. Try again.' : e.message
      return { ok: false, message, reason: e.reason, counted }
    }
  }

  /** Checks `pin` for `me`, counting a wrong one. Returns what to say, or null when it's right. */
  private pinProblem(me: PersonRecord, pin: unknown, what = 'Type your PIN.'): string | null {
    if (!me.pin) return null
    if (typeof pin !== 'string' || !pin) return what
    const wait = this.d.attempts.wait(me.id, this.now())
    if (wait) return waitText(wait)
    if (!checkPin(pin, me.pin)) {
      this.d.attempts.fail(me.id, this.now())
      return 'Wrong PIN.'
    }
    this.d.attempts.ok(me.id)
    return null
  }

  /** Adding a passkey, first step: the profile's PIN, typed now, buys one challenge on this connection. */
  start(c: C, me: PersonRecord, pin: unknown): { options: PasskeyOptions } | { error: string; wrongPin?: boolean } {
    const rp = this.d.rp()
    if (!rp) return { error: 'Face ID works only when Switchboard is opened at this computer’s Tailscale HTTPS address.' }
    if (!me.pin) return { error: 'Set a PIN first. It stays the way in if this device is lost.' }
    if ((me.passkeys?.length ?? 0) >= MAX_PASSKEYS) return { error: `A profile can have ${MAX_PASSKEYS} passkeys. Remove one first.` }
    const bad = this.pinProblem(me, pin)
    if (bad) return { error: bad, wrongPin: bad === 'Wrong PIN.' }
    if (!me.passkeyUser) {
      me.passkeyUser = b64u(crypto.randomBytes(16))
      this.d.save()
    }
    const host = this.d.hostname()
    const { challenge } = this.challenges.issue(c, 'create', me.id)
    return {
      options: {
        challenge,
        rpId: rp.rpId,
        rpName: `Switchboard on ${host}`,
        timeout: CHALLENGE_MS,
        credentials: (me.passkeys ?? []).map((k) => k.id),
        user: { id: me.passkeyUser, name: `${me.name} on ${host}`, displayName: me.name }
      }
    }
  }

  /** Adding a passkey, second step: the new key, made for this connection's challenge. */
  add(c: C, who: Asker, me: PersonRecord, credential: unknown): { key: PasskeyRecord } | { error: string; reason: string } {
    try {
      const challenge = this.challenges.take(c, 'create', me.id)
      const rp = this.d.rp()
      if (!rp || !me.pin) throw new PasskeyError('no-rp')
      const k = verifyRegistration((credential && typeof credential === 'object' ? credential : {}) as never, { challenge, ...rp })
      if (this.d.people().some((p) => p.passkeys?.some((x) => x.id === k.id))) throw new PasskeyError('duplicate', 'This device already has a passkey here.')
      if ((me.passkeys?.length ?? 0) >= MAX_PASSKEYS) throw new PasskeyError('too-many', `A profile can have ${MAX_PASSKEYS} passkeys. Remove one first.`)
      const key: PasskeyRecord = { ...k, device: deviceLabel(who.device), addedAt: this.now() }
      ;(me.passkeys ??= []).push(key)
      this.d.save()
      return { key }
    } catch (e) {
      if (!(e instanceof PasskeyError)) throw e
      return { error: e.reason === 'no-challenge' || e.reason === 'expired' ? 'That took too long. Type your PIN again.' : e.message, reason: e.reason }
    }
  }

  /** Removing a passkey asks for the PIN: a session a passkey opened mustn't clear the way to the PIN. */
  remove(me: PersonRecord, id: unknown, pin: unknown): { key: PasskeyRecord } | { error: string } {
    const key = me.passkeys?.find((x) => x.id === id)
    if (!key) return { error: 'That passkey was already removed.' }
    const bad = this.pinProblem(me, pin, 'Type your PIN to remove it.')
    if (bad) return { error: bad }
    me.passkeys = me.passkeys!.filter((x) => x !== key)
    if (!me.passkeys.length) me.passkeys = undefined
    this.d.save(true)
    return { key }
  }

  /**
   * Setting, changing or removing the PIN. With a PIN, the current one is asked for every time:
   * otherwise a session opened by a passkey (or a ticket) could take the profile over. The PIN
   * stays while passkeys exist, and a change removes them: whoever knew the old PIN could have
   * added one of their own. Returns how many passkeys went.
   */
  setPin(me: PersonRecord, pin: unknown, current: unknown): { removed: number } | { error: string } {
    if (pin !== null && (typeof pin !== 'string' || !PIN_RE.test(pin))) return { error: 'A PIN is 4 to 8 digits.' }
    const keys = me.passkeys?.length ?? 0
    if (!pin && keys) return { error: 'Remove your passkeys first. The PIN is the way in when a device is lost.' }
    const bad = this.pinProblem(me, current, 'Type your current PIN too.')
    if (bad) return { error: bad === 'Wrong PIN.' ? 'Wrong current PIN.' : bad }
    me.pin = pin ? hashPin(pin as string) : undefined
    me.passkeys = undefined
    this.d.save(true)
    return { removed: keys }
  }

  /** Reset pairing: passkeys belong to devices, and a reset is for a device you lost. */
  forgetAll(): number {
    let n = 0
    for (const p of this.d.people()) {
      n += p.passkeys?.length ?? 0
      p.passkeys = undefined
    }
    return n
  }
}
