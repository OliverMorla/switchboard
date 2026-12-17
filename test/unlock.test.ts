import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { authRestart, authRestartInput, sharedAddresses } from '../src/main/hub/power'
import { asksPassword, classify, cleanUnlockInfo, sshArgs, unlockOverSsh, type Spawn, type Term } from '../src/main/hub/unlock'

const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 9)])
const KEY = `ssh-ed25519 ${blob.toString('base64')}`
const INFO = { user: 'ada', hostKey: KEY }
const PW = 'tr0ub4dor&3 x'

// The Mac's FileVault pre-boot SSH, as ssh prints it through a terminal (macOS 26 transcript shape).
const LOCKED = 'This system is locked. To unlock it, use a local\r\naccount name and password. Once successfully\r\nunlocked, you will be able to connect normally.\r\n'
const PROMPT = '(ada@192.168.1.60) Password: '

/** A pretend ssh: replies to what's typed, and records it. */
function fakeSsh(script: (typed: string, say: (s: string) => void, exit: (code: number) => void) => void, opening = LOCKED + PROMPT): { spawn: Spawn; typed: string[]; args: string[][]; killed: () => boolean } {
  const typed: string[] = []
  const args: string[][] = []
  let killed = false
  const spawn: Spawn = (_file, a) => {
    args.push(a)
    let data: (d: string) => void = () => {}
    let exit: (e: { exitCode: number }) => void = () => {}
    const t: Term = {
      onData: (cb) => {
        data = cb
        setTimeout(() => opening && data(opening), 5)
      },
      onExit: (cb) => (exit = cb),
      write: (d) => {
        typed.push(d)
        setTimeout(() => script(d, (s) => data(s), (code) => exit({ exitCode: code })), 5)
      },
      kill: () => void (killed = true)
    }
    return t
  }
  return { spawn, typed, args, killed: () => killed }
}

