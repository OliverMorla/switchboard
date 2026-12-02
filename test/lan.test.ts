import { describe, expect, it } from 'vitest'
import { isPrivateV4, lanAddresses } from '../src/main/hub/lan'

const nic = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null })

describe('local network access', () => {
  it('lets in only private IPv4 addresses', () => {
    for (const a of ['192.168.1.20', '10.0.0.5', '172.16.0.1', '172.31.255.255', '::ffff:192.168.0.9']) expect(isPrivateV4(a)).toBe(true)
    for (const a of ['8.8.8.8', '100.64.0.7', '172.32.0.1', '127.0.0.1', '169.254.1.1', '192.169.0.1', '::1', 'fe80::1', '999.168.1.1', '']) expect(isPrivateV4(a)).toBe(false)
  })

  it('listens on Wi-Fi and Ethernet, best address first, skipping VMs, WSL and VPNs', () => {
    const addrs = lanAddresses({
      'vEthernet (WSL (Hyper-V firewall))': [nic('172.24.0.1')],
      docker0: [nic('172.17.0.1')],
      Tailscale: [nic('100.64.0.7')],
      lo: [nic('127.0.0.1', true)],
      Ethernet: [nic('10.0.0.12')],
      'Wi-Fi': [nic('192.168.1.20'), { ...nic('fe80::1'), family: 'IPv6' as const, scopeid: 0 }]
    })
    expect(addrs).toEqual(['192.168.1.20', '10.0.0.12'])
  })

  it('finds nothing when the computer has no local network', () => {
    expect(lanAddresses({ lo: [nic('127.0.0.1', true)], tailscale0: [nic('100.64.0.7')] })).toEqual([])
  })
})
