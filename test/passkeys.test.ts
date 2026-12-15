// The passkey verifier against a real P-256 key, signing the way a platform authenticator does.
import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Authenticator, cbor, FLAGS } from './fixtures/authenticator'
import { cborDecode, Challenges, deviceLabel, PasskeyError, relyingParty, verifyAssertion, verifyRegistration, type PasskeyRecord } from '../src/main/hub/passkeys'

const RP = 'desk.example-tailnet.ts.net'
const ORIGIN = `https://${RP}:8443`
const challenge = (): string => crypto.randomBytes(32).toString('base64url')
const reason = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    if (e instanceof PasskeyError) return e.reason
    throw e
  }
  return 'accepted'
}

function registered(a = new Authenticator(RP, ORIGIN)): { a: Authenticator; rec: Pick<PasskeyRecord, 'publicKey' | 'signCount'> } {
  const ch = challenge()
  const r = verifyRegistration(a.create(ch), { challenge: ch, origin: ORIGIN, rpId: RP })
  return { a, rec: { publicKey: r.publicKey, signCount: r.signCount } }
}

describe('adding a passkey', () => {
  it('takes a platform authenticator’s answer and keeps its key, id and counter', () => {
    const a = new Authenticator(RP, ORIGIN)
    const ch = challenge()
    const r = verifyRegistration(a.create(ch), { challenge: ch, origin: ORIGIN, rpId: RP })
    expect(r.id).toBe(a.credentialId)
    expect(r.signCount).toBe(0)
    expect(r.synced).toBe(true)
    // The stored key is the authenticator's own public key.
    const mine = a.keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
    expect(r.publicKey).toBe(mine)
  })

  it('refuses the wrong origin, RP ID, type, challenge, flags, a frame, a mismatched id and other kinds of key', () => {
    const a = new Authenticator(RP, ORIGIN)
    const ch = challenge()
    const exp = { challenge: ch, origin: ORIGIN, rpId: RP }
    expect(reason(() => verifyRegistration(a.create(ch, { origin: 'https://evil.example' }), exp))).toBe('wrong-origin')
    // Same host, other port or scheme: another origin.
    expect(reason(() => verifyRegistration(a.create(ch, { origin: `https://${RP}` }), exp))).toBe('wrong-origin')
    expect(reason(() => verifyRegistration(a.create(ch, { origin: `http://${RP}:8443` }), exp))).toBe('wrong-origin')
    expect(reason(() => verifyRegistration(a.create(ch, { rpId: 'example-tailnet.ts.net' }), exp))).toBe('wrong-rp')
    expect(reason(() => verifyRegistration(a.create(ch, { type: 'webauthn.get' }), exp))).toBe('wrong-type')
    expect(reason(() => verifyRegistration(a.create(challenge()), exp))).toBe('wrong-challenge')
    expect(reason(() => verifyRegistration(a.create(ch, { flags: FLAGS.UP }), exp))).toBe('not-verified')
    expect(reason(() => verifyRegistration(a.create(ch, { flags: FLAGS.UV }), exp))).toBe('not-present')
    expect(reason(() => verifyRegistration(a.create(ch, { flags: FLAGS.UP | FLAGS.UV | FLAGS.BS }), exp))).toBe('backup-flags')
    expect(reason(() => verifyRegistration(a.create(ch, { crossOrigin: true }), exp))).toBe('cross-origin')
    expect(reason(() => verifyRegistration({ ...a.create(ch), id: new Authenticator(RP, ORIGIN).credentialId }, exp))).toBe('id-mismatch')
    const rsa = new Map<number, number | Buffer>([
      [1, 3],
      [3, -257],
      [-1, Buffer.alloc(256, 1)],
      [-2, Buffer.from([1, 0, 1])]
    ])
    expect(reason(() => verifyRegistration(a.create(ch, { key: rsa as never }), exp))).toBe('unsupported-key')
    expect(reason(() => verifyRegistration({ id: a.credentialId, attestationObject: 'not base64!', clientDataJSON: 'x' }, exp))).toBe('missing')
  })

  it('refuses crossOrigin unless it is absent or exactly false, and an empty credential id', () => {
    const a = new Authenticator(RP, ORIGIN)
    const ch = challenge()
    const exp = { challenge: ch, origin: ORIGIN, rpId: RP }
    expect(reason(() => verifyRegistration(a.create(ch, { crossOrigin: 'true' as never }), exp))).toBe('cross-origin')
    expect(reason(() => verifyRegistration(a.create(ch, { crossOrigin: 1 as never }), exp))).toBe('cross-origin')
    expect(reason(() => verifyRegistration(a.create(ch, { crossOrigin: false }), exp))).toBe('accepted')
    const { rec } = registered(a)
    expect(reason(() => verifyAssertion(a.get(ch, { crossOrigin: 'true' as never }), exp, rec))).toBe('cross-origin')
    const empty = new Authenticator(RP, ORIGIN)
    ;(empty as unknown as { id: Buffer }).id = Buffer.alloc(0)
    expect(reason(() => verifyRegistration({ ...empty.create(ch), id: '' }, exp))).toBe('credential-id-empty')
  })

  it('checks the challenge before anything else in the client data', () => {
    const a = new Authenticator(RP, ORIGIN)
    const ch = challenge()
    // A stale answer is a stale answer, whatever else is wrong with it: it never counts as a try.
    expect(reason(() => verifyRegistration(a.create(challenge(), { type: 'webauthn.get', origin: 'https://evil.example' }), { challenge: ch, origin: ORIGIN, rpId: RP }))).toBe('wrong-challenge')
    const { rec } = registered(a)
    expect(reason(() => verifyAssertion({ ...a.get(challenge()), userHandle: 'someone' }, { challenge: ch, origin: ORIGIN, rpId: RP }, rec, 'me'))).toBe('wrong-challenge')
  })

  it('refuses attestation objects with extra bytes or odd CBOR', () => {
    const a = new Authenticator(RP, ORIGIN)
    const ch = challenge()
    const ok = a.create(ch)
    const extra = Buffer.concat([Buffer.from(ok.attestationObject, 'base64url'), Buffer.from([0])]).toString('base64url')
    expect(reason(() => verifyRegistration({ ...ok, attestationObject: extra }, { challenge: ch, origin: ORIGIN, rpId: RP }))).toBe('attestation-object')
    expect(reason(() => cborDecode(Buffer.from([0x9f])))).toBe('cbor-indefinite')
    expect(reason(() => cborDecode(Buffer.from([0x5a, 0xff, 0xff, 0xff, 0xff])))).toBe('cbor-short')
    expect(reason(() => cborDecode(cbor(new Map([[1, 1]])).subarray(0, 2)))).toBe('cbor-short')
    expect(reason(() => cborDecode(Buffer.from([0xa2, 0x01, 0x01, 0x01, 0x02])))).toBe('cbor-duplicate-key')
    expect(reason(() => cborDecode(Buffer.from([0xc0, 0x00])))).toBe('cbor-tag')
  })
})