describe('Mac FileVault unlock over ssh', () => {
  it('accepts only a well-formed account and ed25519 host key', () => {
    expect(cleanUnlockInfo(INFO)).toEqual(INFO)
    expect(cleanUnlockInfo({ user: 'ada', hostKey: `${KEY} root@mac.local\n` })).toEqual(INFO)
    expect(cleanUnlockInfo({ user: 'ada; rm -rf /', hostKey: KEY })).toBeNull()
    expect(cleanUnlockInfo({ user: 'ada', hostKey: 'ssh-rsa AAAAB3Nza' })).toBeNull()
    // Right length, wrong contents.
    expect(cleanUnlockInfo({ user: 'ada', hostKey: `ssh-ed25519 ${Buffer.alloc(51, 1).toString('base64')}` })).toBeNull()
    expect(cleanUnlockInfo(null)).toBeNull()
  })

  it('runs ssh with the pinned key, password only, one try, and its normal log level', () => {
    const a = sshArgs('192.168.1.60', 'ada', '/tmp/kh')
    const opts = a.filter((_, i) => a[i - 1] === '-o')
    expect(opts).toEqual(
      expect.arrayContaining(['UserKnownHostsFile=/tmp/kh', 'GlobalKnownHostsFile=none', 'StrictHostKeyChecking=yes', 'PubkeyAuthentication=no', 'NumberOfPasswordPrompts=1', 'IdentityAgent=none', 'ForwardAgent=no'])
    )
    expect(a.slice(0, 2)).toEqual(['-F', 'none'])
    // The success text is keyboard-interactive instructions: -q or a quieter LogLevel would hide it.
    expect(a).not.toContain('-q')
    expect(opts.some((o) => /^LogLevel/i.test(o))).toBe(false)
    expect(a.slice(-4)).toEqual(['-l', 'ada', '192.168.1.60', 'true'])
    expect(() => sshArgs('mac.local; touch x', 'ada', '/tmp/kh')).toThrow()
    expect(() => sshArgs('192.168.1.60', '-oProxyCommand=x', '/tmp/kh')).toThrow()
  })

  it('reads ssh’s words through terminal noise and line breaks', () => {
    expect(asksPassword('\x1b[?25l(ada@192.168.1.60) Password: \x1b[?25h')).toBe(true)
    expect(asksPassword(LOCKED)).toBe(false)
    // The locked notice says "successfully unlocked" across a line break: that isn't success.
    expect(classify(LOCKED + PROMPT, false).ok).toBe(false)
    expect(classify('System successfully\r\nunlocked.\r\n', true)).toEqual({ ok: true })
    expect(classify('Host key verification failed.\r\n', false)).toMatchObject({ reason: 'host-key' })
    expect(classify('ssh: connect to host 192.168.1.60 port 22: Connection refused\r\n', false)).toMatchObject({ reason: 'unreachable' })
    expect(classify('ada@192.168.1.60: Permission denied (keyboard-interactive).\r\n', true)).toMatchObject({ reason: 'wrong-password' })
    expect(classify('', true)).toMatchObject({ reason: 'unknown' })
  })

  it('types the password once at the prompt and reports the unlock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-unlock-'))
    let pinned = ''
    const f = fakeSsh((typed, say, exit) => {
      if (typed === `${PW}\r`) say('\r\nSystem successfully unlocked.\r\nada@192.168.1.60: Permission denied (keyboard-interactive).\r\n')
      exit(255)
    })
    const spawn: Spawn = (file, a, env) => {
      pinned = fs.readFileSync(a.find((x) => x.startsWith('UserKnownHostsFile='))!.slice('UserKnownHostsFile='.length), 'utf8')
      expect(env.SSH_AUTH_SOCK).toBeUndefined()
      expect(env.SSH_ASKPASS_REQUIRE).toBe('never')
      return f.spawn(file, a, env)
    }
    expect(await unlockOverSsh('192.168.1.60', INFO, PW, { spawn, dir })).toEqual({ ok: true })
    expect(f.typed).toEqual([`${PW}\r`])
    expect(pinned).toBe(`192.168.1.60 ${KEY}\n`)
    // The pinned key file is gone afterwards; nothing else was left there.
    expect(fs.readdirSync(dir)).toEqual([])
    // The password was never on ssh's command line.
    expect(f.args.flat().join(' ')).not.toContain(PW)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('says a wrong password plainly and never types it twice', async () => {
    const f = fakeSsh((_t, say) => say('\r\nPermission denied, please try again.\r\n' + PROMPT))
    const r = await unlockOverSsh('192.168.1.60', INFO, PW, { spawn: f.spawn, timeoutMs: 2000 })
    expect(r).toMatchObject({ ok: false, reason: 'wrong-password' })
    expect(f.typed).toHaveLength(1)
    expect(f.killed()).toBe(true)
    expect(JSON.stringify(r)).not.toContain(PW)
  })

  it('sends nothing when the Mac doesn’t prove who it is or never asks', async () => {
    const bad = fakeSsh(() => {}, 'Host key verification failed.\r\n')
    const r1 = unlockOverSsh('192.168.1.60', INFO, PW, { spawn: bad.spawn, timeoutMs: 300 })
    expect(await r1).toMatchObject({ ok: false, reason: 'host-key' })
    expect(bad.typed).toEqual([])
    const quiet = fakeSsh(() => {}, 'Last login: Tue\r\n$ ')
    expect(await unlockOverSsh('192.168.1.60', INFO, PW, { spawn: quiet.spawn, timeoutMs: 300 })).toMatchObject({ ok: false, reason: 'unknown' })
    expect(quiet.typed).toEqual([])
  })

  it('refuses passwords ssh couldn’t take, and unknown keys, before starting ssh', async () => {
    const f = fakeSsh(() => {})
    expect(await unlockOverSsh('192.168.1.60', INFO, 'two\nlines', { spawn: f.spawn })).toMatchObject({ ok: false })
    expect(await unlockOverSsh('192.168.1.60', { user: 'ada', hostKey: 'nope' }, PW, { spawn: f.spawn })).toMatchObject({ ok: false, reason: 'host-key' })
    expect(f.args).toEqual([])
  })

  it('finds where the Mac is reachable on a shared network', () => {
    const mac = [
      { mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.0.40', netmask: '255.255.255.0' },
      { mac: 'aa:bb:cc:dd:ee:02', ip: '10.0.0.5', netmask: '255.255.255.0' }
    ]
    expect(sharedAddresses(mac, [{ mac: '11:22:33:44:55:66', ip: '192.168.0.20', netmask: '255.255.255.0' }])).toEqual(['192.168.0.40'])
    expect(sharedAddresses(mac, [{ mac: '11:22:33:44:55:66', ip: '172.16.0.2', netmask: '255.255.0.0' }])).toEqual([])
  })
})

describe('restart that comes back signed in (fdesetup authrestart)', () => {
  it('sends sudo’s password line, then a plist with the account, escaped', () => {
    const input = authRestartInput('ada', 'a<b>&"c')
    const [first, ...rest] = input.split('\n')
    expect(first).toBe('a<b>&"c')
    const plist = rest.join('\n')
    expect(plist).toContain('<key>Username</key><string>ada</string>')
    expect(plist).toContain('<key>Password</key><string>a&lt;b&gt;&amp;"c</string>')
    expect(plist.startsWith('<?xml')).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('runs sudo -S -k with the input on stdin only, and names a wrong password', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-authrestart-'))
    const sudo = path.join(dir, 'sudo')
    // Stand-in sudo: keeps its arguments and stdin, then succeeds or fails like sudo would.
    fs.writeFileSync(sudo, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat > "${dir}/stdin"\nif grep -q '^right$' "${dir}/stdin"; then exit 0; fi\necho 'Sorry, try again.' >&2\necho 'sudo: 1 incorrect password attempt' >&2\nexit 1\n`, { mode: 0o755 })
    await authRestart('right', { user: 'ada', sudo })
    expect(fs.readFileSync(path.join(dir, 'args'), 'utf8').trim().split('\n')).toEqual(['-S', '-k', '-p', '', '--', '/usr/bin/fdesetup', 'authrestart', '-inputplist'])
    expect(fs.readFileSync(path.join(dir, 'stdin'), 'utf8')).toBe(authRestartInput('ada', 'right'))
    await expect(authRestart('wrong', { user: 'ada', sudo })).rejects.toThrow('Wrong password.')
    await expect(authRestart('a\nb', { user: 'ada', sudo })).rejects.toThrow()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
