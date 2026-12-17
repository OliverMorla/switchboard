import { describe, expect, it } from 'vitest'
import { decideHomeRoutes, isRouter, localNets, onSharedSubnet, overlaps, parseBool, parseCidr, parseGateway, parseMac, sharedSubnets } from '../src/main/hub/home-routes'

const status = {
  Self: { AllowedIPs: ['100.64.0.7/32'] },
  Peer: {
    desk: { HostName: 'desktop', PrimaryRoutes: ['192.168.0.0/24'], AllowedIPs: ['100.64.0.1/32', '192.168.0.0/24', '0.0.0.0/0', '::/0'] },
    mac: { HostName: 'mac', AllowedIPs: ['100.64.0.2/32', '0.0.0.0/0', '::/0'] },
    phone: { HostName: 'phone', AllowedIPs: ['100.64.0.3/32'] }
  }
}
const nic = (address: string, netmask = '255.255.255.0') => ({ address, netmask, family: 'IPv4', internal: false })

describe('which networks your machines share', () => {
  it('takes subnet routes only: no single addresses, no exit routes, no IPv6', () => {
    expect(sharedSubnets(status)).toEqual(['192.168.0.0/24'])
    expect(sharedSubnets({ Peer: { a: { PrimaryRoutes: ['10.1.0.0/16', 'fd00::/64'], AllowedIPs: ['10.1.0.0/16', '0.0.0.0/0'] } } })).toEqual(['10.1.0.0/16'])
    expect(sharedSubnets(null)).toEqual([])
  })
  it('knows a router by what it shares itself', () => {
    expect(isRouter(status)).toBe(false)
    expect(isRouter({ Self: { PrimaryRoutes: ['192.168.0.0/24'], AllowedIPs: ['192.168.0.0/24'] } })).toBe(true)
    // An exit node alone isn't a subnet router.
    expect(isRouter({ Self: { AllowedIPs: ['100.64.0.1/32', '0.0.0.0/0', '::/0'] } })).toBe(false)
  })
})

describe('am I on one of them', () => {
  it('reads real adapters only', () => {
    const l = localNets({ 'Wi-Fi': [nic('192.168.0.50'), { address: 'fe80::1', netmask: 'ffff::', family: 'IPv6', internal: false }], Tailscale: [nic('100.64.0.7', '255.255.255.255')], 'vEthernet (WSL)': [nic('172.20.0.1', '255.255.240.0')], lo: [{ ...nic('127.0.0.1', '255.0.0.0'), internal: true }], en5: [nic('169.254.3.4', '255.255.0.0')] })
    expect(l).toEqual([{ name: 'Wi-Fi', address: '192.168.0.50', netmask: '255.255.255.0' }])
  })
  it('matches by overlap, whatever the mask', () => {
    expect(overlaps(parseCidr('192.168.0.0/24')!, parseCidr('192.168.0.0/16')!)).toBe(true)
    expect(overlaps(parseCidr('192.168.0.0/24')!, parseCidr('192.168.1.0/24')!)).toBe(false)
    expect(onSharedSubnet([{ name: 'Wi-Fi', address: '192.168.0.50', netmask: '255.255.255.0' }], ['192.168.0.0/24'])).toEqual({ subnet: '192.168.0.0/24', iface: 'Wi-Fi', address: '192.168.0.50' })
    expect(onSharedSubnet([{ name: 'Wi-Fi', address: '10.0.0.8', netmask: '255.255.255.0' }], ['192.168.0.0/24'])).toBeUndefined()
    expect(onSharedSubnet([{ name: 'Wi-Fi', address: '192.168.0.9', netmask: '255.255.0.0' }], ['192.168.0.0/24'])?.subnet).toBe('192.168.0.0/24')
  })
})

