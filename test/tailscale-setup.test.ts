import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cliEnv, findLoginUrl, PeerProbe, type PeerSwitchboard, stateProblem, tailnetStatus, tailscaleSignIn, tailscaleVersion } from '../src/main/hub/tailscale'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ts-'))
/** A stand-in `tailscale` that prints what the real one would. */
function fake(script: string): void {
  const bin = path.join(dir, `tailscale-${Math.random().toString(36).slice(2)}`)
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  process.env.SB_TAILSCALE = bin
}
afterEach(() => delete process.env.SB_TAILSCALE)

describe('device names', () => {
  it('names peers by MagicDNS name and never "localhost", keeping their own name when it says something', async () => {
    const j = {
      BackendState: 'Running',
      Self: { DNSName: 'desk.tail1.ts.net.' },
      Peer: {
        a: { HostName: 'Ada’s Mac Studio', DNSName: 'adas-mac-studio.tail1.ts.net.', OS: 'macOS', Online: true },
        b: { HostName: 'localhost', DNSName: 'my-iphone.tail1.ts.net.', OS: 'iOS', Online: true }
      }
    }
    const f = path.join(dir, 'names.json')
    fs.writeFileSync(f, JSON.stringify(j))
    fake(`cat '${f}'`)
    const s = await tailnetStatus()
    if ('error' in s) throw new Error(s.error)
    expect(s.peers.map((p) => [p.name, p.hostName])).toEqual([
      ['adas-mac-studio', 'Ada’s Mac Studio'],
      ['my-iphone', undefined]
    ])
  })
})

describe('the Mac app’s CLI', () => {
  it('is told to answer as the CLI on macOS, and only there', () => {
    expect(cliEnv('darwin', { PATH: '/usr/bin' })).toEqual({ PATH: '/usr/bin', TAILSCALE_BE_CLI: '1' })
    expect(cliEnv('win32', { PATH: 'x' })).toEqual({ PATH: 'x' })
    expect(cliEnv('linux', { PATH: 'x' }).TAILSCALE_BE_CLI).toBeUndefined()
  })

  it('passes it to every call on a Mac (status here)', async () => {
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      // Answers as the CLI only when told to, like the Standalone app's binary without a terminal.
      fake(`[ "$TAILSCALE_BE_CLI" = 1 ] && echo '{"BackendState":"Running","Self":{"DNSName":"mac.tail1.ts.net."}}' || echo 'The Tailscale GUI failed to start'`)
      expect(await tailnetStatus()).toMatchObject({ dnsName: 'mac.tail1.ts.net' })
    } finally {
      Object.defineProperty(process, 'platform', was)
    }
  })

  it('says what Tailscale printed when it isn’t status JSON', async () => {
    fake(`echo 'The Tailscale GUI failed to start: The operation couldn’t be completed. (Tailscale.CLIError error 3.)'`)
    expect(await tailnetStatus()).toEqual({ error: expect.stringMatching(/^Tailscale answered as its app instead of its command line: The Tailscale GUI failed to start/) })
    fake(`echo; echo 'something odd'`)
    expect(await tailnetStatus()).toEqual({ error: 'Tailscale said: something odd' })
    fake(`echo '1.106.6'; echo '  tailscale commit: abc'`)
    expect(await tailscaleVersion()).toBe('1.106.6')
  })
})

describe('getting Tailscale ready', () => {
  it('says what is wrong in plain words, with the step that fixes it', async () => {
    expect(stateProblem('NeedsLogin')).toMatchObject({ fix: 'login', error: expect.stringMatching(/isn’t signed in/) })
    expect(stateProblem('Stopped')).toMatchObject({ fix: 'up' })
    expect(stateProblem('NeedsMachineAuth').actionUrl).toMatch(/admin\/machines$/)
    expect(stateProblem('Starting').fix).toBeUndefined()

    fake(`echo '{"BackendState":"NeedsLogin","Self":{}}'`)
    expect(await tailnetStatus()).toMatchObject({ fix: 'login' })
    fake(`echo 'failed to connect to local tailscaled; it doesn’t appear to be running' >&2; exit 1`)
    expect(await tailnetStatus()).toMatchObject({ fix: 'up' })
    fake(`echo '{"BackendState":"Running","Self":{"DNSName":"pc.tail1.ts.net.","TailscaleIPs":["100.64.0.1"]}}'`)
    expect(await tailnetStatus()).toMatchObject({ dnsName: 'pc.tail1.ts.net', ip: '100.64.0.1' })
  })

  it('hands back the sign-in page as soon as Tailscale prints it, and reports when it is done', async () => {
    expect(findLoginUrl('To authenticate, visit:\n\n\thttps://login.tailscale.com/a/1a2b3c4d\n')).toBe('https://login.tailscale.com/a/1a2b3c4d')
    fake(`[ "$1" = login ] || exit 9; printf 'To authenticate, visit:\\n\\n\\thttps://login.tailscale.com/a/abc123\\n'; sleep 0.4; echo Success.`)
    let done: boolean | undefined
    const ended = new Promise<void>((r) => {
      void tailscaleSignIn('login', (ok) => ((done = ok), r()))
        .then((res) => expect(res).toEqual({ ok: true, url: 'https://login.tailscale.com/a/abc123' }))
    })
    await ended
    expect(done).toBe(true)
  })

  it('passes on why Tailscale refused', async () => {
    fake(`echo "Error: changing settings via 'tailscale up' requires mentioning all non-default flags" >&2; exit 1`)
    const r = await tailscaleSignIn('up', () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/requires mentioning all non-default flags/)
  })
})

describe('asking your other computers for their Switchboard', () => {
  const it1: PeerSwitchboard = { url: 'https://laptop:1', live: 1 }
  it('waits for a computer it never asked, then for one that’s slow only a moment', async () => {
    let answer: (r: PeerSwitchboard | null) => void = () => {}
    const p = new PeerProbe(() => new Promise((r) => (answer = r)), 20)
    let done = false
    const first = p.ask('laptop', 1).then((r) => ((done = true), r))
    await new Promise((r) => setTimeout(r, 60))
    expect(done).toBe(false)
    answer(it1)
    expect(await first).toBe(it1)
    // Silent now: the last answer stands in, and what it says afterwards counts the next time.
    expect(await p.ask('laptop', 1)).toBe(it1)
    answer(null)
    await new Promise((r) => setTimeout(r, 0))
    expect(await p.ask('laptop', 1)).toBeNull()
    // Asked for by hand: the real answer, however long it takes.
    const fresh = p.ask('laptop', 1, true)
    setTimeout(() => answer(it1), 60)
    expect(await fresh).toBe(it1)
  })
})
