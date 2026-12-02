/**
 * Pairing a device by typing a PIN, like Chrome Remote Desktop: no code to scan. Only devices
 * signed in to the same Tailscale account as this computer may try, and wrong PINs lock out.
 */

/** Six to twelve digits: long enough that the lockout makes guessing hopeless. */
export const PAIR_PIN_RE = /^\d{6,12}$/

/** Who is asking, as Tailscale sees it. `login` is missing for tagged or unknown devices. */
export type Caller = { kind: 'local' } | { kind: 'tailnet'; login?: string }

/** Why this caller may not pair with the PIN, or null when it may. */
export function pairRefusal(caller: Caller, owner: string | undefined): string | null {
  if (caller.kind === 'local') return null
  if (!owner) return 'This computer can’t see who you are on Tailscale. Pair with the link from Settings → Devices instead.'
  if (!caller.login) return 'Only devices signed in to Tailscale with your account can pair with a PIN.'
  if (caller.login.toLowerCase() !== owner.toLowerCase()) return 'This computer belongs to another Tailscale account.'
  return null
}

/**
 * A pairing URL another hub may be asked about: on this tailnet (`*.<tailnet>.ts.net` or a 100.x
 * address), http or https, nothing else. Keeps "pair that machine" from fetching arbitrary URLs.
 */
export function onTailnet(url: string, selfDnsName: string | undefined): URL | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password) return null
  const host = u.hostname.toLowerCase()
  const suffix = selfDnsName?.toLowerCase().split('.').slice(1).join('.')
  if (suffix && suffix.endsWith('.ts.net') && host.endsWith(`.${suffix}`)) return u
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(host)
  if (m && Number(m[1]) >= 64 && Number(m[1]) <= 127) return u
  return null
}
