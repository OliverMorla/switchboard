/**
 * What `tailscale status --json` says about the tailnet's health, in plain words: this computer's
 * key, updates, Tailscale's own warnings, and for each peer how traffic gets there (straight, or
 * relayed through a DERP server, which is slower for screens and games). Pure: no CLI, no hub.
 */

import type { PeerHealth, PeerPath, TailnetWarning, TailnetWarningLevel } from '../../shared/protocol'

export type { PeerHealth, PeerPath, TailnetWarning, TailnetWarningLevel }

const DAY = 86_400_000
/** Warn this long before a key expires. */
export const KEY_WARN_DAYS = 14

const ADMIN_MACHINES = 'https://login.tailscale.com/admin/machines'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  // Go's zero time (0001-01-01) means "none".
  return Number.isFinite(t) && t > 0 ? t : undefined
}

/** "in 3 days", "tomorrow", "today". */
export function inDays(ms: number): string {
  const d = Math.round(ms / DAY)
  return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`
}

/** How traffic reaches this peer, from its `CurAddr`, `PeerRelay`, `Relay` and `Active`. */
export function peerPath(p: Json): PeerPath | undefined {
  if (p.Online === false) return undefined
  if (str(p.CurAddr)) return { via: 'direct' }
  if (str(p.PeerRelay)) return { via: 'peer-relay' }
  // Without recent traffic Tailscale hasn't picked a path, and `Relay` is only its home DERP.
  if (p.Active !== true) return { via: 'idle' }
  return { via: 'relay', region: str(p.Relay) }
}

export function peerHealth(p: Json): PeerHealth {
  const out: PeerHealth = {}
  const path = peerPath(p)
  if (path) out.path = path
  const exp = time(p.KeyExpiry)
  if (exp) out.keyExpiry = exp
  if (p.Expired === true) out.expired = true
  if (p.TaildropTarget === 1) out.taildrop = true
  if (p.ExitNodeOption === true || p.ExitNode === true) out.exitNode = { active: p.ExitNode === true }
  const tags = Array.isArray(p.Tags) ? p.Tags.filter((t): t is string => typeof t === 'string') : []
  if (tags.length) out.tags = tags
  if (Array.isArray(p.sshHostKeys) && p.sshHostKeys.length) out.tailscaleSsh = true
  return out
}

/** A peer's name as the Machines list shows it, for warnings that name it. */
const peerName = (p: Json): string => str(p.DNSName)?.split('.')[0] || str(p.HostName) || 'A machine'

/**
 * Warnings about the tailnet as this computer sees it, worst first. `status` is the parsed
 * `tailscale status --json` of a running Tailscale (the not-running states are `stateProblem`'s).
 */
export function tailnetWarnings(status: unknown, now = Date.now()): TailnetWarning[] {
  const s = obj(status)
  const self = obj(s.Self)
  const out: TailnetWarning[] = []

  const exp = time(self.KeyExpiry)
  if (self.Expired === true || (exp && exp <= now)) {
    out.push({ id: 'key-expired', level: 'error', text: 'This computer’s Tailscale key has expired, so your other devices can’t reach it. Sign in to Tailscale again.', actionUrl: ADMIN_MACHINES, actionLabel: 'Admin console' })
  } else if (exp && exp - now < KEY_WARN_DAYS * DAY) {
    out.push({
      id: 'key-expiring',
      level: 'warn',
      text: `This computer’s Tailscale key expires ${inDays(exp - now)}. Turn off key expiry for it, or sign in again, so it stays reachable while you’re away.`,
      actionUrl: ADMIN_MACHINES,
      actionLabel: 'Admin console'
    })
  }

  for (const p of Object.values(obj(s.Peer)).map(obj)) {
    if (Array.isArray(p.Tags) && p.Tags.length) continue
    const pexp = time(p.KeyExpiry)
    const name = peerName(p)
    if (p.Expired === true || (pexp && pexp <= now)) {
      out.push({ id: `peer-key-expired:${name}`, level: 'warn', text: `${name}’s Tailscale key has expired: sign in to Tailscale on it again.`, actionUrl: ADMIN_MACHINES, actionLabel: 'Admin console' })
    } else if (pexp && pexp - now < KEY_WARN_DAYS * DAY) {
      out.push({ id: `peer-key-expiring:${name}`, level: 'warn', text: `${name}’s Tailscale key expires ${inDays(pexp - now)}.`, actionUrl: ADMIN_MACHINES, actionLabel: 'Admin console' })
    }
  }

  // Tailscale's own words for what's wrong (no DNS, can't reach the coordination server…).
  const health = Array.isArray(s.Health) ? s.Health.filter((h): h is string => typeof h === 'string' && !!h.trim()) : []
  // A machine that routes for others (exit node, subnet router) shouldn't take routes back: expected.
  const router = Array.isArray(self.PrimaryRoutes) && self.PrimaryRoutes.length > 0
  for (const h of health.slice(0, 4)) {
    if (/advertising routes but --accept-routes is false/i.test(h)) {
      if (!router)
        out.push({ id: 'accept-routes', level: 'info', text: 'Some of your machines share a network (like your home network) through Tailscale, and this computer doesn’t use it. Turn on “Use Tailscale subnets” in Tailscale here to reach it while you’re away; leave it off while you’re at home.' })
      continue
    }
    out.push({ id: `health:${h.slice(0, 60)}`, level: 'warn', text: `Tailscale says: ${h.trim().slice(0, 300)}` })
  }

  if (s.TUN === false) {
    out.push({
      id: 'userspace',
      level: 'warn',
      text: 'Tailscale runs in userspace networking mode here, where other tailnet devices can reach Switchboard as if they were this computer. Run Tailscale with its network adapter (TUN) instead.'
    })
  }

  const tailnet = obj(s.CurrentTailnet)
  if (tailnet.MagicDNSEnabled === false) {
    out.push({ id: 'magicdns', level: 'warn', text: 'MagicDNS is off for your tailnet, so your machines can’t be reached by name. Turn it on in the DNS page of the admin console.', actionUrl: 'https://login.tailscale.com/admin/dns', actionLabel: 'DNS settings' })
  }

  const v = obj(s.ClientVersion)
  if (v.RunningLatest === false) {
    const latest = str(v.LatestVersion)
    out.push({
      id: `update:${latest ?? '?'}`,
      level: 'info',
      text: latest ? `Tailscale ${latest} is out; this computer has ${String(s.Version ?? '').split('-')[0] || 'an older one'}.` : 'A newer Tailscale is out for this computer.',
      actionUrl: 'https://tailscale.com/download',
      actionLabel: 'Download'
    })
  }

  const rank: Record<TailnetWarningLevel, number> = { error: 0, warn: 1, info: 2 }
  return out.sort((a, b) => rank[a.level] - rank[b.level])
}

/** "Direct", "Relayed via dfw", or nothing worth saying. */
export function pathLabel(p: PeerPath | undefined): string | undefined {
  if (!p) return undefined
  if (p.via === 'direct') return 'Direct'
  if (p.via === 'peer-relay') return 'Through a peer relay'
  if (p.via === 'relay') return p.region ? `Relayed via ${p.region}` : 'Relayed'
  return undefined
}
