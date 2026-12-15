import crypto from 'node:crypto'

/**
 * Passkeys (WebAuthn) as a second way into a profile that has a PIN: Face ID or Touch ID on a
 * phone instead of typing the PIN. Pure, Node's crypto only, so tests run without the hub.
 *
 * What is checked follows WebAuthn Level 3, § 7.1 (registering) and § 7.2 (signing in):
 * the type, the hub's own one-use challenge, the exact origin, the RP ID's hash, the user-present
 * and user-verified flags, the signature (ES256 only, P-256, DER), and the signature counter.
 * Attestation isn't asked for or trusted: a passkey is added only by someone already signed in who
 * typed the profile's PIN just now, so who made the key is the PIN's question, not Apple's.
 */

/** ES256 (ECDSA with P-256 and SHA-256), the only one asked for. Apple, Google and Windows all make it. */
export const ES256 = -7

/** How long a challenge may be answered. Short, but long enough for a slow Face ID and a retry. */
export const CHALLENGE_MS = 2 * 60_000

/** One device's passkey, as the profile's record keeps it. */
export interface PasskeyRecord {
  /** The credential id, base64url. */
  id: string
  /** The public key, SPKI DER in base64url. */
  publicKey: string
  signCount: number
  /** The device it was added from, as its browser names itself ("iPhone"). */
  device: string
  addedAt: number
  usedAt?: number
  /** It may be copied to the person's other devices (iCloud Keychain, Google Password Manager). */
  synced?: boolean
  /** The sign-in chain it was added from (access.ts `Mark`): removing it signs that out too. */
  addedChain?: string
}

/** Why a passkey was refused. `message` is for the person; `reason` is for logs and tests. */
export class PasskeyError extends Error {
  constructor(
    readonly reason: string,
    message = 'That passkey didn’t work. Try again, or use your PIN.'
  ) {
    super(message)
  }
}
const refuse = (reason: string, message?: string): never => {
  throw new PasskeyError(reason, message)
}

export const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

/** base64url text to bytes, or null when it isn't (strict: only the URL-safe alphabet, no padding). */
export function fromB64u(s: unknown, max = 64 * 1024): Buffer | null {
  if (typeof s !== 'string' || !s || s.length > max || !/^[A-Za-z0-9_-]+$/.test(s)) return null
  return Buffer.from(s, 'base64url')
}

// ── Challenges ───────────────────────────────────────────────────────────────

export type Purpose = 'get' | 'create'
interface Challenge {
  value: string
  purpose: Purpose
  personId: string
  until: number
}

/**
 * The hub's challenges, one per connection at most: asking again replaces the last one, and
 * answering uses it up whatever the outcome. A challenge from one connection is worthless on another.
 */
export class Challenges<Conn extends object = object> {
  private byConn = new WeakMap<Conn, Challenge>()

  constructor(
    private ttl = CHALLENGE_MS,
    private now = (): number => Date.now()
  ) {}

  issue(conn: Conn, purpose: Purpose, personId: string): { challenge: string; until: number } {
    const value = b64u(crypto.randomBytes(32))
    const until = this.now() + this.ttl
    this.byConn.set(conn, { value, purpose, personId, until })
    return { challenge: value, until }
  }

  /** The challenge this connection holds for `purpose` and `personId`, used up; refuses otherwise. */
  take(conn: Conn, purpose: Purpose, personId: string): string {
    const c = this.byConn.get(conn)
    this.byConn.delete(conn)
    if (!c || c.purpose !== purpose || c.personId !== personId) return refuse('no-challenge', 'That took too long. Try again.')
    if (c.until <= this.now()) return refuse('expired', 'That took too long. Try again.')
    return c.value
  }

  drop(conn: Conn): void {
    this.byConn.delete(conn)
  }
}

// ── CBOR (only what authenticator data and attestation objects use) ──────────

type Cbor = number | bigint | string | Buffer | boolean | null | undefined | Cbor[] | Map<Cbor, Cbor>

