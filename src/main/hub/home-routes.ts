import { VIRTUAL } from './lan'

/**
 * Home-aware "Use Tailscale subnets" (accept-routes). A machine that travels wants your home
 * network's routes while it's away (to reach 192.168.0.x at home) and must not use them at home:
 * Windows then sends even the local network, the gateway included, into Tailscale, and its direct
 * paths to your other machines fall back to a relay (measured on the laptop, 2026-12-17; macOS
 * keeps the local network). So: off where this computer is on one of the networks your routers
 * share, on elsewhere. Routers are left alone. Pure: the hub reads the system and runs the CLI.
 */

export interface LocalNet {
  name: string
  address: string
  netmask: string
}

const ip4 = (s: string): number | undefined => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim())
  if (!m) return undefined
  const n = m.slice(1).map(Number)
  if (n.some((x) => x > 255)) return undefined
  return ((n[0]! << 24) | (n[1]! << 16) | (n[2]! << 8) | n[3]!) >>> 0
}
const maskBits = (mask: string): number | undefined => {
  const m = ip4(mask)
  if (m === undefined) return undefined
  const bits = m.toString(2).padStart(32, '0')
  return /^1*0*$/.test(bits) ? bits.indexOf('0') === -1 ? 32 : bits.indexOf('0') : undefined
}
const net = (addr: number, bits: number): number => (bits === 0 ? 0 : (addr & (~0 << (32 - bits))) >>> 0)

export function parseCidr(cidr: string): { base: number; bits: number } | undefined {
  const [a, b] = cidr.split('/')
  const base = ip4(a ?? '')
  const bits = Number(b)
  if (base === undefined || !Number.isInteger(bits) || bits < 0 || bits > 32) return undefined
  return { base: net(base, bits), bits }
}

/** Do two networks share any address? */
export function overlaps(a: { base: number; bits: number }, b: { base: number; bits: number }): boolean {
  const bits = Math.min(a.bits, b.bits)
  return net(a.base, bits) === net(b.base, bits)
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
/** A real subnet route: IPv4, not one address and not the whole internet (an exit node). */
const subnetRoute = (r: string): boolean => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(r) && !r.endsWith('/32') && !r.endsWith('/0')

/** The IPv4 networks your machines share through Tailscale (primary and approved routes). */
export function sharedSubnets(status: unknown): string[] {
  const out = new Set<string>()
  for (const p of Object.values(obj(obj(status).Peer)).map(obj)) for (const r of [...strs(p.PrimaryRoutes), ...strs(p.AllowedIPs)]) if (subnetRoute(r)) out.add(r)
  return [...out].sort()
}

/** This computer shares a network itself (a subnet router): its own setting is left alone. */
export function isRouter(status: unknown): boolean {
  const self = obj(obj(status).Self)
  return strs(self.PrimaryRoutes).some(subnetRoute) || strs(self.AllowedIPs).some(subnetRoute)
}

/** The local networks this computer is on: real adapters, IPv4, not Tailscale, VMs or containers. */
export function localNets(interfaces: Record<string, { address: string; netmask: string; family: string | number; internal: boolean }[] | undefined>): LocalNet[] {
  const out: LocalNet[] = []
  for (const [name, list] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue
    for (const i of list ?? []) {
      if ((i.family !== 'IPv4' && i.family !== 4) || i.internal) continue
      const a = ip4(i.address)
      // Tailscale's own 100.64/10 and link-local 169.254/16 aren't a network you're on.
      if (a === undefined || (a >>> 22) === (100 << 2 | 1) || (a >>> 16) === ((169 << 8) | 254)) continue
      out.push({ name, address: i.address, netmask: i.netmask })
    }
  }
  return out
}

/** The shared network this computer is on right now, and through which adapter. */
export function onSharedSubnet(locals: LocalNet[], subnets: string[]): { subnet: string; iface: string; address: string } | undefined {
  for (const l of locals) {
    const a = ip4(l.address)
    const bits = maskBits(l.netmask)
    if (a === undefined || bits === undefined) continue
    for (const s of subnets) {
      const c = parseCidr(s)
      if (c && overlaps({ base: net(a, bits), bits }, c)) return { subnet: s, iface: l.name, address: l.address }
    }
  }
  return undefined
}

/** `tailscale get accept-routes`: true, false, or undefined when it said something else. */
export function parseBool(out: string): boolean | undefined {
  const t = out.trim().toLowerCase()
  return t === 'true' ? true : t === 'false' ? false : undefined
}

/** The default gateway's address from the routing table (Windows `route print -4 0.0.0.0`, macOS `route -n get default`, Linux `ip route show default`). */
export function parseGateway(out: string): string | undefined {
  const mac = /gateway:\s*(\d+\.\d+\.\d+\.\d+)/.exec(out)?.[1]
  if (mac) return mac
  const linux = /^default via (\d+\.\d+\.\d+\.\d+)/m.exec(out)?.[1]
  if (linux) return linux
  // Windows: "          0.0.0.0          0.0.0.0      192.168.0.1    192.168.0.50     35" (lowest metric first).
  const rows = [...out.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+\S+\s+(\d+)/gm)].map((m) => ({ gw: m[1]!, metric: Number(m[2]) }))
  return rows.sort((x, y) => x.metric - y.metric)[0]?.gw
}

