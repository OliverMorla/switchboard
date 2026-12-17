/**
 * What to call a device on the tailnet, everywhere Switchboard lists one (Machines, Send to, `sb
 * send-file`, the MCP tool, exit nodes): its MagicDNS name (`adas-mac-studio`), the machine name
 * the admin console shows and `ssh` takes. Without one, its HostName, unless that says nothing (an
 * iPhone reports "localhost"); then its address. Pure.
 *
 * People and agents type either form ("Ada’s Mac Studio", the name macOS reports, or
 * adas-mac-studio), so lookups accept the MagicDNS name, the full DNS name, the HostName, an
 * address, or a spelling that comes to the same slug.
 */

export interface NamedPeer {
  HostName?: string
  DNSName?: string
  TailscaleIPs?: string[]
}

/** A HostName that names nothing in particular: a phone's "localhost", Windows' WIN-8C3K1XZ7Q2M. */
const meaningless = (h: string | undefined): boolean => !h?.trim() || /^(localhost|localhost\.localdomain|iphone|ipad|android)$/i.test(h.trim()) || /^(WIN|DESKTOP|LAPTOP)-[A-Z0-9]{5,}$/i.test(h.trim())

/** The first label of a MagicDNS name, without the tailnet. */
export const dnsLabel = (dns: string | undefined): string | undefined => dns?.replace(/\.$/, '').split('.')[0]?.trim() || undefined

/** Its own name for itself, when it says something. */
export const usefulHostName = (h: string | undefined): string | undefined => (meaningless(h) ? undefined : h!.trim())

export function deviceName(p: NamedPeer): string {
  return dnsLabel(p.DNSName) || usefulHostName(p.HostName) || p.TailscaleIPs?.find((ip) => ip.includes('.')) || p.TailscaleIPs?.[0] || 'A device'
}

/** How Tailscale makes a MagicDNS name from a computer name: "Ada’s Mac Studio" → adas-mac-studio. */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Every name a device answers to, lowercased. */
export function deviceAliases(d: { name: string; hostName?: string; dnsName?: string; ips?: string[] }): string[] {
  const all = [d.name, d.hostName, d.dnsName, dnsLabel(d.dnsName), ...(d.ips ?? [])].filter((x): x is string => !!x?.trim())
  return [...new Set(all.map((x) => x.trim().toLowerCase()))]
}

/** Whether two names mean the same device. */
export function sameDevice(a: string | undefined, b: string | undefined): boolean {
  if (!a?.trim() || !b?.trim()) return false
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x === y) return true
  const sx = slug(x)
  return !!sx && sx === slug(y)
}

/**
 * The device a typed name means: an exact name first, then any of its other names, then the same
 * slug. Undefined when nothing matches, or when a slug alone fits more than one.
 */
export function findDevice<T extends { name: string; hostName?: string; dnsName?: string; ips?: string[] }>(list: T[], typed: string): T | undefined {
  const q = typed.trim().toLowerCase()
  if (!q) return undefined
  const exact = list.find((d) => d.name.toLowerCase() === q)
  if (exact) return exact
  const alias = list.filter((d) => deviceAliases(d).includes(q))
  if (alias.length === 1) return alias[0]
  const s = slug(q)
  if (!s) return undefined
  const loose = list.filter((d) => deviceAliases(d).some((a) => slug(a) === s))
  return loose.length === 1 ? loose[0] : undefined
}

/** The key a machine is stored under (config `machines`): its name, lowercased. */
export const bookKey = (name: string): string => name.trim().toLowerCase()
