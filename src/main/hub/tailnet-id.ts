/**
 * Who is calling the hub, as Tailscale sees it. Pure (Tailscale's `whois` is passed in), so tests
 * run anywhere.
 *
 * - Called directly over the tailnet (Direct mode): ask `whois` about the address.
 * - Through `tailscale serve` (Serve mode) the connection comes from loopback. Serve deletes any
 *   `Tailscale-User-*` header the caller wrote, adds its own (none for tagged machines), and sets
 *   `X-Forwarded-For` to the caller's tailnet address. So a serve request has exactly one tailnet
 *   address there; `whois` on it must agree with the header, and names tagged machines.
 * - From loopback with neither: this computer.
 *
 * Accepted limit: another program on this computer can connect to loopback and write both headers.
 * It already runs as the user, with the hub's files in reach, so nothing here treats the header as
 * stronger than the pairing token or the PIN.
 */

export interface WhoisInfo {
  /** The Tailscale account (`you@example.com`); missing for tagged machines. */
  login?: string
  /** ACL tags: a tagged machine belongs to the tailnet, not to a person. */
  tags?: string[]
  /** The machine's tailnet name, without the trailing dot. */
  node?: string
}

export type TailnetCaller =
  | { kind: 'local' }
  | {
      kind: 'tailnet'
      /** The caller's account, only when Tailscale vouches for it (and it isn't a tagged machine). */
      login?: string
      tags?: string[]
      node?: string
      ip?: string
      /** Why the account couldn't be trusted, when it couldn't. */
      doubt?: string
    }

/** The name a request reached this machine at, from its Host header (`pc.tailnet.ts.net:5020`, `[fd7a::1]:80`): lower case, no port. */
export function hostnameOf(host: string | undefined): string | undefined {
  if (!host) return undefined
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '').toLowerCase() || undefined
  } catch {
    return undefined
  }
}

/** A Tailscale address: 100.64.0.0/10 or fd7a:115c:a1e0::/48. */
export function isTailnetAddress(addr: string): boolean {
  const a = addr.replace(/^::ffff:/i, '').trim()
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a)
  if (m) {
    const n = m.slice(1).map(Number)
    return n.every((x) => x <= 255) && n[0] === 100 && n[1]! >= 64 && n[1]! <= 127
  }
  return /^fd7a:115c:a1e0:/i.test(a)
}

export const isLoopback = (addr: string): boolean => {
  const a = addr.replace(/^::ffff:/i, '')
  return a === '127.0.0.1' || a === '::1'
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? (v.length === 1 ? v[0] : undefined) : v)

export async function identify(
  req: { remoteAddress?: string; headers: Record<string, string | string[] | undefined> },
  whois: (ip: string) => Promise<WhoisInfo | undefined>
): Promise<TailnetCaller> {
  const addr = (req.remoteAddress ?? '').replace(/^::ffff:/i, '')
  const headerLogin = one(req.headers['tailscale-user-login'])?.slice(0, 120) || undefined
  const xff = one(req.headers['x-forwarded-for'])
  if (!isLoopback(addr)) {
    const w = await whois(addr)
    return tailnet(addr, w)
  }
  if (!headerLogin && xff === undefined) return { kind: 'local' }
  // Serve sets exactly one address, the caller's own on the tailnet.
  const ip = xff?.trim()
  if (!ip || ip.includes(',') || !isTailnetAddress(ip)) return { kind: 'tailnet', doubt: 'It didn’t come through Tailscale Serve.' }
  const w = await whois(ip)
  if (!w) return { kind: 'tailnet', ip, login: headerLogin, doubt: headerLogin ? undefined : 'Tailscale doesn’t know that address.' }
  const t = tailnet(ip, w)
  if (headerLogin && t.kind === 'tailnet' && t.login && t.login.toLowerCase() !== headerLogin.toLowerCase()) return { kind: 'tailnet', ip, node: w.node, doubt: 'The account Tailscale names doesn’t match the request.' }
  if (headerLogin && t.kind === 'tailnet' && !t.login && !t.tags) return { ...t, login: headerLogin }
  return t
}

function tailnet(ip: string, w: WhoisInfo | undefined): TailnetCaller {
  if (!w) return { kind: 'tailnet', ip, doubt: 'Tailscale doesn’t know that address.' }
  if (w.tags?.length) return { kind: 'tailnet', ip, tags: w.tags, node: w.node, doubt: 'It’s a tagged machine, which isn’t anyone’s own.' }
  return { kind: 'tailnet', ip, login: w.login, node: w.node }
}

/** Parse `tailscale whois --json <ip>`. Tagged machines show the placeholder user `tagged-devices`. */
export function parseWhois(json: unknown): WhoisInfo | undefined {
  const j = json && typeof json === 'object' ? (json as Record<string, Record<string, unknown> | undefined>) : undefined
  if (!j) return undefined
  const node = j.Node ?? {}
  let tags = Array.isArray(node.Tags) ? node.Tags.filter((t): t is string => typeof t === 'string') : []
  let login = typeof j.UserProfile?.LoginName === 'string' && j.UserProfile.LoginName ? j.UserProfile.LoginName : undefined
  // Tagged, even when the tags themselves weren't sent.
  if (login === 'tagged-devices') (login = undefined), (tags = tags.length ? tags : ['tagged-devices'])
  const name = typeof node.Name === 'string' ? node.Name.replace(/\.$/, '') : undefined
  if (!login && !tags.length && !name) return undefined
  return { ...(tags.length ? { tags } : login ? { login } : {}), ...(name ? { node: name } : {}) }
}

/**
 * Whether a caller is one of the owner's own devices: signed in to Tailscale with the owner's
 * account, vouched for by Tailscale, not tagged. Null when it is, else why not.
 */
export function ownDeviceRefusal(c: TailnetCaller, owner: string | undefined): string | null {
  if (c.kind === 'local') return 'Send from another computer, not this one.'
  if (!owner) return 'This computer can’t see its own Tailscale account right now.'
  if (c.doubt) return c.doubt
  if (!c.login) return 'Only your own devices (signed in to Tailscale with your account) can send here.'
  if (c.login.toLowerCase() !== owner.toLowerCase()) return 'This computer belongs to another Tailscale account.'
  return null
}

/**
 * Let in like Parsec lets in your own account: no PIN to pair, no prompt on this computer before it
 * sees the screen. Only one of the owner's own devices over the tailnet (ownDeviceRefusal), and only
 * while the owner leaves "Let my own devices in without asking" on.
 */
export const trustedOwnDevice = (c: TailnetCaller, owner: string | undefined, allowed: boolean): c is Extract<TailnetCaller, { kind: 'tailnet' }> & { login: string } =>
  allowed && c.kind === 'tailnet' && ownDeviceRefusal(c, owner) === null
