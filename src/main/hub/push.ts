import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Web Push (RFC 8030) with message encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292), on
 * Node's own crypto. Notifications go from the hub to the phone's push service (Apple's or
 * Google's), encrypted so only that phone can read them.
 */

const b64u = (b: Buffer | Uint8Array): string => Buffer.from(b).toString('base64url')
const unb64u = (s: string): Buffer => Buffer.from(s, 'base64url')

export interface Vapid {
  /** Uncompressed P-256 public key (65 bytes), base64url: the browser's `applicationServerKey`. */
  publicKey: string
  /** Private scalar (32 bytes), base64url. */
  privateKey: string
}

export function newVapid(): Vapid {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) }
}

function privateKeyObject(v: Vapid): crypto.KeyObject {
  const pub = unb64u(v.publicKey)
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: v.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk'
  })
}

/**
 * The `Authorization` header for one push service. Apple rejects a subject that isn't a routable
 * `https:` or `mailto:` address, and an expiry more than a day out.
 */
export function vapidHeader(endpoint: string, v: Vapid, subject: string, now = Date.now()): string {
  const head = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })))
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: privateKeyObject(v), dsaEncoding: 'ieee-p1363' })
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.publicKey}`
}

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number): Buffer => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len))

/** Encrypt one message for a subscription (RFC 8291): a single aes128gcm record. */
export function encrypt(payload: Buffer, p256dh: string, auth: string, o: { salt?: Buffer; ecdh?: crypto.ECDH } = {}): Buffer {
  const as = o.ecdh ?? crypto.createECDH('prime256v1')
  if (!o.ecdh) as.generateKeys()
  const asPub = as.getPublicKey()
  const uaPub = unb64u(p256dh)
  const secret = as.computeSecret(uaPub)
  const ikm = hkdf(unb64u(auth), secret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32)
  const salt = o.salt ?? crypto.randomBytes(16)
  const key = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12)
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce)
  // The last (only) record ends with the 0x02 delimiter.
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const rs = Buffer.alloc(4)
  rs.writeUInt32BE(4096)
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, body])
}

export interface PushSub {
  id: string
  personId: string
  /** "iPhone", "Android phone"… as the device said. */
  device: string
  endpoint: string
  p256dh: string
  auth: string
  at: number
  /** The sign-in it was made under (access.ts): removing a passkey or changing the PIN can drop it with that sign-in. */
  chain?: string
  passkey?: string
}

/** What the service worker gets. */
export interface PushMessage {
  title: string
  body: string
  /** Replaces an earlier notification with the same tag (one per line). */
  tag?: string
  /** Opened when the notification is tapped (`./#line=…`). */
  url?: string
  /** An approval: Allow/Deny where the phone shows buttons; `token` answers it once. */
  approval?: { id: string; token: string }
  /** Lines that ask this person something, for the number on the app's icon. */
  badge?: number
}

interface Stored {
  vapid: Vapid
  subs: PushSub[]
}

/** Keys and subscriptions, in `push.json` next to the hub's other data. */
export class Push {
  private data: Stored
  private file: string

  constructor(
    dir: string,
    private subject: string,
    private post: (url: string, init: { method: string; headers: Record<string, string>; body: Buffer }) => Promise<{ status: number }> = (url, init) =>
      fetch(url, { ...init, body: new Uint8Array(init.body), signal: AbortSignal.timeout(15_000) })
  ) {
    this.file = path.join(dir, 'push.json')
    let d: Partial<Stored> = {}
    try {
      d = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch {
      /* first run */
    }
    this.data = { vapid: d.vapid?.publicKey && d.vapid.privateKey ? d.vapid : newVapid(), subs: Array.isArray(d.subs) ? d.subs : [] }
    if (!d.vapid) this.save()
  }

  get publicKey(): string {
    return this.data.vapid.publicKey
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 })
  }

  list(personId: string): PushSub[] {
    return this.data.subs.filter((s) => s.personId === personId)
  }

  /** A device's subscription (the same endpoint subscribing again replaces the old one). */
  add(personId: string, device: string, sub: { endpoint: string; p256dh: string; auth: string }, mark: { chain?: string; passkey?: string } = {}): PushSub {
    const url = new URL(sub.endpoint)
    if (url.protocol !== 'https:') throw new Error('A push endpoint must be https.')
    if (unb64u(sub.p256dh).length !== 65 || unb64u(sub.auth).length !== 16) throw new Error('That subscription’s keys aren’t valid.')
    const old = this.data.subs.find((s) => s.endpoint === sub.endpoint && s.personId === personId)
    this.data.subs = this.data.subs.filter((s) => s.endpoint !== sub.endpoint)
    const s: PushSub = {
      id: old?.id ?? crypto.randomBytes(6).toString('hex'),
      personId,
      device: device.slice(0, 60),
      ...sub,
      at: old?.at ?? Date.now(),
      ...(mark.chain ? { chain: mark.chain } : {}),
      ...(mark.passkey ? { passkey: mark.passkey } : {})
    }
    this.data.subs.push(s)
    this.save()
    return s
  }

  /** Forget one person's subscriptions that `which` picks; how many went. */
  drop(personId: string, which: (s: PushSub) => boolean): number {
    const n = this.data.subs.length
    this.data.subs = this.data.subs.filter((s) => !(s.personId === personId && which(s)))
    if (this.data.subs.length !== n) this.save()
    return n - this.data.subs.length
  }

  /** Forget every device. */
  clear(): void {
    this.data.subs = []
    this.save()
  }

  remove(personId: string, idOrEndpoint: string): boolean {
    const n = this.data.subs.length
    this.data.subs = this.data.subs.filter((s) => !(s.personId === personId && (s.id === idOrEndpoint || s.endpoint === idOrEndpoint)))
    if (this.data.subs.length === n) return false
    this.save()
    return true
  }

  /** Send to every device of one person; devices the push service no longer knows are dropped. */
  async send(personId: string, msg: PushMessage, urgent = false): Promise<number> {
    const subs = this.list(personId)
    const body = Buffer.from(JSON.stringify(msg))
    let sent = 0
    await Promise.all(
      subs.map(async (s) => {
        try {
          const r = await this.post(s.endpoint, {
            method: 'POST',
            headers: {
              Authorization: vapidHeader(s.endpoint, this.data.vapid, this.subject),
              'Content-Encoding': 'aes128gcm',
              'Content-Type': 'application/octet-stream',
              TTL: urgent ? '600' : '86400',
              Urgency: urgent ? 'high' : 'normal',
              ...(msg.tag ? { Topic: crypto.createHash('sha1').update(msg.tag).digest('base64url').slice(0, 32) } : {})
            },
            body: encrypt(body, s.p256dh, s.auth)
          })
          if (r.status === 404 || r.status === 410) this.remove(personId, s.id)
          else if (r.status >= 200 && r.status < 300) sent++
        } catch {
          /* offline: the next one may get through */
        }
      })
    )
    return sent
  }
}