describe('reading the system', () => {
  it('finds the default gateway on each system', () => {
    expect(parseGateway('IPv4 Route Table\n===\nActive Routes:\nNetwork Destination        Netmask          Gateway       Interface  Metric\n          0.0.0.0          0.0.0.0      192.168.0.1    192.168.0.50     35\n          0.0.0.0          0.0.0.0       10.0.0.1         10.0.0.5     50\n')).toBe('192.168.0.1')
    expect(parseGateway('   route to: default\ndestination: default\n       mask: default\n    gateway: 192.168.0.1\n  interface: en1\n')).toBe('192.168.0.1')
    expect(parseGateway('default via 192.168.0.1 dev wlan0 proto dhcp metric 600\n')).toBe('192.168.0.1')
    expect(parseGateway('')).toBeUndefined()
  })
  it('reads the gateway’s hardware address on each system', () => {
    expect(parseMac('\nInterface: 192.168.0.50 --- 0x7\n  Internet Address      Physical Address      Type\n  192.168.0.1           a4-2b-b0-11-22-33     dynamic\n', '192.168.0.1')).toBe('a4:2b:b0:11:22:33')
    expect(parseMac('? (192.168.0.1) at a4:2b:b0:1:22:33 on en1 ifscope [ethernet]\n', '192.168.0.1')).toBe('a4:2b:b0:01:22:33')
    expect(parseMac('192.168.0.1 dev wlan0 lladdr a4:2b:b0:11:22:33 REACHABLE\n', '192.168.0.1')).toBe('a4:2b:b0:11:22:33')
    expect(parseMac('192.168.0.1 dev wlan0 FAILED\n', '192.168.0.1')).toBeUndefined()
    expect(parseBool('false\n')).toBe(false)
    expect(parseBool('error')).toBeUndefined()
  })
})

describe('what to do', () => {
  const home = { subnet: '192.168.0.0/24', iface: 'Wi-Fi', address: '192.168.0.50' }
  const base = { enabled: true, router: false, subnets: ['192.168.0.0/24'] }
  it('turns home routes off at home and remembers the gateway the first time', () => {
    expect(decideHomeRoutes({ ...base, here: home, gatewayMac: 'aa:aa:aa:aa:aa:01', current: true })).toMatchObject({ do: 'set', value: false, atHome: true, remember: 'aa:aa:aa:aa:aa:01' })
    expect(decideHomeRoutes({ ...base, here: home, gatewayMac: 'aa:aa:aa:aa:aa:01', homeGatewayMac: 'aa:aa:aa:aa:aa:01', current: false, lastSet: false })).toMatchObject({ do: 'none', atHome: true })
  })
  it('turns them on away, and on a network that only looks like home', () => {
    expect(decideHomeRoutes({ ...base, current: false, lastSet: false })).toMatchObject({ do: 'set', value: true, atHome: false })
    expect(decideHomeRoutes({ ...base, here: home, gatewayMac: 'bb:bb:bb:bb:bb:02', homeGatewayMac: 'aa:aa:aa:aa:aa:01', current: false, lastSet: false })).toMatchObject({ do: 'set', value: true, atHome: false, why: expect.stringMatching(/isn’t home/) })
  })
  it('never fights a change made in Tailscale, leaves routers alone, and does nothing when off', () => {
    expect(decideHomeRoutes({ ...base, here: home, current: true, lastSet: false })).toMatchObject({ do: 'release' })
    expect(decideHomeRoutes({ ...base, router: true, here: home, current: true })).toMatchObject({ do: 'none' })
    expect(decideHomeRoutes({ ...base, enabled: false, here: home, current: true })).toMatchObject({ do: 'none' })
    expect(decideHomeRoutes({ ...base, subnets: [], current: true })).toMatchObject({ do: 'none' })
    expect(decideHomeRoutes({ ...base, here: home })).toMatchObject({ do: 'none' })
  })
})

describe('what Machines says', async () => {
  const { homeRoutesText } = await import('../src/renderer/src/lib/tailnet')
  const st = { enabled: false, router: false, subnets: ['192.168.0.0/24'], why: '' }
  it('points out the trap on Windows at home, and explains itself otherwise', () => {
    expect(homeRoutesText({ ...st, atHome: true, acceptRoutes: true }, true)).toMatchObject({ bad: true, text: expect.stringMatching(/fall back to a relay/) })
    expect(homeRoutesText({ ...st, atHome: true, acceptRoutes: true }, false).bad).toBe(false)
    expect(homeRoutesText({ ...st, atHome: false, acceptRoutes: false }, true).text).toMatch(/is off\.$/)
    expect(homeRoutesText({ ...st, enabled: true, why: 'At home on 192.168.0.0/24: home routes off.' }, true).text).toBe('At home on 192.168.0.0/24: home routes off.')
  })
})
