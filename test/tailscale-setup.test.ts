import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findLoginUrl, stateProblem, tailnetStatus, tailscaleSignIn } from '../src/main/hub/tailscale'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ts-'))
/** A stand-in `tailscale` that prints what the real one would. */
function fake(script: string): void {
  const bin = path.join(dir, `tailscale-${Math.random().toString(36).slice(2)}`)
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  process.env.SB_TAILSCALE = bin
}
afterEach(() => delete process.env.SB_TAILSCALE)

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