describe('signing in with a passkey', () => {
  it('accepts a good assertion and gives the counter back', () => {
    const { a, rec } = registered()
    const ch = challenge()
    expect(verifyAssertion(a.get(ch), { challenge: ch, origin: ORIGIN, rpId: RP }, rec)).toEqual({ signCount: 0 })
    a.counter = 7
    expect(verifyAssertion(a.get(ch, { counter: 7 }), { challenge: ch, origin: ORIGIN, rpId: RP }, rec)).toEqual({ signCount: 7 })
  })

  it('refuses the wrong origin, RP ID, type, challenge and missing user verification or presence', () => {
    const { a, rec } = registered()
    const ch = challenge()
    const exp = { challenge: ch, origin: ORIGIN, rpId: RP }
    expect(reason(() => verifyAssertion(a.get(ch, { origin: 'https://other.example-tailnet.ts.net:8443' }), exp, rec))).toBe('wrong-origin')
    expect(reason(() => verifyAssertion(a.get(ch, { rpId: 'other.example-tailnet.ts.net' }), exp, rec))).toBe('wrong-rp')
    expect(reason(() => verifyAssertion(a.get(ch, { type: 'webauthn.create' }), exp, rec))).toBe('wrong-type')
    expect(reason(() => verifyAssertion(a.get(challenge()), exp, rec))).toBe('wrong-challenge')
    expect(reason(() => verifyAssertion(a.get(ch, { flags: FLAGS.UP }), exp, rec))).toBe('not-verified')
    expect(reason(() => verifyAssertion(a.get(ch, { flags: FLAGS.UV }), exp, rec))).toBe('not-present')
    expect(reason(() => verifyAssertion(a.get(ch, { crossOrigin: true }), exp, rec))).toBe('cross-origin')
  })

  it('refuses someone else’s key, a changed message and a broken signature', () => {
    const { rec } = registered()
    const other = new Authenticator(RP, ORIGIN)
    const ch = challenge()
    const exp = { challenge: ch, origin: ORIGIN, rpId: RP }
    // A valid assertion, but from a key that isn't this record's.
    expect(reason(() => verifyAssertion(other.get(ch), exp, rec))).toBe('bad-signature')
    const { a } = registered()
    const good = a.get(ch)
    const { rec: recA } = { rec: { publicKey: a.keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), signCount: 0 } }
    const sig = Buffer.from(good.signature, 'base64url')
    sig[sig.length - 1] ^= 1
    expect(reason(() => verifyAssertion({ ...good, signature: sig.toString('base64url') }, exp, recA))).toBe('bad-signature')
    // Flags flipped after signing: the signature no longer covers them.
    const ad = Buffer.from(good.authenticatorData, 'base64url')
    ad[32] = FLAGS.UP | FLAGS.UV
    expect(reason(() => verifyAssertion({ ...good, authenticatorData: ad.toString('base64url') }, exp, recA))).toBe('bad-signature')
    expect(reason(() => verifyAssertion({ ...good, userHandle: 'someone-else' }, exp, recA, 'me'))).toBe('wrong-user')
    expect(verifyAssertion({ ...good, userHandle: 'me' }, exp, recA, 'me')).toEqual({ signCount: 0 })
  })

  it('refuses a counter that goes backwards or stays put, and takes zero from authenticators without one', () => {
    const { a, rec } = registered()
    const ch = challenge()
    const exp = { challenge: ch, origin: ORIGIN, rpId: RP }
    expect(reason(() => verifyAssertion(a.get(ch, { counter: 4 }), exp, { ...rec, signCount: 5 }))).toBe('counter')
    expect(reason(() => verifyAssertion(a.get(ch, { counter: 5 }), exp, { ...rec, signCount: 5 }))).toBe('counter')
    // A copied key that reports zero after counting.
    expect(reason(() => verifyAssertion(a.get(ch, { counter: 0 }), exp, { ...rec, signCount: 5 }))).toBe('counter')
    expect(verifyAssertion(a.get(ch, { counter: 6 }), exp, { ...rec, signCount: 5 })).toEqual({ signCount: 6 })
    // Apple's passkeys always say 0.
    expect(verifyAssertion(a.get(ch, { counter: 0 }), exp, { ...rec, signCount: 0 })).toEqual({ signCount: 0 })
  })
})

