import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceInfo } from '@shared/protocol'
import { installScript, removeScript, SENSOR, sensorTemp } from '../src/main/hub/cputemp'
import { Diag, lastWords, redact } from '../src/main/hub/diag'
import { lineCpu, parseProcs, parsePs } from '../src/main/hub/line-memory'
import { Modes, type Sys } from '../src/main/hub/modes'
import { buildInfo, parseWinSample, type CpuLooks } from '../src/main/hub/resources'

let dir: string
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-diag-'))))
afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the log for finding bugs', () => {
  it('writes what happened with its stack, and reads it back from every log in the folder', () => {
    vi.useFakeTimers({ now: new Date('2026-01-02T03:04:05Z') })
    const hub = new Diag()
    const app = new Diag()
    hub.open(path.join(dir, 'logs', 'hub.log'))
    app.open(path.join(dir, 'logs', 'app.log'))
    hub.info('line', 'started', { line: 'ab12' })
    vi.advanceTimersByTime(1000)
    app.error('window', new Error('boom'))
    vi.advanceTimersByTime(1000)
    hub.warn('storage', new Error('EPERM'))
    const all = hub.tail()
    expect(all.map((l) => l.split('\n')[0])).toEqual([
      '2026-01-02T03:04:05.000Z hub: INFO  line started {"line":"ab12"}',
      '2026-01-02T03:04:06.000Z app: ERROR window Error: boom',
      '2026-01-02T03:04:07.000Z hub: WARN  storage EPERM'
    ])
    expect(all[1]).toContain('diag.test.ts')
    expect(hub.tail(10, true)).toHaveLength(2)
    expect(hub.tail(1)).toHaveLength(1)
  })

  it('counts the same line instead of filling the disk with it', () => {
    vi.useFakeTimers()
    const d = new Diag()
    d.open(path.join(dir, 'hub.log'))
    for (let i = 0; i < 5000; i++) d.error('hub', 'again')
    d.info('hub', 'next')
    const lines = fs.readFileSync(path.join(dir, 'hub.log'), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain('4999 more times')
  })

  it('never grows past its five files', () => {
    const d = new Diag()
    d.open(path.join(dir, 'hub.log'))
    for (let i = 0; i < 3000; i++) d.info('hub', `${i} ${'x'.repeat(5000)}`)
    const files = fs.readdirSync(dir).sort()
    expect(files).toEqual(['hub.log', 'hub.log.1', 'hub.log.2', 'hub.log.3', 'hub.log.4'])
    for (const f of files) expect(fs.statSync(path.join(dir, f)).size).toBeLessThan(2.1 * 1024 * 1024)
    expect(d.tail(1)[0]).toContain('2999 ')
  })

  it('blanks anything that looks like a key', () => {
    expect(redact('GET /ws?token=abcdef123456&x=1')).toBe('GET /ws?token=…&x=1')
    expect(redact('opened https://pc.example.ts.net/#pair=abcdef123456')).toBe('opened https://pc.example.ts.net/#pair=…')
    expect(redact('a pair=two things')).not.toContain('two')
    expect(redact('{"token":"abcdef123456","port":1}')).toBe('{"token":"…","port":1}')
    expect(redact('Authorization: Bearer abc.def-123')).not.toContain('abc.def')
    expect(redact('bot 123456789:AAExampleExampleExampleExampleExamp failed')).toBe('bot … failed')
    expect(redact('line ab12cd34ef ended')).toBe('line ab12cd34ef ended')
  })

  it('works without a file or with one it can’t write', () => {
    const d = new Diag()
    d.info('hub', 'kept in memory')
    expect(d.tail()[0]).toContain('kept in memory')
    fs.writeFileSync(path.join(dir, 'taken'), '')
    d.open(path.join(dir, 'taken', 'hub.log'))
    expect(() => d.error('hub', new Error('x'))).not.toThrow()
  })
})

