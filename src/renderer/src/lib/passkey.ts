import type { PasskeyAssertion, PasskeyOptions } from '@shared/protocol'

/**
 * Face ID, Touch ID and other passkeys in the browser (WebAuthn). The hub makes every challenge
 * and checks every answer (src/main/hub/passkeys.ts); this only asks the device and passes it on.
 *
 * Safari opens Face ID only straight from a tap, and the tap doesn't carry over a WebSocket, so
 * the challenge is fetched before the tap and `navigator.credentials` is called inside it.
 */

/** What to call it on this device: the system's own word where the browser lets us tell. */
export function passkeyName(ua: string, longSide: number): string {
  if (/iPhone|iPod/.test(ua)) return longSide >= 812 ? 'Face ID' : 'Touch ID' // every iPhone since the X; SE and 8 have Touch ID
  if (/Windows/.test(ua)) return 'Windows Hello'
  // iPads, Macs and Android phones come with either, or neither: say what it is.
  return 'passkey'
}

export const thisPasskeyName = (): string => passkeyName(navigator.userAgent, Math.max(screen.width, screen.height))

/** "Face ID", "Passkey": for the start of a sentence. */
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** Why passkeys can't be used on this page, in words that say what to do; null when they can. */
export function passkeyBlocked(o: { rp?: string; protocol: string; hostname: string; api: boolean; desktop: boolean }): string | null {
  if (o.desktop) return 'Passkeys are for your phone and other devices. On this computer, use the PIN.'
  if (!o.rp) return 'Face ID needs Switchboard’s secure Tailscale address. Turn on Tailscale HTTPS in Settings → Devices on the computer.'
  if (o.protocol !== 'https:' || o.hostname.toLowerCase() !== o.rp) return `Face ID works only at Switchboard’s secure address. Open https://${o.rp} on this device.`
  if (!o.api) return 'This browser can’t use passkeys. Use your PIN.'
  return null
}

export const passkeyBlockedHere = (rp: string | undefined, desktop: boolean): string | null =>
  passkeyBlocked({ rp, protocol: location.protocol, hostname: location.hostname, api: !!window.isSecureContext && typeof window.PublicKeyCredential === 'function', desktop })

let platform: Promise<boolean> | undefined
/** Whether this device has Face ID, Touch ID or a screen lock that passkeys can use. */
export function hasPlatformAuthenticator(): Promise<boolean> {
  platform ??= (async () => {
    try {
      return typeof PublicKeyCredential === 'function' && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
    } catch {
      return false
    }
  })()
  return platform
}

export function toB64u(b: ArrayBuffer | Uint8Array): string {
  const bytes = b instanceof Uint8Array ? b : new Uint8Array(b)
  let s = ''
  for (const x of bytes) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromB64u(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** What went wrong with the device's prompt, said so the next step is clear. */
export function passkeyErrorText(e: unknown, what: string, adding = false): string {
  const name = capital(what)
  const n = (e as { name?: string })?.name
  if (n === 'NotAllowedError' || n === 'AbortError') return adding ? `${name} was cancelled. Try again when you’re ready.` : `${name} was cancelled. Try again, or use your PIN.`
  if (n === 'InvalidStateError') return adding ? `This device already has a passkey for this profile. Remove it below first, or keep using it.` : `This device’s passkey can’t be used. Use your PIN.`
  if (n === 'SecurityError') return 'Passkeys don’t work at this address. Open Switchboard at its Tailscale HTTPS address.'
  if (n === 'NotSupportedError') return 'This device can’t make a passkey Switchboard takes. Use your PIN.'
  return adding ? `${name} didn’t work. Try again.` : `${name} didn’t work. Try again, or use your PIN.`
}

/** Face ID for signing in. Call it straight from a tap. */
export async function getAssertion(o: PasskeyOptions): Promise<PasskeyAssertion> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: fromB64u(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: 'required',
      allowCredentials: o.credentials.map((id) => ({ type: 'public-key' as const, id: fromB64u(id) }))
    }
  })) as PublicKeyCredential | null
  if (!cred) throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' })
  const r = cred.response as AuthenticatorAssertionResponse
  return {
    id: cred.id,
    authenticatorData: toB64u(r.authenticatorData),
    clientDataJSON: toB64u(r.clientDataJSON),
    signature: toB64u(r.signature),
    userHandle: r.userHandle ? toB64u(r.userHandle) : undefined
  }
}

/** Face ID for adding a passkey on this device. Call it straight from a tap. */
export async function createCredential(o: PasskeyOptions): Promise<{ id: string; attestationObject: string; clientDataJSON: string }> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { id: o.rpId, name: o.rpName ?? 'Switchboard' },
      user: { id: fromB64u(o.user!.id), name: o.user!.name, displayName: o.user!.displayName },
      challenge: fromB64u(o.challenge),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      timeout: o.timeout,
      attestation: 'none',
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
      excludeCredentials: o.credentials.map((id) => ({ type: 'public-key' as const, id: fromB64u(id) }))
    }
  })) as PublicKeyCredential | null
  if (!cred) throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' })
  const r = cred.response as AuthenticatorAttestationResponse
  return { id: cred.id, attestationObject: toB64u(r.attestationObject), clientDataJSON: toB64u(r.clientDataJSON) }
}
