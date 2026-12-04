import type os from 'node:os'

/**
 * Reaching the hub on the local network, without Tailscale: which addresses to listen on, and
 * who may connect. Plain HTTP, so it's for networks you trust; Tailscale stays the secure path.
 */

/** A private (RFC 1918) IPv4 address: 10/8, 172.16/12 or 192.168/16. */
export function isPrivateV4(addr: string): boolean {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** Adapters that aren't the network a phone is on: VMs, containers, WSL, VPNs. */
export const VIRTUAL = /vethernet|virtual|vmnet|vbox|docker|br-|veth|wsl|hyper-v|tailscale|utun|tun|tap|zt|wg|loopback/i

/**
 * This computer's addresses on the local network, best first: Wi-Fi and Ethernet before others,
 * 192.168 before 10 before 172.16 (home routers use 192.168; VMs and containers love 172).
 */
export function lanAddresses(interfaces: ReturnType<typeof os.networkInterfaces>): string[] {
  const found: { addr: string; rank: number }[] = []
  for (const [name, list] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal || !isPrivateV4(i.address)) continue
      const rank = (i.address.startsWith('192.168.') ? 0 : i.address.startsWith('10.') ? 1 : 2) + (/wi-?fi|wlan|wl|en0|ethernet|eth|en\d/i.test(name) ? 0 : 3)
      found.push({ addr: i.address, rank })
    }
  }
  return [...new Set(found.sort((x, y) => x.rank - y.rank).map((f) => f.addr))]
}
