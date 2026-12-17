import { execFile, spawn } from 'node:child_process'
import dgram from 'node:dgram'
import fs from 'node:fs'
import os from 'node:os'
import { isPrivateV4, VIRTUAL } from './lan'
import { cleanUnlockInfo, unlockOverSsh, type UnlockInfo, type UnlockOutcome } from './unlock'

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
  /** A Mac with FileVault: who unlocks it and its SSH host key, for unlocking it after a restart. */
  unlock?: UnlockInfo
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

/** The addresses of `target` on a local network one of `mine` is on too (where ssh can reach it). */
export function sharedAddresses(target: Nic[], mine: Nic[]): string[] {
  const here = new Set(mine.map(network).filter(Boolean))
  return [...new Set(target.filter((n) => here.has(network(n))).map((n) => n.ip))]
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

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(file, args, { timeout: 8000 }, (e, out) => resolve(e ? '' : String(out))))

/** macOS: FileVault is on (`fdesetup status` needs no admin rights). */
export async function fileVaultOn(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  return platform === 'darwin' && /FileVault is On/.test(await run('/usr/bin/fdesetup', ['status']))
}

/**
 * macOS with FileVault: what another computer at home needs to unlock this Mac after a restart.
 * The host key is public (anyone who connects sees it); it lets the other computer make sure it
 * types the password into this Mac and nothing else.
 */
export async function ownUnlockInfo(platform: NodeJS.Platform = process.platform): Promise<UnlockInfo | null> {
  if (!(await fileVaultOn(platform))) return null
  try {
    return cleanUnlockInfo({ user: os.userInfo().username, hostKey: fs.readFileSync('/etc/ssh/ssh_host_ed25519_key.pub', 'utf8') })
  } catch {
    return null
  }
}

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * What goes to `sudo -S … fdesetup authrestart -inputplist` on its standard input: the password
 * for sudo on the first line, then the plist fdesetup reads the account from. Nothing else.
 */
export function authRestartInput(user: string, password: string): string {
  return (
    `${password}\n<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n` +
    `<plist version="1.0"><dict><key>Username</key><string>${xml(user)}</string><key>Password</key><string>${xml(password)}</string></dict></plist>\n`
  )
}

/**
 * macOS: restart and skip the FileVault unlock once (`fdesetup authrestart`), so the Mac comes back
 * signed in, with Tailscale and Switchboard running. Needs the account's password (for sudo and
 * FileVault); it goes in on standard input only and isn't kept.
 */
export function authRestart(password: string, o: { user?: string; sudo?: string; fdesetup?: string } = {}): Promise<void> {
  if (!password || password.length > 256 || /[\r\n]/.test(password)) return Promise.reject(new Error('That isn’t a password macOS would take.'))
  const user = o.user ?? os.userInfo().username
  return new Promise((resolve, reject) => {
    // -k: always ask, so the first line is always read as the password; -p '': no prompt text.
    const p = spawn(o.sudo ?? '/usr/bin/sudo', ['-S', '-k', '-p', '', '--', o.fdesetup ?? '/usr/bin/fdesetup', 'authrestart', '-inputplist'], { stdio: ['pipe', 'pipe', 'pipe'] })
    let err = ''
    const timer = setTimeout(() => p.kill(), 30_000)
    p.stdout.on('data', (d) => (err += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', (e) => (clearTimeout(timer), reject(new Error(e.message))))
    p.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) return resolve()
      // Never repeat what went in; say what macOS said, minus anything that could be the password.
      const said = err.split(password).join('…').trim()
      if (/incorrect password|sorry, try again|authentication fail/i.test(said)) return reject(new Error('Wrong password.'))
      reject(new Error(said.split('\n').find(Boolean)?.slice(0, 200) || `fdesetup stopped (${code}).`))
    })
    p.stdin.on('error', () => {})
    p.stdin.end(authRestartInput(user, password))
  })
}

/** What the hub uses to wake, restart and unlock; tests swap these for stubs. */
export interface PowerDeps {
  nics: () => Nic[]
  magic: (mac: string, broadcast: string) => Promise<void>
  restart: () => Promise<void>
  /** macOS: restart past the FileVault unlock (needs the account's password). */
  authRestart: (password: string) => Promise<void>
  /** This Mac's FileVault unlock details, or null (not a Mac, FileVault off). */
  unlockInfo: () => Promise<UnlockInfo | null>
  /** Type a Mac's FileVault password into it over ssh, at `host` on this network. */
  unlock: (host: string, info: UnlockInfo, password: string) => Promise<UnlockOutcome>
}

export const realPower = (): PowerDeps => ({
  nics: () => ownNics(),
  magic: sendMagic,
  restart: restartComputer,
  authRestart: (pw) => authRestart(pw),
  unlockInfo: () => ownUnlockInfo(),
  unlock: (host, info, pw) => unlockOverSsh(host, info, pw)
})