describe('challenges', () => {
  it('are used once, only on the connection and for the profile and step they were made for', () => {
    const ch = new Challenges<object>()
    const phone = {}
    const other = {}
    const { challenge: c1 } = ch.issue(phone, 'get', 'ada')
    expect(reason(() => ch.take(other, 'get', 'ada'))).toBe('no-challenge')
    expect(ch.take(phone, 'get', 'ada')).toBe(c1)
    // Replayed: gone after the first answer.
    expect(reason(() => ch.take(phone, 'get', 'ada'))).toBe('no-challenge')
    ch.issue(phone, 'get', 'ada')
    expect(reason(() => ch.take(phone, 'get', 'sam'))).toBe('no-challenge')
    // A wrong try uses it up too.
    expect(reason(() => ch.take(phone, 'get', 'ada'))).toBe('no-challenge')
    ch.issue(phone, 'create', 'ada')
    expect(reason(() => ch.take(phone, 'get', 'ada'))).toBe('no-challenge')
    // Asking again replaces the one before.
    const first = ch.issue(phone, 'get', 'ada').challenge
    const second = ch.issue(phone, 'get', 'ada').challenge
    expect(first).not.toBe(second)
    expect(ch.take(phone, 'get', 'ada')).toBe(second)
  })

  it('expire', () => {
    let now = 1000
    const ch = new Challenges<object>(60_000, () => now)
    const phone = {}
    ch.issue(phone, 'get', 'ada')
    now += 60_000
    expect(reason(() => ch.take(phone, 'get', 'ada'))).toBe('expired')
    ch.issue(phone, 'get', 'ada')
    now += 59_999
    expect(ch.take(phone, 'get', 'ada')).toBeTruthy()
  })
})

