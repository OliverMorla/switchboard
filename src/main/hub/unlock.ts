import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Unlocking a Mac's FileVault disk after a restart, from another of your computers on the same
 * network (macOS 26 and later). Until the disk is unlocked the Mac runs nothing of yours (no
 * Tailscale, no Switchboard), but with Remote Login on it answers SSH on the local network with one
 * keyboard-interactive "Password:" question. The right password unlocks the disk: the Mac says
 * "System successfully unlocked.", closes the connection and finishes starting (to its login window).
 *
 * The password is typed into the system's own ssh client through a terminal, the way a person
 * would. It's never written to disk, put on a command line or in the environment, logged, or
 * kept after the attempt. The Mac's host key is pinned (the locked Mac presents the same key as
 * the running one, which its Switchboard told us while it was on), so a stranger on the network
 * can't pose as the Mac to catch the password.
 */

/** What a Mac's Switchboard says about itself so another computer can unlock it later. */
export interface UnlockInfo {
  /** The macOS account whose password unlocks FileVault. */
  user: string
  /** Its SSH host key, `ssh-ed25519 AAAA…`. */
  hostKey: string
}

export type UnlockOutcome =
  | { ok: true }
  | { ok: false; reason: 'wrong-password' | 'host-key' | 'unreachable' | 'not-locked' | 'unknown'; message: string }

const USER_RE = /^[a-z_][a-z0-9._-]{0,31}$/i
const KEY_RE = /^ssh-ed25519 [A-Za-z0-9+/]{68}$/

/** A clean `{ user, hostKey }`, or null. */
export function cleanUnlockInfo(v: unknown): UnlockInfo | null {
  const o = v as Partial<UnlockInfo> | null
  const user = typeof o?.user === 'string' ? o.user.trim() : ''
  const hostKey = typeof o?.hostKey === 'string' ? o.hostKey.trim().split(/\s+/).slice(0, 2).join(' ') : ''
  if (!USER_RE.test(user) || !KEY_RE.test(hostKey)) return null
  // The base64 must hold an ed25519 key blob: a 32-byte key after the type name.
  const blob = Buffer.from(hostKey.split(' ')[1]!, 'base64')
  if (blob.length !== 51 || blob.readUInt32BE(0) !== 11 || blob.subarray(4, 15).toString() !== 'ssh-ed25519') return null
  return { user, hostKey }
}

const V4 = /^(\d{1,3})(\.\d{1,3}){3}$/

/** ssh's arguments: password only, one try, the pinned key and nothing from any ssh config. */
export function sshArgs(host: string, user: string, knownHosts: string): string[] {
  if (!V4.test(host)) throw new Error('Not an IPv4 address.')
  if (!USER_RE.test(user)) throw new Error('Not a macOS account name.')
  return [
    '-F', 'none',
    '-o', `UserKnownHostsFile=${knownHosts}`,
    '-o', 'GlobalKnownHostsFile=none',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'HostKeyAlgorithms=ssh-ed25519',
    '-o', 'CheckHostIP=no',
    '-o', 'UpdateHostKeys=no',
    '-o', 'PreferredAuthentications=keyboard-interactive,password',
    '-o', 'PubkeyAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=yes',
    '-o', 'NumberOfPasswordPrompts=1',
    '-o', 'IdentityAgent=none',
    '-o', 'ForwardAgent=no',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'ConnectTimeout=8',
    '-o', 'BatchMode=no',
    // Not -q or a quieter LogLevel: the "System successfully unlocked." text comes as
    // keyboard-interactive instructions, which ssh prints only at its normal log level.
    '-p', '22',
    '-l', user,
    host,
    // A Mac that's already running and takes the password just runs this and leaves.
    'true'
  ]
}

// Terminal escape sequences (ConPTY adds plenty), so the words can be matched.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
export const plain = (s: string): string => s.replace(ANSI, '').toLowerCase().replace(/\s+/g, ' ')

/** ssh is waiting for the password: its prompt ends the output so far. */
export const asksPassword = (out: string): boolean => /password:\s*$/.test(plain(out))