/** Decodes one CBOR item at `at`; returns it and where it ends. Refuses anything odd or too deep. */
export function cborDecode(buf: Buffer, at = 0, depth = 0): { value: Cbor; end: number } {
  if (depth > 8) refuse('cbor-depth')
  const need = (n: number): void => {
    if (at + n > buf.length) refuse('cbor-short')
  }
  need(1)
  const head = buf[at++]!
  const major = head >> 5
  const info = head & 31
  if (info > 27) return refuse('cbor-indefinite')
  const size = info < 24 ? 0 : 2 ** (info - 24)
  need(size)
  let len = info
  if (size === 1) len = buf[at]!
  else if (size === 2) len = buf.readUInt16BE(at)
  else if (size === 4) len = buf.readUInt32BE(at)
  else if (size === 8) {
    const big = buf.readBigUInt64BE(at)
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) refuse('cbor-big')
    len = Number(big)
  }
  at += size
  switch (major) {
    case 0:
      return { value: len, end: at }
    case 1:
      return { value: -1 - len, end: at }
    case 2:
      need(len)
      return { value: buf.subarray(at, at + len), end: at + len }
    case 3:
      need(len)
      return { value: buf.subarray(at, at + len).toString('utf8'), end: at + len }
    case 4: {
      if (len > 64) refuse('cbor-long')
      const out: Cbor[] = []
      for (let i = 0; i < len; i++) {
        const r = cborDecode(buf, at, depth + 1)
        out.push(r.value)
        at = r.end
      }
      return { value: out, end: at }
    }
    case 5: {
      if (len > 64) refuse('cbor-long')
      const out = new Map<Cbor, Cbor>()
      for (let i = 0; i < len; i++) {
        const k = cborDecode(buf, at, depth + 1)
        const v = cborDecode(buf, k.end, depth + 1)
        if (out.has(k.value)) refuse('cbor-duplicate-key')
        out.set(k.value, v.value)
        at = v.end
      }
      return { value: out, end: at }
    }
    case 7:
      if (info === 20) return { value: false, end: at }
      if (info === 21) return { value: true, end: at }
      if (info === 22) return { value: null, end: at }
      return refuse('cbor-simple')
    default:
      return refuse('cbor-tag')
  }
}

// ── Authenticator data ───────────────────────────────────────────────────────

export const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 } as const

export interface AuthData {
  rpIdHash: Buffer
  flags: number
  signCount: number
  credential?: { id: Buffer; key: Map<Cbor, Cbor> }
}

export function parseAuthData(buf: Buffer): AuthData {
  if (buf.length < 37) refuse('authdata-short')
  const flags = buf[32]!
  const out: AuthData = { rpIdHash: buf.subarray(0, 32), flags, signCount: buf.readUInt32BE(33) }
  let at = 37
  if (flags & FLAG.AT) {
    if (buf.length < at + 18) refuse('authdata-short')
    at += 16 // AAGUID: not used, attestation isn't trusted
    const n = buf.readUInt16BE(at)
    at += 2
    if (n > 1023) refuse('credential-id-long')
    if (n === 0) refuse('credential-id-empty')
    if (buf.length < at + n) refuse('authdata-short')
    const id = buf.subarray(at, at + n)
    at += n
    const key = cborDecode(buf, at)
    if (!(key.value instanceof Map)) refuse('cose-not-map')
    out.credential = { id, key: key.value as Map<Cbor, Cbor> }
    at = key.end
  }
  if (flags & FLAG.ED) at = cborDecode(buf, at).end
  if (at !== buf.length) refuse('authdata-trailing')
  return out
}

/** A COSE EC2 P-256 key for ES256 as a Node public key; refuses any other kind. */
export function coseToKey(cose: Map<Cbor, Cbor>): crypto.KeyObject {
  const kty = cose.get(1)
  const alg = cose.get(3)
  const crv = cose.get(-1)
  const x = cose.get(-2)
  const y = cose.get(-3)
  if (kty !== 2 || alg !== ES256 || crv !== 1) return refuse('unsupported-key', 'This device made a kind of passkey Switchboard doesn’t take. Use your PIN.')
  if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) return refuse('bad-key')
  try {
    return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) }, format: 'jwk' })
  } catch {
    return refuse('bad-key')
  }
}

// ── The two ceremonies ───────────────────────────────────────────────────────

/** What the hub expects: its own challenge, its exact origin (scheme, host, port) and RP ID. */
export interface Expected {
  challenge: string
  origin: string
  rpId: string
}

function checkClientData(raw: Buffer, type: 'webauthn.create' | 'webauthn.get', exp: Expected): void {
  let c: Record<string, unknown>
  try {
    // A byte-order mark would be stripped by UTF-8 decode; JSON.parse would choke on it otherwise.
    c = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    return refuse('clientdata-json')
  }
  if (!c || typeof c !== 'object') refuse('clientdata-json')
  // The challenge first: anything after it was made for this very sign-in, so it's a real try.
  if (typeof c.challenge !== 'string' || c.challenge !== exp.challenge) refuse('wrong-challenge')
  if (c.type !== type) refuse('wrong-type')
  if (c.origin !== exp.origin) refuse('wrong-origin')
  // Never inside someone else's frame: crossOrigin must be absent or exactly false.
  if ((c.crossOrigin !== undefined && c.crossOrigin !== false) || c.topOrigin !== undefined) refuse('cross-origin')
}

