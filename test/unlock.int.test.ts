// The unlock through a real terminal (node-pty), with a stand-in `ssh` that behaves like OpenSSH
// at a Mac's FileVault prompt: the locked notice, a hidden "Password:", then the Mac's answer.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { unlockOverSsh } from '../src/main/hub/unlock'

let pty = true
try {
  require('node-pty')
} catch {
  pty = false
}

const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 5)])
const INFO = { user: 'ada', hostKey: `ssh-ed25519 ${blob.toString('base64')}` }

/** A pretend ssh: checks the pinned key file, reads the password with echo off, answers. */
function fakeSsh(dir: string, right: string): string {
  const file = path.join(dir, 'ssh')
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2)
const kh = args.find((a) => a.startsWith('UserKnownHostsFile=')).slice(19)
fs.writeFileSync(${JSON.stringify(path.join(dir, 'pinned'))}, fs.readFileSync(kh, 'utf8'))
// Like OpenSSH: echo goes off before the prompt shows.
process.stdin.setRawMode(true)
process.stdout.write('This system is locked. To unlock it, use a local\\r\\naccount name and password. Once successfully\\r\\nunlocked, you will be able to connect normally.\\r\\n(ada@' + args[args.length - 2] + ') Password: ')
let typed = ''
process.stdin.on('data', (d) => {
  typed += d.toString()
  if (!typed.includes('\\r')) return
  const pw = typed.split('\\r')[0]
  if (pw === ${JSON.stringify(right)}) process.stdout.write('\\r\\nSystem successfully unlocked.\\r\\n')
  process.stdout.write('ada@host: Permission denied (keyboard-interactive).\\r\\n')
  setTimeout(() => process.exit(255), 50)
})
`,
    { mode: 0o755 }
  )
  return file
}

describe.skipIf(!pty || process.platform === 'win32')('Mac unlock through a real terminal', () => {
  it('unlocks with the right password, refuses the wrong one, and the password never comes back out', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-unlock-pty-'))
    const ssh = fakeSsh(dir, 'right pass 1')
    const tmp = path.join(dir, 'tmp')
    fs.mkdirSync(tmp)
    expect(await unlockOverSsh('192.168.1.60', INFO, 'right pass 1', { ssh, dir: tmp, timeoutMs: 10_000 })).toEqual({ ok: true })
    expect(fs.readFileSync(path.join(dir, 'pinned'), 'utf8')).toBe(`192.168.1.60 ${INFO.hostKey}\n`)
    const wrong = await unlockOverSsh('192.168.1.60', INFO, 'nope nope', { ssh, dir: tmp, timeoutMs: 10_000 })
    expect(wrong).toMatchObject({ ok: false, reason: 'wrong-password' })
    expect(JSON.stringify(wrong)).not.toContain('nope nope')
    expect(fs.readdirSync(tmp)).toEqual([])
    fs.rmSync(dir, { recursive: true, force: true })
  }, 30_000)
})