/** What happened, from ssh's output (escape sequences and line breaks don't matter). */
export function classify(out: string, answered: boolean): UnlockOutcome {
  const t = plain(out)
  if (t.includes('system successfully unlocked')) return { ok: true }
  if (/host key verification failed|remote host identification has changed|host key for .* has changed|no matching host key type/.test(t))
    return { ok: false, reason: 'host-key', message: 'The Mac didn’t show the key Switchboard knows for it, so the password wasn’t sent. Turn the Mac on at home once with Switchboard running, then try again.' }
  if (!answered) {
    if (/connection refused|connection timed out|no route to host|network is unreachable|could not resolve|operation timed out|connection reset/.test(t))
      return { ok: false, reason: 'unreachable', message: 'The Mac didn’t answer on your home network. Is it on, and is Remote Login on?' }
    return { ok: false, reason: 'unknown', message: 'The Mac didn’t ask for a password, so nothing was sent.' }
  }
  if (/permission denied|too many authentication failures|authentication failed/.test(t)) return { ok: false, reason: 'wrong-password', message: 'Wrong password. The Mac is still locked.' }
  return { ok: false, reason: 'unknown', message: 'The Mac didn’t say whether it unlocked. Give it a minute, then look again.' }
}

/** The part of a terminal process this needs (node-pty's IPty, or a stand-in in tests). */
export interface Term {
  onData(cb: (d: string) => void): void
  onExit(cb: (e: { exitCode: number }) => void): void
  write(d: string): void
  kill(): void
}
export type Spawn = (file: string, args: string[], env: Record<string, string>) => Term

/** The ssh client to run: Windows' own, or the system's. */
export function sshPath(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
  return '/usr/bin/ssh'
}

/** Just enough environment for ssh: no agent, no askpass, no display. */
function sshEnv(): Record<string, string> {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'LANG']
  const env: Record<string, string> = { TERM: 'dumb', SSH_ASKPASS_REQUIRE: 'never' }
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]!
  return env
}

async function realSpawn(): Promise<Spawn> {
  const pty = await import('node-pty')
  return (file, args, env) => pty.spawn(file, args, { name: 'xterm', cols: 200, rows: 30, cwd: os.tmpdir(), env })
}

/**
 * Type the password into ssh at the Mac's FileVault prompt and say what happened. One try: a
 * second "Password:" or anything unexpected ends it without sending the password again.
 */
export async function unlockOverSsh(
  host: string,
  info: UnlockInfo,
  password: string,
  deps: { spawn?: Spawn; ssh?: string; timeoutMs?: number; dir?: string } = {}
): Promise<UnlockOutcome> {
  if (!password || password.length > 256 || /[\r\n]/.test(password)) return { ok: false, reason: 'wrong-password', message: 'That isn’t a password the Mac would take.' }
  const clean = cleanUnlockInfo(info)
  if (!clean) return { ok: false, reason: 'host-key', message: 'Switchboard doesn’t have the Mac’s key yet. Turn the Mac on at home once with Switchboard running.' }
  const dir = deps.dir ?? os.tmpdir()
  const knownHosts = path.join(dir, `sb-unlock-${crypto.randomBytes(8).toString('hex')}`)
  fs.writeFileSync(knownHosts, `${host} ${clean.hostKey}\n`, { mode: 0o600, flag: 'wx' })
  const spawn = deps.spawn ?? (await realSpawn())
  let pw: string | null = password
  try {
    return await new Promise<UnlockOutcome>((resolve) => {
      let out = ''
      let answered = false
      let done = false
      let settle: ReturnType<typeof setTimeout> | undefined
      // ssh reads backslashes in option values as escapes: Windows takes forward slashes too.
      const term = spawn(deps.ssh ?? sshPath(), sshArgs(host, clean.user, knownHosts.replace(/\\/g, '/')), sshEnv())
      const finish = (r: UnlockOutcome): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        clearTimeout(settle)
        pw = null
        try {
          term.kill()
        } catch {
          /* already gone */
        }
        resolve(r)
      }
      const timer = setTimeout(() => finish(classify(out, answered)), deps.timeoutMs ?? 30_000)
      term.onData((d) => {
        // Only what ssh prints is kept, never what's typed (the prompt doesn't echo), and only enough to classify.
        out = (out + d).slice(-8192)
        if (plain(out).includes('system successfully unlocked')) return finish({ ok: true })
        clearTimeout(settle)
        if (!asksPassword(out)) return
        // Asked again after the answer: the Mac said no (ssh gives up after one try anyway).
        if (answered || !pw) return finish({ ok: false, reason: 'wrong-password', message: 'Wrong password. The Mac is still locked.' })
        // Type only once the prompt has sat there a moment, with nothing more coming.
        settle = setTimeout(() => {
          if (done || answered || !pw || !asksPassword(out)) return
          answered = true
          term.write(`${pw}\r`)
          pw = null
          out = ''
        }, 100)
      })
      term.onExit(() => setTimeout(() => finish(classify(out, answered)), 50))
    })
  } finally {
    pw = null
    fs.rmSync(knownHosts, { force: true })
  }
}