describe('where passkeys work', () => {
  it('only on an HTTPS name, by host without the port', () => {
    expect(relyingParty('https://desk.example-tailnet.ts.net:8443')).toEqual({ rpId: 'desk.example-tailnet.ts.net', origin: 'https://desk.example-tailnet.ts.net:8443' })
    expect(relyingParty('https://desk.example-tailnet.ts.net')).toEqual({ rpId: 'desk.example-tailnet.ts.net', origin: 'https://desk.example-tailnet.ts.net' })
    expect(relyingParty('http://100.64.0.1:47317')).toBeUndefined()
    expect(relyingParty('http://desk.example-tailnet.ts.net:8443')).toBeUndefined()
    expect(relyingParty(undefined)).toBeUndefined()
  })

  it('names devices plainly', () => {
    expect(deviceLabel('iPhone')).toBe('iPhone')
    expect(deviceLabel('<script>\u001b[2J')).toBe('script2J')
    expect(deviceLabel('')).toBe('This device')
  })
})

describe('the page’s side', async () => {
  const { passkeyName, passkeyBlocked, passkeyErrorText, toB64u, fromB64u } = await import('../src/renderer/src/lib/passkey')
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'

  it('names it as the device does, where it can tell', () => {
    expect(passkeyName(IPHONE, 956)).toBe('Face ID')
    expect(passkeyName(IPHONE, 667)).toBe('Touch ID')
    expect(passkeyName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 1080)).toBe('Windows Hello')
    expect(passkeyName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 1366)).toBe('passkey')
    expect(passkeyName('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 915)).toBe('passkey')
  })

  it('hides the option, with the reason, off the secure Tailscale address', () => {
    const at = { rp: RP, protocol: 'https:', hostname: RP, api: true, desktop: false }
    expect(passkeyBlocked(at)).toBeNull()
    expect(passkeyBlocked({ ...at, rp: undefined })).toMatch(/Turn on Tailscale HTTPS/)
    expect(passkeyBlocked({ ...at, protocol: 'http:', hostname: '100.64.0.1' })).toMatch(`Open https://${RP}`)
    expect(passkeyBlocked({ ...at, protocol: 'http:' })).toMatch(/secure address/)
    expect(passkeyBlocked({ ...at, api: false })).toMatch(/browser can’t use passkeys/)
    expect(passkeyBlocked({ ...at, desktop: true })).toMatch(/use the PIN/)
  })

  it('says what to do next when the prompt fails', () => {
    expect(passkeyErrorText({ name: 'NotAllowedError' }, 'Face ID')).toBe('Face ID was cancelled. Try again, or use your PIN.')
    expect(passkeyErrorText({ name: 'NotAllowedError' }, 'passkey')).toBe('Passkey was cancelled. Try again, or use your PIN.')
    expect(passkeyErrorText({ name: 'InvalidStateError' }, 'Face ID', true)).toMatch(/already has a passkey/)
  })

  it('round-trips base64url', () => {
    const b = crypto.randomBytes(67)
    expect(toB64u(b)).toBe(b.toString('base64url'))
    expect(Buffer.from(fromB64u(b.toString('base64url')))).toEqual(b)
  })
})
