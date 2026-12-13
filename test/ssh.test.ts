import { describe, expect, it } from 'vitest'
import { hostFor, parseSshConfig, sshProfile } from '../src/main/hub/ssh'

const CONFIG = `
# My computers
Host studio
  HostName mac-studio.tail1234.ts.net
  User me
Host studio-lan backup   # at home
  HostName 10.0.0.40
Host *
  HostName nowhere
  ServerAliveInterval 60
Host "quoted" !not-this web-*
Match host studio
  HostName elsewhere
host=laptop
  hostname = 100.64.0.7
Host studio
  HostName second.example
Host -oProxyCommand=evil $(evil)
`

describe('ssh config', () => {
  const hosts = parseSshConfig(CONFIG, 'wsl')
  it('takes the computers, not the patterns', () => {
    expect(hosts).toEqual([
      { host: 'studio', where: 'wsl', address: 'mac-studio.tail1234.ts.net' },
      { host: 'studio-lan', where: 'wsl', address: '10.0.0.40' },
      { host: 'backup', where: 'wsl', address: '10.0.0.40' },
      { host: 'quoted', where: 'wsl' },
      { host: 'laptop', where: 'wsl', address: '100.64.0.7' }
    ])
  })
  it('reads Windows line ends, and nothing from an empty file', () => {
    expect(parseSshConfig('Host a\r\n  HostName b\r\n', 'local')).toEqual([{ host: 'a', where: 'local', address: 'b' }])
    expect(parseSshConfig('', 'local')).toEqual([])
  })
  it('finds a tailnet machine by name, address or alias', () => {
    expect(hostFor({ name: 'Mac-Studio', dnsName: 'mac-studio.tail1234.ts.net' }, hosts)?.host).toBe('studio')
    expect(hostFor({ name: 'WIN-1', dnsName: 'win-1.tail1234.ts.net', ips: ['100.64.0.7', 'fd7a::1'] }, hosts)?.host).toBe('laptop')
    expect(hostFor({ name: 'quoted' }, hosts)?.host).toBe('quoted')
    expect(hostFor({ name: 'other', dnsName: 'other.tail1234.ts.net', ips: ['100.64.0.9'] }, hosts)).toBeUndefined()
    // An alias that points elsewhere isn't this machine.
    expect(hostFor({ name: 'laptop', ips: ['100.64.0.8'] }, hosts)).toBeUndefined()
  })
  it('signs in through WSL where the config is there, closed to agents', () => {
    const p = sshProfile({ host: 'studio', where: 'wsl' }, 'win32')
    expect(p).toMatchObject({ kind: 'wsl', command: 'wsl.exe', ssh: { host: 'studio', agents: false } })
    expect(p.args.at(-1)).toMatch(/^exec ssh .* studio$/)
    expect(sshProfile({ host: 'studio', where: 'local' }, 'darwin')).toMatchObject({ kind: 'shell', command: 'ssh' })
    for (const host of ['-oProxyCommand=x', 'a b', 'a;b', '$(x)', '']) expect(() => sshProfile({ host, where: 'wsl' }, 'win32')).toThrow()
  })
})