/** A neighbour's hardware address from `arp -a <ip>` (Windows), `arp -n <ip>` (macOS) or `ip neigh show <ip>` (Linux). */
export function parseMac(out: string, ip: string): string | undefined {
  for (const line of out.split('\n')) {
    if (!line.includes(ip)) continue
    const m = /([0-9a-f]{1,2}[:-][0-9a-f]{1,2}[:-][0-9a-f]{1,2}[:-][0-9a-f]{1,2}[:-][0-9a-f]{1,2}[:-][0-9a-f]{1,2})/i.exec(line)
    if (m) return m[1]!.toLowerCase().replace(/-/g, ':').split(':').map((x) => x.padStart(2, '0')).join(':')
  }
  return undefined
}

export interface HomeRoutesInput {
  /** The user turned it on (Machines). */
  enabled: boolean
  router: boolean
  subnets: string[]
  /** The shared network this computer is on, if any. */
  here?: { subnet: string; iface: string; address: string }
  /** The default gateway's MAC now, and the one remembered for that network at home. */
  gatewayMac?: string
  homeGatewayMac?: string
  /** Tailscale's setting now, and what Switchboard last set it to. */
  current?: boolean
  lastSet?: boolean
}

export type HomeRoutesDecision =
  /** `remember`: the home gateway's MAC, seen at home for the first time. */
  | { do: 'none'; why: string; atHome?: boolean; remember?: string }
  | { do: 'set'; value: boolean; why: string; atHome: boolean; remember?: string }
  /** Changed in Tailscale by hand: Switchboard lets go. */
  | { do: 'release'; why: string }

export function decideHomeRoutes(i: HomeRoutesInput): HomeRoutesDecision {
  if (!i.enabled) return { do: 'none', why: 'Off.' }
  if (i.router) return { do: 'none', why: 'This computer shares a network with the others, so its setting is left alone.' }
  if (!i.subnets.length) return { do: 'none', why: 'None of your machines shares a network through Tailscale.' }
  if (i.current === undefined) return { do: 'none', why: 'Couldn’t read Tailscale’s setting.' }
  if (i.lastSet !== undefined && i.current !== i.lastSet) return { do: 'release', why: `Changed in Tailscale by hand (now ${i.current ? 'on' : 'off'}), so Switchboard stopped switching it.` }
  // Same addresses as home but another gateway: a café or hotel that happens to use them.
  const sameNetwork = !!i.here && !(i.homeGatewayMac && i.gatewayMac && i.homeGatewayMac !== i.gatewayMac)
  const atHome = sameNetwork
  const want = !atHome
  const why = atHome ? `At home on ${i.here!.subnet}: home routes off, so this computer talks to your machines directly.` : i.here ? `On a network that uses ${i.here.subnet} but isn’t home (another router): home routes on.` : 'Away from home: home routes on, so your home network is reachable.'
  const remember = atHome && !i.homeGatewayMac && i.gatewayMac ? i.gatewayMac : undefined
  if (i.current === want) return { do: 'none', why, atHome, ...(remember ? { remember } : {}) }
  return { do: 'set', value: want, why, atHome, ...(remember ? { remember } : {}) }
}
