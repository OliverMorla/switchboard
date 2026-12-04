import { describe, expect, it } from 'vitest'
import { broadcastFor, cleanNics, magicPacket, normalizeMac, ownNics, restartCommand, wakeRoutes } from '../src/main/hub/power'
import { cleanSchedule, dueAt, nextRun, type StoredSchedule } from '../src/main/hub/schedule'

describe('Wake-on-LAN', () => {
  it('reads MAC addresses in any common spelling, and refuses unusable ones', () => {
    expect(normalizeMac('AA-BB-CC-DD-EE-F0')).toBe('aa:bb:cc:dd:ee:f0')
    expect(normalizeMac('aabbccddeef0')).toBe('aa:bb:cc:dd:ee:f0')
    expect(normalizeMac('00:00:00:00:00:00')).toBeNull()
    expect(normalizeMac('01:00:5e:00:00:01')).toBeNull() // multicast
    expect(normalizeMac('aa:bb:cc:dd:ee')).toBeNull()
  })

  it('builds the magic packet: six 0xFF bytes, then the MAC sixteen times', () => {
    const p = magicPacket('aa:bb:cc:dd:ee:f0')
    expect(p.length).toBe(102)
    expect(p.subarray(0, 6).equals(Buffer.alloc(6, 0xff))).toBe(true)
    for (let i = 0; i < 16; i++) expect(p.subarray(6 + i * 6, 12 + i * 6).toString('hex')).toBe('aabbccddeef0')
  })

  it('sends to the directed broadcast of the network the sleeping machine shares with us', () => {
    expect(broadcastFor('192.168.1.20', '255.255.255.0')).toBe('192.168.1.255')
    expect(broadcastFor('10.0.5.9', '255.255.0.0')).toBe('10.0.255.255')
    const nas = [{ mac: 'aa:bb:cc:dd:ee:f0', ip: '192.168.1.50', netmask: '255.255.255.0' }]
    expect(wakeRoutes(nas, [{ mac: '11:22:33:44:55:66', ip: '192.168.1.10', netmask: '255.255.255.0' }])).toEqual([{ mac: 'aa:bb:cc:dd:ee:f0', broadcast: '192.168.1.255' }])
    // Another network (a different home, or a VM's): nothing this computer can do.
    expect(wakeRoutes(nas, [{ mac: '11:22:33:44:55:66', ip: '192.168.2.10', netmask: '255.255.255.0' }])).toEqual([])
  })

  it('keeps only real cards on private networks', () => {
    expect(cleanNics([{ mac: 'AA:BB:CC:DD:EE:F0', ip: '8.8.8.8', netmask: '255.255.255.0' }, { mac: 'zz', ip: '192.168.1.2', netmask: '255.255.255.0' }])).toEqual([])
    const nics = ownNics({
      'Wi-Fi': [{ address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:f0', internal: false, cidr: null }],
      'vEthernet (WSL)': [{ address: '172.20.0.1', netmask: '255.255.240.0', family: 'IPv4', mac: '00:15:5d:00:00:01', internal: false, cidr: null }],
      Tailscale: [{ address: '100.64.0.2', netmask: '255.255.255.255', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: null }]
    })
    expect(nics).toEqual([{ mac: 'aa:bb:cc:dd:ee:f0', ip: '192.168.1.10', netmask: '255.255.255.0' }])
  })

  it('restarts with each platform’s own command, after a short delay on Windows', () => {
    expect(restartCommand('win32')).toMatchObject({ cmd: 'shutdown', args: expect.arrayContaining(['/r', '/t', '5']) })
    expect(restartCommand('darwin')).toEqual({ cmd: 'osascript', args: ['-e', 'tell application "System Events" to restart'] })
    expect(restartCommand('linux')).toEqual({ cmd: 'systemctl', args: ['reboot'] })
    expect(restartCommand('aix')).toBeNull()
  })
})

describe('scheduled lines', () => {
  const at = (y: number, mo: number, d: number, h = 0, mi = 0): number => new Date(y, mo - 1, d, h, mi).getTime()
  const base = (o: Partial<StoredSchedule>): StoredSchedule => ({ id: 'abc', prompt: 'p', profileId: 'codex', repeat: 'daily', time: '09:00', paused: false, createdAt: 0, since: 0, ...o })

  it('finds the next time: every day, weekdays (skipping the weekend), or once', () => {
    // 2026-12-04 is a Friday.
    expect(nextRun(base({}), at(2026, 12, 4, 8))).toBe(at(2026, 12, 4, 9))
    expect(nextRun(base({}), at(2026, 12, 4, 9))).toBe(at(2026, 12, 5, 9))
    expect(nextRun(base({ repeat: 'weekdays' }), at(2026, 12, 4, 10))).toBe(at(2026, 12, 7, 9))
    expect(nextRun(base({ repeat: 'once', date: '2026-12-24', time: '07:30' }), at(2026, 12, 4))).toBe(at(2026, 12, 24, 7, 30))
    expect(nextRun(base({ repeat: 'once', date: '2026-12-01' }), at(2026, 12, 4))).toBeUndefined()
    expect(nextRun(base({ paused: true }), at(2026, 12, 4))).toBeUndefined()
  })

  it('runs a missed run once, at the next start, and not again until its next time', () => {
    // Made Monday; the computer was off from Tuesday to Thursday 10:00.
    const s = base({ since: at(2026, 11, 30, 12), lastRunAt: at(2026, 12, 1, 9) })
    expect(dueAt(s, at(2026, 12, 3, 10))).toBe(at(2026, 12, 2, 9)) // the first one missed
    s.lastRunAt = at(2026, 12, 3, 10)
    expect(dueAt(s, at(2026, 12, 3, 23))).toBeUndefined()
    expect(dueAt(s, at(2026, 12, 4, 9))).toBe(at(2026, 12, 4, 9))
    // A one-off whose time passed while off still runs, once.
    const once = base({ repeat: 'once', date: '2026-12-02', time: '09:00', since: at(2026, 12, 1) })
    expect(dueAt(once, at(2026, 12, 3))).toBe(at(2026, 12, 2, 9))
    expect(dueAt({ ...once, done: true }, at(2026, 12, 3))).toBeUndefined()
  })

  it('counts a changed or new time from now, so it doesn’t fire at once', () => {
    const now = at(2026, 12, 4, 8, 30)
    const old = base({ time: '09:00', since: at(2026, 12, 1) })
    const next = cleanSchedule({ prompt: 'p', profileId: 'codex', repeat: 'daily', time: '08:00' }, now, old)
    expect(next.since).toBe(now)
    expect(dueAt(next, now + 60_000)).toBeUndefined()
  })

  it('says what’s wrong with a schedule', () => {
    const now = at(2026, 12, 4, 8)
    expect(() => cleanSchedule({ prompt: '', profileId: 'x', repeat: 'daily', time: '09:00' }, now)).toThrow(/prompt/)
    expect(() => cleanSchedule({ prompt: 'p', profileId: 'x', repeat: 'hourly', time: '09:00' }, now)).toThrow(/once, every day or weekdays/)
    expect(() => cleanSchedule({ prompt: 'p', profileId: 'x', repeat: 'daily', time: '9am' }, now)).toThrow(/time/)
    expect(() => cleanSchedule({ prompt: 'p', profileId: 'x', repeat: 'once', time: '09:00', date: '2026-02-30' }, now)).toThrow(/date/)
    expect(() => cleanSchedule({ prompt: 'p', profileId: 'x', repeat: 'once', time: '07:00', date: '2026-12-04' }, now)).toThrow(/already passed/)
    expect(cleanSchedule({ prompt: ' p ', profileId: 'x', repeat: 'once', time: '09:00', date: '2026-12-04' }, now)).toMatchObject({ prompt: 'p', repeat: 'once', since: now })
  })
})