describe('what each line uses of the processor', () => {
  const owner = new Map<number, string | null>([[10, 'a'], [11, 'a'], [20, 'b'], [30, null]])
  it('compares two looks, as a share of the whole computer', () => {
    const p = (ms: number[]) => [10, 11, 20, 30].map((pid, i) => ({ pid, ppid: 1, kb: 1, ms: ms[i]! }))
    const first = lineCpu(p([1000, 0, 500, 9000]), owner, undefined, 0, 4)
    expect(first.cpu.size).toBe(0)
    const { cpu } = lineCpu(p([3000, 2000, 500, 99_000]), owner, first.seen, 2000, 4)
    expect(Object.fromEntries(cpu)).toEqual({ a: 50, b: 0 })
  })

  it('reads processor time from each system, and leaves old looks out', () => {
    expect(parseProcs('1 1 p=20:1:204800, e= c=20:150,21:9,')).toEqual([{ pid: 20, ppid: 1, kb: 204800, ms: 1500 }])
    expect(parsePs('  512     1 123456   1:02.50\n 513 1 5 1:00:00.00\n')).toEqual([
      { pid: 512, ppid: 1, kb: 123456, ms: 62_500 },
      { pid: 513, ppid: 1, kb: 5, ms: 3_600_000 }
    ])
    expect(parseWinSample('{"gpus":[],"disks":[],"procs":[[8,4,100,7,1234]]}')!.procs).toEqual([{ pid: 8, ppid: 4, kb: 100, at: 7, ms: 1234 }])

    const looks: CpuLooks = {}
    const look = (ms: number, at: number): ResourceInfo =>
      buildInfo({ totalGb: 64, availGb: 30, gpus: [], disks: [], cores: 2, procs: [{ pid: 10, ppid: 1, kb: 1, ms }] }, { name: 'Windows', lines: { local: 1, wsl: 0 }, capGb: 0, wslCapGb: 0, owners: { roots: new Map([[10, 'a']]), ids: new Set(['a']) } }, at, new Map(), looks)
    expect(look(0, 1000).lineCpu).toEqual({})
    expect(look(3000, 4000).lineCpu).toEqual({ a: 50 })
    expect(look(9000, 4000 + 3_600_000).lineCpu).toEqual({})
  })
})

describe('the processor’s temperature on Windows', () => {
  it('takes a fresh number and nothing else', async () => {
    const f = path.join(dir, 'cpu.txt')
    expect(await sensorTemp(Date.now(), f)).toBeUndefined()
    fs.writeFileSync(f, '61.4')
    expect(await sensorTemp(Date.now(), f)).toBe(61)
    expect(await sensorTemp(Date.now() + 60_000, f)).toBeUndefined()
    fs.writeFileSync(f, 'rubbish')
    expect(await sensorTemp(Date.now(), f)).toBeUndefined()
  })

  it('checks what it downloads before running it, and only removes a driver it brought', () => {
    const s = installScript('C:\\Program Files\\Switchboard Sensors')
    const checked = s.indexOf('Get-Checked \'https://github.com/namazso')
    expect(checked).toBeGreaterThan(0)
    expect(checked).toBeLessThan(s.indexOf('Start-Process -FilePath $setup'))
    // The sensor's own quotes are doubled inside the script that writes it.
    expect(s).toContain(SENSOR.replace(/'/g, "''"))
    expect(SENSOR).not.toMatch(/WebServer|HttpListener|IsGpuEnabled/)
    expect(removeScript()).toContain('driver-ours.txt')
  })

  it('runs a long script from a file that’s checked again as administrator', async () => {
    let ran = ''
    let file = ''
    const sys = { elevate: async (s: string) => ((ran = s), (file = fs.readFileSync(/ReadAllBytes\('(.+?)'\)/.exec(s)![1]!, 'utf8')), 'yes' as const) } as unknown as Sys
    const text = installScript()
    expect(await Modes.prototype.asAdmin.call({ sys } as unknown as Modes, text)).toBe('yes')
    expect(file).toBe(text)
    expect(ran).toContain(createHash('sha256').update(text).digest('hex'))
    // Twice as UTF-16 in base64 (once to ask, once to run), it has to fit Windows' command line.
    expect(ran.length * (8 / 3) ** 2).toBeLessThan(30_000)
    expect(fs.existsSync(/ReadAllBytes\('(.+?)'\)/.exec(ran)![1]!)).toBe(false)
  })
})

describe('what the last hub said', () => {
  // As found in hub-stderr.txt on Windows, 2026-12-15: node-pty's helper, not the hub.
  const helper = `C:\\Users\\x\\AppData\\Local\\Programs\\Switchboard\\resources\\app.asar\\node_modules\\node-pty\\lib\\conpty_console_list_agent.js:13
var consoleProcessList = getConsoleProcessList(shellPid);
                         ^

Error: AttachConsole failed
    at Object.<anonymous> (C:\\x\\node-pty\\lib\\conpty_console_list_agent.js:13:26)
    at Module._compile (node:internal/modules/cjs/loader:1937:14)

Node.js v24.22.3
`
  const crash = `C:\\x\\out\\main\\hub.js:100
    throw new Error('boom')
    ^

Error: boom
    at main (C:\\x\\out\\main\\hub.js:100:11)

Node.js v24.22.3
`
  it('leaves node-pty’s console helper out, and counts it', () => {
    expect(lastWords(helper + helper)).toEqual({ said: '', helper: 2 })
  })
  it('keeps a real crash, whatever came around it', () => {
    const r = lastWords(helper + crash + helper)
    expect(r.helper).toBe(2)
    expect(r.said).toContain('Error: boom')
    expect(r.said).not.toContain('AttachConsole')
    expect(lastWords('(node:1) Warning: something\n')).toEqual({ said: '(node:1) Warning: something', helper: 0 })
  })
})
