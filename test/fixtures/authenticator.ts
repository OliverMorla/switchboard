// A software platform authenticator for tests: a P-256 key that answers WebAuthn the way Face ID
// does (attestation "none", ES256, DER signatures over authenticatorData ‖ SHA-256(clientDataJSON)).
import crypto from 'node:crypto'

type C = number | string | Buffer | C[] | Map<C, C> | { [k: string]: C }

/** Just enough CBOR to build attestation objects and COSE keys. */
export function cbor(v: C): Buffer {
  const head = (major: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(major << 5) | n])
    if (n < 256) return Buffer.from([(major << 5) | 24, n])
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255])
    const b = Buffer.alloc(5)
    b[0] = (major << 5) | 26
    b.writeUInt32BE(n, 1)
    return b
  }
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v])
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)])
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v)
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])])
}

export const FLAGS = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 }
const b64u = (b: Buffer): string => b.toString('base64url')
const sha256 = (b: Buffer | string): Buffer => crypto.createHash('sha256').update(b).digest()

export interface Opts {
  rpId?: string
  origin?: string
  type?: string
  flags?: number
  counter?: number
  crossOrigin?: boolean
  challenge?: string
}

export class Authenticator {
  readonly id = crypto.randomBytes(16)
  readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  counter = 0

  constructor(
    readonly rpId: string,
    readonly origin: string
  ) {}

  get credentialId(): string {
    return b64u(this.id)
  }

  cose(): Map<C, C> {
    const jwk = this.keys.publicKey.export({ format: 'jwk' })
    return new Map<C, C>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')]
    ])
  }

  authData(o: Opts, attested?: Map<C, C>): Buffer {
    const head = Buffer.alloc(37)
    sha256(o.rpId ?? this.rpId).copy(head, 0)
    head[32] = (o.flags ?? FLAGS.UP | FLAGS.UV | FLAGS.BE | FLAGS.BS) | (attested ? FLAGS.AT : 0)
    head.writeUInt32BE(o.counter ?? this.counter, 33)
    if (!attested) return head
    const len = Buffer.alloc(2)
    len.writeUInt16BE(this.id.length)
    return Buffer.concat([head, Buffer.alloc(16), len, this.id, cbor(attested)])
  }

  clientData(challenge: string, type: string, o: Opts): Buffer {
    return Buffer.from(JSON.stringify({ type: o.type ?? type, challenge: o.challenge ?? challenge, origin: o.origin ?? this.origin, crossOrigin: o.crossOrigin ?? false }))
  }

  /** What `navigator.credentials.create()` hands back, as the page sends it. */
  create(challenge: string, o: Opts & { key?: Map<C, C> } = {}): { id: string; attestationObject: string; clientDataJSON: string } {
    const authData = this.authData(o, o.key ?? this.cose())
    return {
      id: this.credentialId,
      attestationObject: b64u(cbor({ fmt: 'none', attStmt: {}, authData })),
      clientDataJSON: b64u(this.clientData(challenge, 'webauthn.create', o))
    }
  }

  /** What `navigator.credentials.get()` hands back. The counter goes up unless `counter` says otherwise. */
  get(challenge: string, o: Opts & { userHandle?: string } = {}): { id: string; authenticatorData: string; clientDataJSON: string; signature: string; userHandle?: string } {
    if (o.counter === undefined && this.counter) this.counter++
    const ad = this.authData(o)
    const cd = this.clientData(challenge, 'webauthn.get', o)
    const signature = crypto.sign('sha256', Buffer.concat([ad, sha256(cd)]), { key: this.keys.privateKey, dsaEncoding: 'der' })
    return { id: this.credentialId, authenticatorData: b64u(ad), clientDataJSON: b64u(cd), signature: b64u(signature), userHandle: o.userHandle }
  }
}
