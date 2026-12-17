import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pathLabel, peerHealth, peerPath, tailnetWarnings } from '../src/main/hub/tailnet-health'
import { tailnetStatus } from '../src/main/hub/tailscale'
import { machineHealth } from '../src/renderer/src/lib/tailnet'

const NOW = Date.parse('2026-12-17T12:00:00Z')
const days = (n: number): string => new Date(NOW + n * 86_400_000).toISOString()

describe('how traffic reaches a peer', () => {
  it('says direct, relayed (with the region) or peer relay, and nothing for offline peers', () => {
    expect(peerPath({ Online: true, CurAddr: '192.0.2.4:41641', Relay: 'dfw', Active: true })).toEqual({ via: 'direct' })
    expect(peerPath({ Online: true, CurAddr: '', Relay: 'fra', Active: true })).toEqual({ via: 'relay', region: 'fra' })
    expect(peerPath({ Online: true, CurAddr: '', PeerRelay: '198.51.100.2:7777:5', Active: true })).toEqual({ via: 'peer-relay' })
    // Nothing sent lately: Relay is only its home DERP, so the path isn't known.
    expect(peerPath({ Online: true, CurAddr: '', Relay: 'dfw', Active: false })).toEqual({ via: 'idle' })
    expect(peerPath({ Online: false, CurAddr: '1.2.3.4:1' })).toBeUndefined()
    expect(pathLabel({ via: 'relay', region: 'fra' })).toBe('Relayed via fra')
    expect(pathLabel({ via: 'idle' })).toBeUndefined()
  })

  it('reads key expiry, Taildrop, exit nodes, tags and Tailscale SSH', () => {
    expect(
      peerHealth({ Online: true, CurAddr: 'x', KeyExpiry: '2027-01-01T00:00:00Z', TaildropTarget: 1, ExitNodeOption: true, Tags: ['tag:server'], sshHostKeys: ['ssh-ed25519 AAAA'] })
    ).toEqual({ path: { via: 'direct' }, keyExpiry: Date.parse('2027-01-01T00:00:00Z'), taildrop: true, exitNode: { active: false }, tags: ['tag:server'], tailscaleSsh: true })
    // Go's zero time is "no expiry"; other Taildrop states aren't "available".
    expect(peerHealth({ Online: false, KeyExpiry: '0001-01-01T00:00:00Z', TaildropTarget: 9 })).toEqual({})
    expect(peerHealth({ Online: true, ExitNode: true, CurAddr: 'x' }).exitNode).toEqual({ active: true })
  })
})

describe('tailnet warnings', () => {
  const peer = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ HostName: name, DNSName: `${name}.tail0.ts.net.`, Online: true, ...extra })

  it('is quiet when all is well', () => {
    expect(tailnetWarnings({ Self: { KeyExpiry: days(120) }, Peer: { a: peer('laptop', { KeyExpiry: days(90) }) }, Health: [], TUN: true, CurrentTailnet: { MagicDNSEnabled: true }, ClientVersion: { RunningLatest: true } }, NOW)).toEqual([])
  })

  it('warns about keys expiring soon or gone, worst first, and skips tagged machines', () => {
    const w = tailnetWarnings(
      {
        Self: { KeyExpiry: days(3) },
        Peer: { a: peer('laptop', { KeyExpiry: days(-1) }), b: peer('mac-studio', { KeyExpiry: days(1.2) }), c: peer('server', { KeyExpiry: days(1), Tags: ['tag:ci'] }), d: peer('phone', { KeyExpiry: days(40) }) },
        ClientVersion: { RunningLatest: false, LatestVersion: '1.108.0' },
        Version: '1.106.6-t30c547a20'
      },
      NOW
    )
    expect(w.map((x) => x.id)).toEqual(['key-expiring', 'peer-key-expired:laptop', 'peer-key-expiring:mac-studio', 'update:1.108.0'])
    expect(w[0]!.text).toMatch(/expires in 3 days/)
    expect(w[2]!.text).toMatch(/mac-studio’s Tailscale key expires tomorrow/)
    expect(w[3]).toMatchObject({ level: 'info', text: 'Tailscale 1.108.0 is out; this computer has 1.106.6.' })
  })

  it('says when this computer’s key has expired', () => {
    expect(tailnetWarnings({ Self: { KeyExpiry: days(-2) } }, NOW)[0]).toMatchObject({ id: 'key-expired', level: 'error' })
    expect(tailnetWarnings({ Self: { Expired: true } }, NOW)[0]).toMatchObject({ id: 'key-expired' })
  })

  it('passes on Tailscale’s own health messages, userspace mode and MagicDNS being off', () => {
    const w = tailnetWarnings({ Self: {}, Health: ['Tailscale could not connect to the coordination server', ''], TUN: false, CurrentTailnet: { MagicDNSEnabled: false } }, NOW)
    expect(w.map((x) => x.id)).toEqual(['health:Tailscale could not connect to the coordination server', 'userspace', 'magicdns'])
    expect(w[0]!.text).toBe('Tailscale says: Tailscale could not connect to the coordination server')
  })

  it('treats the accept-routes note as expected on a router, and as a tip elsewhere', () => {
    const msg = 'Some peers are advertising routes but --accept-routes is false'
    expect(tailnetWarnings({ Self: { PrimaryRoutes: ['192.168.0.0/24'] }, Health: [msg] }, NOW)).toEqual([])
    expect(tailnetWarnings({ Self: {}, Health: [msg] }, NOW)).toEqual([expect.objectContaining({ id: 'accept-routes', level: 'info' })])
  })

  it('survives junk', () => {
    expect(tailnetWarnings(null, NOW)).toEqual([])
    expect(tailnetWarnings({ Self: 'x', Peer: [1, 2], Health: 'bad', ClientVersion: null }, NOW)).toEqual([])
  })
})

