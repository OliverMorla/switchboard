import { execFile } from 'node:child_process'
import dgram from 'node:dgram'
import os from 'node:os'
import { isPrivateV4, VIRTUAL } from './lan'

/**
 * Waking a sleeping machine (Wake-on-LAN) and restarting this one. A magic packet is a UDP
 * broadcast, which Tailscale can't carry, so it has to leave from a computer on the sleeping
 * machine's own network: this hub, or another Switchboard there.
 */

/** One network card: its hardware address and where it sits on the local network. */
export interface Nic {
  mac: string
  ip: string
  netmask: string
}

/** What a machine told us about itself while it was on, kept so we can wake it later. */
export interface KnownMachine {
  name: string
  dnsName?: string
  nics: Nic[]
  seenAt: number
}

const MAC_RE = /^([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})$/i
const V4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

/** `AA-BB-CC-DD-EE-FF`, `aabbccddeeff` → `aa:bb:cc:dd:ee:ff`; null when it isn't a usable MAC. */
export function normalizeMac(mac: unknown): string | null {
  const m = typeof mac === 'string' ? MAC_RE.exec(mac.trim()) : null
  if (!m) return null
  const out = m.slice(1, 7).join(':').toLowerCase()
  // All zeros (no hardware) and broadcast/multicast addresses can't be woken.
  if (out === '00:00:00:00:00:00' || parseInt(m[1]!, 16) & 1) return null
  return out
}

const v4 = (ip: string): number | null => {
  const m = V4_RE.exec(ip)
  if (!m) return null
  const parts = m.slice(1, 5).map(Number)
  if (parts.some((n) => n > 255)) return null
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}
const dotted = (n: number): string => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')

/** The directed broadcast address of a network: 192.168.1.20/255.255.255.0 → 192.168.1.255. */
export function broadcastFor(ip: string, netmask: string): string | null {
  const a = v4(ip)
  const m = v4(netmask)
  if (a === null || m === null) return null
  return dotted((a | ~m) >>> 0)
}

const network = (n: Nic): string | null => {
  const a = v4(n.ip)
  const m = v4(n.netmask)
  return a === null || m === null || m === 0 ? null : `${dotted((a & m) >>> 0)}/${n.netmask}`
}

/** A cleaned list of cards from another machine (at most 8, private IPv4 only). */
export function cleanNics(v: unknown): Nic[] {
  if (!Array.isArray(v)) return []
  const out: Nic[] = []
  for (const x of v.slice(0, 16)) {
    const mac = normalizeMac((x as Nic)?.mac)
    const ip = typeof (x as Nic)?.ip === 'string' ? (x as Nic).ip : ''
    const netmask = typeof (x as Nic)?.netmask === 'string' ? (x as Nic).netmask : ''
    if (!mac || !isPrivateV4(ip) || !broadcastFor(ip, netmask)) continue
    if (!out.some((n) => n.mac === mac && n.ip === ip)) out.push({ mac, ip, netmask })
    if (out.length >= 8) break
  }
  return out
}

/** This computer's real network cards on a private network (no VMs, VPNs or Tailscale). */
export function ownNics(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): Nic[] {
  const out: Nic[] = []
  for (const [name, list] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push({ mac: i.mac, ip: i.address, netmask: i.netmask })
  }
  return cleanNics(out)
}

/** The cards of `target` that share a local network with one of `mine`, with the broadcast address to use. */
export function wakeRoutes(target: Nic[], mine: Nic[]): { mac: string; broadcast: string }[] {
  const here = new Set(mine.map(network).filter(Boolean))
  const out: { mac: string; broadcast: string }[] = []
  for (const n of target) {
    const net = network(n)
    const broadcast = broadcastFor(n.ip, n.netmask)
    if (net && broadcast && here.has(net) && !out.some((o) => o.mac === n.mac && o.broadcast === broadcast)) out.push({ mac: n.mac, broadcast })
  }
  return out
}

/** Six 0xFF bytes, then the MAC sixteen times. */
export function magicPacket(mac: string): Buffer {
  const m = normalizeMac(mac)
  if (!m) throw new Error('That isn’t a MAC address.')
  const hw = Buffer.from(m.replace(/:/g, ''), 'hex')
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => hw)])
}

/** Send the magic packet to a network's broadcast address (port 9), a few times in case one is lost. */
export function sendMagic(mac: string, broadcast: string): Promise<void> {
  const packet = magicPacket(mac)
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4')
    sock.once('error', (e) => (sock.close(), reject(e)))
    sock.bind(() => {
      sock.setBroadcast(true)
      let left = 3
      const one = (): void =>
        sock.send(packet, 9, broadcast, (e) => {
          if (e) return sock.close(), reject(e)
          if (--left > 0) return void setTimeout(one, 100)
          sock.close()
          resolve()
        })
      one()
    })
  })
}

/** The command that restarts this computer in a few seconds, per platform. */
export function restartCommand(platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } | null {
  if (platform === 'win32') return { cmd: 'shutdown', args: ['/r', '/t', '5', '/c', 'Switchboard is restarting this computer.'] }
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', 'tell application "System Events" to restart'] }
  if (platform === 'linux') return { cmd: 'systemctl', args: ['reboot'] }
  return null
}

/** Restart this computer. Rejects with what went wrong (no permission, say). */
export function restartComputer(): Promise<void> {
  const c = restartCommand()
  if (!c) return Promise.reject(new Error('Switchboard can’t restart this kind of computer.'))
  return new Promise((resolve, reject) =>
    execFile(c.cmd, c.args, { timeout: 15_000, windowsHide: true }, (e, _out, err) => (e ? reject(new Error(String(err || e.message).trim().slice(0, 300))) : resolve()))
  )
}

/** What the hub uses to wake and restart; tests swap these for stubs. */
export interface PowerDeps {
  nics: () => Nic[]
  magic: (mac: string, broadcast: string) => Promise<void>
  restart: () => Promise<void>
}

export const realPower = (): PowerDeps => ({ nics: () => ownNics(), magic: sendMagic, restart: restartComputer })