const rpHash = (rpId: string): Buffer => crypto.createHash('sha256').update(rpId, 'utf8').digest()

function checkFlags(a: AuthData, rpId: string): void {
  if (!crypto.timingSafeEqual(a.rpIdHash, rpHash(rpId))) refuse('wrong-rp')
  if (!(a.flags & FLAG.UP)) refuse('not-present')
  if (!(a.flags & FLAG.UV)) refuse('not-verified', 'This device didn’t check it was you (Face ID, Touch ID or its passcode). Use your PIN.')
  if (!(a.flags & FLAG.BE) && a.flags & FLAG.BS) refuse('backup-flags')
}

export interface RegistrationResponse {
  id: unknown
  attestationObject: unknown
  clientDataJSON: unknown
}

/** § 7.1, with attestation "none": the new passkey's record, without `device` and dates. */
export function verifyRegistration(r: RegistrationResponse, exp: Expected): Pick<PasskeyRecord, 'id' | 'publicKey' | 'signCount' | 'synced'> {
  const att = fromB64u(r.attestationObject)
  const cdj = fromB64u(r.clientDataJSON)
  if (!att || !cdj) return refuse('missing')
  checkClientData(cdj, 'webauthn.create', exp)
  const obj = cborDecode(att)
  if (obj.end !== att.length || !(obj.value instanceof Map)) refuse('attestation-object')
  const m = obj.value as Map<Cbor, Cbor>
  const authData = m.get('authData')
  if (!Buffer.isBuffer(authData) || typeof m.get('fmt') !== 'string') return refuse('attestation-object')
  const a = parseAuthData(authData)
  checkFlags(a, exp.rpId)
  if (!a.credential) return refuse('no-credential')
  if (typeof r.id !== 'string' || r.id !== b64u(a.credential.id)) refuse('id-mismatch')
  const key = coseToKey(a.credential.key)
  return {
    id: b64u(a.credential.id),
    publicKey: b64u(key.export({ format: 'der', type: 'spki' })),
    signCount: a.signCount,
    synced: !!(a.flags & FLAG.BE)
  }
}

export interface AssertionResponse {
  id: unknown
  authenticatorData: unknown
  clientDataJSON: unknown
  signature: unknown
  userHandle?: unknown
}

/**
 * § 7.2 for a passkey the hub already found by `id` in the profile being signed in to. Returns
 * the new signature counter. A counter that doesn't go up (when either side has one) is refused:
 * the key may have been copied.
 */
export function verifyAssertion(r: AssertionResponse, exp: Expected, stored: Pick<PasskeyRecord, 'publicKey' | 'signCount'>, userHandle?: string): { signCount: number } {
  const ad = fromB64u(r.authenticatorData)
  const cdj = fromB64u(r.clientDataJSON)
  const sig = fromB64u(r.signature, 512)
  if (!ad || !cdj || !sig) return refuse('missing')
  checkClientData(cdj, 'webauthn.get', exp)
  if (r.userHandle !== undefined && r.userHandle !== null && r.userHandle !== '' && r.userHandle !== userHandle) refuse('wrong-user')
  const a = parseAuthData(ad)
  checkFlags(a, exp.rpId)
  if (a.credential) refuse('unexpected-credential')
  const key = crypto.createPublicKey({ key: Buffer.from(stored.publicKey, 'base64url'), format: 'der', type: 'spki' })
  const hash = crypto.createHash('sha256').update(cdj).digest()
  let ok = false
  try {
    ok = crypto.verify('sha256', Buffer.concat([ad, hash]), { key, dsaEncoding: 'der' }, sig)
  } catch {
    ok = false
  }
  if (!ok) refuse('bad-signature')
  if ((a.signCount !== 0 || stored.signCount !== 0) && a.signCount <= stored.signCount) refuse('counter', 'This passkey looks copied, so it was refused. Use your PIN, and remove it in Settings → Profiles if you don’t know why.')
  return { signCount: a.signCount }
}

/** The RP ID and origin passkeys use: only the hub's own Tailscale HTTPS address. */
export function relyingParty(url: string | undefined): { rpId: string; origin: string } | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !u.hostname.includes('.')) return undefined
    return { rpId: u.hostname.toLowerCase(), origin: u.origin }
  } catch {
    return undefined
  }
}

/** A device name fit for Settings: printable, short. */
export const deviceLabel = (v: unknown): string => (typeof v === 'string' ? v.replace(/[^\p{L}\p{N} ._()+-]/gu, '').trim().slice(0, 40) : '') || 'This device'