describe('a machine’s row', () => {
  const m = { name: 'mac-studio', os: 'macOS', online: true }
  it('puts a key problem before the path, and marks relayed paths', () => {
    expect(machineHealth({ ...m, path: { via: 'direct' } }, NOW)).toMatchObject({ text: 'Direct', bad: false })
    expect(machineHealth({ ...m, path: { via: 'relay', region: 'dfw' } }, NOW)).toMatchObject({ text: 'Relayed (dfw)', bad: true })
    expect(machineHealth({ ...m, path: { via: 'relay' }, keyExpiry: NOW + 2 * 86_400_000 + 1000 }, NOW)).toMatchObject({ text: 'Key expires in 2 days', bad: true })
    expect(machineHealth({ ...m, expired: true }, NOW)?.text).toBe('Key expired')
    expect(machineHealth({ ...m, path: { via: 'idle' } }, NOW)).toBeUndefined()
    expect(machineHealth({ ...m, online: false, path: { via: 'direct' } }, NOW)).toBeUndefined()
  })
})

describe('tailnetStatus carries the health', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-tsh-'))
  afterEach(() => delete process.env.SB_TAILSCALE)

  it('adds the path and warnings from a real-shaped status', async () => {
    const status = {
      BackendState: 'Running',
      Version: '1.106.6-x',
      TUN: true,
      Health: [],
      ClientVersion: { RunningLatest: true },
      CurrentTailnet: { MagicDNSEnabled: true },
      User: { '1': { LoginName: 'me@example.com' } },
      Self: { DNSName: 'pc.tail0.ts.net.', TailscaleIPs: ['100.64.0.1'], UserID: 1, KeyExpiry: '2099-01-01T00:00:00Z' },
      Peer: {
        k1: { HostName: 'laptop', DNSName: 'laptop.tail0.ts.net.', OS: 'windows', Online: true, Active: true, CurAddr: '', Relay: 'dfw', TaildropTarget: 1 },
        k2: { HostName: 'phone', DNSName: 'phone.tail0.ts.net.', OS: 'iOS', Online: true, CurAddr: '192.0.2.9:41641', TaildropTarget: 1 }
      }
    }
    const json = path.join(dir, 'status.json')
    fs.writeFileSync(json, JSON.stringify(status))
    const bin = path.join(dir, 'tailscale')
    fs.writeFileSync(bin, `#!/bin/sh\ncat '${json}'\n`, { mode: 0o755 })
    process.env.SB_TAILSCALE = bin
    const r = await tailnetStatus()
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.warnings).toEqual([])
    expect(r.keyExpiry).toBe(Date.parse('2099-01-01T00:00:00Z'))
    expect(r.peers.find((p) => p.name === 'laptop')).toMatchObject({ path: { via: 'relay', region: 'dfw' }, taildrop: true })
    expect(r.peers.find((p) => p.name === 'phone')).toMatchObject({ path: { via: 'direct' }, taildrop: true })
  })
})
