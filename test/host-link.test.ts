import { describe, expect, it } from 'vitest'
import { hostSocketUrl } from '@/lib/hostLink'

// The viewer's link to the watched computer's Switchboard Host: only on that computer's own name.
describe('hostSocketUrl', () => {
  it('reaches Host on the machine the viewer watches', () => {
    expect(hostSocketUrl('https://laptop.tail1.ts.net:7318/', 'https://laptop.tail1.ts.net')).toBe('wss://laptop.tail1.ts.net:7318/ws')
    expect(hostSocketUrl('http://100.64.0.7:7319/', 'http://100.64.0.7:5020')).toBe('ws://100.64.0.7:7319/ws')
    expect(hostSocketUrl('https://Laptop.tail1.ts.net:7318/', 'https://laptop.TAIL1.ts.net')).toBe('wss://laptop.tail1.ts.net:7318/ws')
  })

  it('refuses a Host page on any other machine, whatever the hub says', () => {
    expect(hostSocketUrl('https://evil.tail1.ts.net:7318/', 'https://laptop.tail1.ts.net')).toBeNull()
    expect(hostSocketUrl('https://laptop.tail1.ts.net.evil.com:7318/', 'https://laptop.tail1.ts.net')).toBeNull()
    expect(hostSocketUrl('http://100.64.0.8:7319/', 'http://100.64.0.7:5020')).toBeNull()
  })

  it('refuses what isn’t a web page, or no hub address', () => {
    expect(hostSocketUrl(undefined, 'https://laptop.tail1.ts.net')).toBeNull()
    expect(hostSocketUrl('javascript:alert(1)', 'https://laptop.tail1.ts.net')).toBeNull()
    expect(hostSocketUrl('not a url', 'https://laptop.tail1.ts.net')).toBeNull()
    expect(hostSocketUrl('https://laptop.tail1.ts.net:7318/', '')).toBeNull()
  })
})

describe('hostnameOf', () => {
  it('takes the name out of a Host header', async () => {
    const { hostnameOf } = await import('../src/main/hub/hub')
    expect(hostnameOf('Laptop.tail1.ts.net:5020')).toBe('laptop.tail1.ts.net')
    expect(hostnameOf('100.64.0.7')).toBe('100.64.0.7')
    expect(hostnameOf('[fd7a:115c::1]:80')).toBe('fd7a:115c::1')
    expect(hostnameOf('')).toBeUndefined()
    expect(hostnameOf(undefined)).toBeUndefined()
    expect(hostnameOf('a b')).toBeUndefined()
  })
})
