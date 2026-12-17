import { describe, expect, it } from 'vitest'
import { deviceName, findDevice, sameDevice, slug, usefulHostName } from '../src/main/hub/device-name'
import { exitPlan, rankExitNodes } from '../src/main/hub/exit-node'

describe('what a device is called', () => {
  it('uses the MagicDNS name, as the admin console does', () => {
    expect(deviceName({ HostName: 'Ada’s Mac Studio', DNSName: 'adas-mac-studio.example.ts.net.' })).toBe('adas-mac-studio')
    expect(deviceName({ HostName: 'WIN-8C3K1XZ7Q2M', DNSName: 'desk.example.ts.net.' })).toBe('desk')
  })

  it('never calls an iPhone "localhost"', () => {
    expect(deviceName({ HostName: 'localhost', DNSName: 'my-iphone.example.ts.net.', TailscaleIPs: ['100.64.0.9'] })).toBe('my-iphone')
    expect(deviceName({ HostName: 'localhost', TailscaleIPs: ['fd7a::9', '100.64.0.9'] })).toBe('100.64.0.9')
    expect(deviceName({ HostName: '' })).toBe('A device')
    expect(usefulHostName('localhost')).toBeUndefined()
    expect(usefulHostName(' Studio ')).toBe('Studio')
    expect(usefulHostName('WIN-8C3K1XZ7Q2M')).toBeUndefined()
  })

  it('without a MagicDNS name, uses its own name', () => {
    expect(deviceName({ HostName: 'nas', TailscaleIPs: ['100.64.0.4'] })).toBe('nas')
  })

  it('makes the slug Tailscale makes', () => {
    expect(slug('Ada’s Mac Studio')).toBe('adas-mac-studio')
    expect(slug("Ada's  Mac-Studio ")).toBe('adas-mac-studio')
    expect(slug('Café PC')).toBe('cafe-pc')
  })
})

describe('finding a device by what someone typed', () => {
  const list = [
    { name: 'adas-mac-studio', hostName: 'Ada’s Mac Studio', dnsName: 'adas-mac-studio.example.ts.net', ips: ['100.64.0.2'] },
    { name: 'my-iphone', dnsName: 'my-iphone.example.ts.net', ips: ['100.64.0.3'] },
    { name: 'desk', hostName: 'Front Desk', dnsName: 'desk.example.ts.net', ips: ['100.64.0.1'] }
  ]

  it('takes the listed name, its own name, the DNS name or the address', () => {
    for (const q of ['adas-mac-studio', 'Ada’s Mac Studio', "Ada's Mac Studio", 'ADAS-MAC-STUDIO', 'adas-mac-studio.example.ts.net', '100.64.0.2', ' ada’s mac studio ']) {
      expect(findDevice(list, q)?.name, q).toBe('adas-mac-studio')
    }
    expect(findDevice(list, 'front desk')?.name).toBe('desk')
    expect(findDevice(list, 'my-iphone')?.name).toBe('my-iphone')
  })

  it('finds nothing for a name nobody has, an empty one, or "localhost"', () => {
    expect(findDevice(list, 'laptop')).toBeUndefined()
    expect(findDevice(list, '  ')).toBeUndefined()
    expect(findDevice(list, 'localhost')).toBeUndefined()
  })

  it('refuses to guess between two that only a slug tells apart', () => {
    const twins = [
      { name: 'a', hostName: 'Mac Mini' },
      { name: 'b', hostName: 'Mac-Mini' }
    ]
    expect(findDevice(twins, 'mac mini')?.name).toBe('a')
    expect(findDevice(twins, 'mac_mini')).toBeUndefined()
  })

  it('says whether two names mean the same device', () => {
    expect(sameDevice('Ada’s Mac Studio', 'adas-mac-studio')).toBe(true)
    expect(sameDevice('desk', 'adas-mac-studio')).toBe(false)
    expect(sameDevice(undefined, 'desk')).toBe(false)
  })
})

describe('exit nodes with names from before', () => {
  const nodes = [
    { name: 'desk', os: 'windows', online: true, active: false },
    { name: 'adas-mac-studio', os: 'macOS', online: true, active: true }
  ]

  it('still prefers the Mac when the setting holds its old name', () => {
    expect(rankExitNodes(nodes, 'Ada’s Mac Studio')[0]!.name).toBe('adas-mac-studio')
  })

  it('stays put on the preferred one instead of switching to it again every check', () => {
    expect(exitPlan(nodes, 'Ada’s Mac Studio', { name: 'adas-mac-studio', online: true })).toEqual({ do: 'none' })
    expect(exitPlan(nodes, 'adas-mac-studio', { name: 'desk', online: true })).toMatchObject({ do: 'use', node: { name: 'adas-mac-studio' } })
  })
})
