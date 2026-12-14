import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Awake, bestPlan, macApps, Modes, parsePlans, servicesScript, windowsApps, type Lines, type Sys } from '../src/main/hub/modes'

const dirs: string[] = []
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-modes-'))
  dirs.push(d)
  return path.join(d, 'modes.json')
}
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

const BAL = '381b4222-f694-41f0-9685-ff5bb260df2e'
const HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
const GAMEBAR = 'HKCU\\Software\\Microsoft\\GameBar|AutoGameModeEnabled'
const CAPTURE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR|HistoricalCaptureEnabled'
const SVC = (n: string): string => `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${n}`

/** A pretend Windows PC: its registry, power plans, services, open programs, and what was run on it. */
class Pc implements Sys {
  platform: NodeJS.Platform = 'win32'
  memGb = 32
  reg = new Map<string, number>([[GAMEBAR, 0], [CAPTURE, 1]])
  plan = BAL
  running = new Set(['WSearch', 'SysMain', 'DiagTrack'])
  apps = ['chrome', 'Discord']
  stubborn = new Set<string>()
  prompts: string[] = []
  answer: 'yes' | 'no' | 'late' = 'yes'
  ran: string[] = []
  launched: string[] = []
  constructor() {
    for (const [n, start, delayed] of [['WSearch', 2, 1], ['SysMain', 2, 0], ['DiagTrack', 2, 0], ['MapsBroker', 3, 0], ['InventorySvc', 2, 0]] as const) {
      this.reg.set(`${SVC(n)}|Start`, start)
      if (delayed) this.reg.set(`${SVC(n)}|DelayedAutostart`, 1)
    }
  }
  wait = async (): Promise<void> => {}
  async run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
    this.ran.push(`${cmd} ${args.join(' ').slice(0, 120)}`)
    const ok = (out = ''): { ok: boolean; out: string } => ({ ok: true, out })
    if (cmd === 'reg.exe') {
      const key = args[1]!
      const name = args[args.indexOf('/v') + 1]!
      if (args[0] === 'query') {
        const rows = [...this.reg].filter(([k]) => k.startsWith(`${key}|`) && (!args.includes('/v') || k === `${key}|${name}`))
        return rows.length ? ok(`\r\n${key}\r\n${rows.map(([k, v]) => `    ${k.split('|')[1]}    REG_DWORD    0x${v.toString(16)}`).join('\r\n')}\r\n`) : { ok: false, out: 'ERROR' }
      }
      if (args[0] === 'add') this.reg.set(`${key}|${name}`, Number(args[args.indexOf('/d') + 1]))
      if (args[0] === 'delete') this.reg.delete(`${key}|${name}`)
      return ok()
    }
    if (cmd === 'powercfg.exe') {
      if (args[0] === '/setactive') return (this.plan = args[1]!), ok()
      return ok([[BAL, 'Ausbalanciert'], [HIGH, 'Höchstleistung']].map(([id, n]) => `Power Scheme GUID: ${id}  (${n})${id === this.plan ? ' *' : ''}`).join('\r\n'))
    }
    if (cmd === 'sc.exe') return ok(`        STATE              : ${this.running.has(args[1]!) ? '4  RUNNING' : '1  STOPPED'}`)
    if (cmd === 'taskkill.exe') return (this.apps = this.apps.filter((a) => `${a.toLowerCase()}.exe` !== args[1] || this.stubborn.has(a))), ok()
    if (cmd === 'powershell.exe') return ok(JSON.stringify(this.apps.map((a, i) => ({ path: `C:\\Apps\\${a}.exe`, exe: a, name: a, window: true, mb: 900 - i, pids: [10 + i] }))))
    return ok()
  }
  async elevate(script: string): Promise<'yes' | 'no' | 'late'> {
    this.prompts.push(script)
    if (this.answer === 'yes')
      for (const m of script.matchAll(/sc\.exe config (\w+) start= ([\w-]+)/g)) {
        this.reg.set(`${SVC(m[1]!)}|Start`, m[2] === 'disabled' ? 4 : m[2] === 'demand' ? 3 : 2)
        if (m[2] === 'disabled') this.running.delete(m[1]!)
      }
    for (const m of script.matchAll(/Start-Service -Name (\w+)/g)) if (this.answer === 'yes') this.running.add(m[1]!)
    return this.answer
  }
  async launch(file: string): Promise<boolean> {
    this.launched.push(file)
    this.apps.push(/([^\\]+)\.exe$/.exec(file)![1]!)
    return true
  }
  look(): unknown {
    return { reg: Object.fromEntries([...this.reg].sort()), plan: this.plan, running: [...this.running].sort(), apps: [...this.apps].sort() }
  }
}

class FakeLines implements Lines {
  idle = ['a', 'b']
  busy = ['c']
  paused: string[] = []
  resumed: string[] = []
  calmed: boolean[] = []
  wsl = 0
  pauseIdle(): { paused: string[]; busy: string[] } {
    const p = this.idle.splice(0)
    this.paused.push(...p)
    return { paused: p, busy: [...this.busy] }
  }
  pauseDone(ids: string[]): { paused: string[]; busy: string[] } {
    const p = this.idle.filter((x) => ids.includes(x))
    this.idle = this.idle.filter((x) => !p.includes(x))
    this.paused.push(...p)
    return { paused: p, busy: this.busy.filter((x) => ids.includes(x)) }
  }
  resume(ids: string[]): void {
    this.resumed.push(...ids)
  }
  calm = async (on: boolean): Promise<void> => void this.calmed.push(on)
  inWsl = (): number => this.wsl
  live = (): number => this.idle.length + this.busy.length
}

const asleep = (): Awake => new Awake(() => null)
const make = (file: string, pc = new Pc(), lines = new FakeLines(), cpu = 'AMD Ryzen 7 9800X3D 8-Core Processor'): { m: Modes; pc: Pc; lines: FakeLines } => ({ m: new Modes(file, lines, cpu, () => {}, pc, asleep()), pc, lines })

describe('gaming mode on Windows', () => {
  it('changes what it says, behind one prompt, and puts every bit of it back', async () => {
    const { m, pc, lines } = make(tmp())
    const before = JSON.stringify(pc.look())
    expect(await m.set({ mode: 'game' })).toBe('Gaming mode is on: paused 2 lines.')
    expect(pc.plan).toBe(HIGH)
    expect(pc.reg.get(GAMEBAR)).toBe(1)
    expect(pc.reg.get(CAPTURE)).toBe(0)
    expect([...pc.running]).toEqual([])
    expect(pc.prompts).toHaveLength(1)
    expect(lines.paused).toEqual(['a', 'b'])
    const st = await m.state()
    expect(st.game.filter((i) => i.on).every((i) => i.active)).toBe(true)
    expect(st.game.find((i) => i.id === 'lines')!.note).toBe('Paused 2. 1 still busy; it pauses when done.')

    // The busy one finishes: it's paused then, and comes back with the others.
    lines.busy = []
    lines.idle = ['c', 'new']
    m.tick()
    expect(lines.paused).toEqual(['a', 'b', 'c'])

    expect(await m.set({ mode: 'normal' })).toBe('Back to your own settings.')
    expect(JSON.stringify(pc.look())).toBe(before)
    expect(pc.prompts).toHaveLength(2)
    expect(lines.resumed).toEqual(['a', 'b', 'c'])
    expect(lines.calmed).toEqual([true, false])
    expect((await m.state()).left).toEqual([])
  })

  it('survives a restart of Switchboard in between', async () => {
    const file = tmp()
    const a = make(file)
    const before = JSON.stringify(a.pc.look())
    await a.m.set({ mode: 'game' })
    const b = make(file, a.pc)
    expect(b.m.mode).toBe('game')
    expect(b.m.calm).toBe(true)
    await b.m.set({ mode: 'normal' })
    expect(JSON.stringify(a.pc.look())).toBe(before)
    expect(b.lines.resumed).toEqual(['a', 'b'])
  })

  it('leaves alone what you changed yourself meanwhile', async () => {
    const { m, pc } = make(tmp())
    await m.set({ mode: 'game' })
    pc.plan = 'a1841308-3541-4fab-bc81-f71556f20b4a'
    pc.reg.set(CAPTURE, 1)
    await m.set({ mode: 'normal' })
    expect(pc.plan).toBe('a1841308-3541-4fab-bc81-f71556f20b4a')
    expect(pc.reg.get(CAPTURE)).toBe(1)
  })

  it('changes nothing it wasn’t given permission for, and says so', async () => {
    const { m, pc } = make(tmp())
    pc.answer = 'no'
    expect(await m.set({ mode: 'game' })).toContain('Stop background services: permission wasn’t given.')
    const s = (await m.state()).game.find((i) => i.id === 'services')!
    expect(s).toMatchObject({ failed: true })
    expect(s.active).toBeUndefined()
    // Nothing to put back, so leaving doesn't ask.
    await m.set({ mode: 'normal' })
    expect(pc.prompts).toHaveLength(1)
  })

  it('keeps what it couldn’t put back, until it can', async () => {
    const { m, pc } = make(tmp())
    await m.set({ mode: 'game' })
    pc.answer = 'no'
    expect(await m.set({ mode: 'normal' })).toContain('couldn’t be put back')
    expect((await m.state()).left).toEqual(['Stop background services'])
    pc.answer = 'yes'
    await m.set({ mode: 'normal' })
    expect((await m.state()).left).toEqual([])
    expect(pc.reg.get(`${SVC('WSearch')}|Start`)).toBe(2)
  })

  it('leaves SysMain on when memory is short, and never names a service outside its list', async () => {
    const small = new Pc()
    small.memGb = 8
    const { m } = make(tmp(), small)
    await m.set({ mode: 'game' })
    expect(small.prompts[0]).not.toContain('SysMain')
    expect([...small.prompts[0]!.matchAll(/sc\.exe config (\w+)/g)].map((x) => x[1])).toEqual(['WSearch', 'DiagTrack', 'MapsBroker', 'InventorySvc'])
    await m.set({ mode: 'normal' })
    expect(small.reg.get(`${SVC('InventorySvc')}|Start`)).toBe(2)
    expect(small.running.has('SysMain')).toBe(true)
  })

  it('remembers a change whose prompt was answered late', async () => {
    const { m, pc } = make(tmp())
    pc.answer = 'late'
    await m.set({ mode: 'game' })
    // Allowed after we'd stopped waiting.
    pc.answer = 'yes'
    await pc.elevate(pc.prompts[0]!)
    await m.set({ mode: 'normal' })
    expect(pc.reg.get(`${SVC('SysMain')}|Start`)).toBe(2)
    expect(pc.running.has('SysMain')).toBe(true)
  })

  it('does only what’s switched on, and follows a switch while it’s on', async () => {
    const { m, pc, lines } = make(tmp())
    await m.set({ which: 'game', items: { services: false, lines: false, nonsense: true } })
    expect(pc.ran.filter((r) => /setactive|reg.exe add/.test(r))).toEqual([])
    await m.set({ mode: 'game' })
    expect(pc.prompts).toEqual([])
    expect(lines.paused).toEqual([])
    await m.set({ which: 'game', items: { power: false } })
    expect(pc.plan).toBe(BAL)
    await m.set({ which: 'game', items: { power: true } })
    expect(pc.plan).toBe(HIGH)
  })

  it('closes the programs you ticked, never by force, and opens them again', async () => {
    const { m, pc } = make(tmp())
    pc.stubborn.add('Discord')
    await m.set({ which: 'game', apps: ['chrome.exe', 'discord.exe', 'not-open.exe'] })
    expect(pc.apps).toContain('chrome')
    const said = await m.set({ mode: 'game' })
    expect(said).toContain('closed chrome')
    expect(said).toContain('Discord stayed open')
    expect(pc.ran.filter((r) => r.startsWith('taskkill')).join()).not.toContain('/F')
    await m.set({ mode: 'normal' })
    expect(pc.launched).toEqual(['C:\\Apps\\chrome.exe'])
  })

  it('never shuts WSL down under a working line', async () => {
    const { m, pc, lines } = make(tmp())
    lines.wsl = 1
    await m.set({ which: 'game', items: { wsl: true } })
    await m.set({ mode: 'game' })
    expect(pc.ran.some((r) => r.includes('--shutdown'))).toBe(false)
  })

  it('moves from gaming straight to work, with the lines back', async () => {
    const { m, pc, lines } = make(tmp())
    await m.set({ mode: 'game' })
    expect(await m.set({ mode: 'work' })).toBe('Work mode is on.')
    expect(pc.plan).toBe(BAL)
    expect(lines.resumed).toEqual(['a', 'b'])
    expect((await m.state()).work.find((i) => i.id === 'awake')).toMatchObject({ on: true, active: true })
  })

  it('starts from nothing with a damaged file', () => {
    const file = tmp()
    fs.writeFileSync(file, '{"mode":"game","saved":[1],')
    expect(make(file).m.mode).toBe('normal')
  })
})

describe('what reaches the administrator', () => {
  it('is only the services on the list, whatever the saved file says', () => {
    const bad = [{ name: 'WinDefend', start: 4, delayed: false, running: false }, { name: 'SysMain; calc', start: 2, delayed: false, running: true }]
    expect(servicesScript(bad, false)).toBe('')
    expect(servicesScript([{ name: 'WSearch', start: 2, delayed: true, running: true }], false)).toBe('sc.exe config WSearch start= delayed-auto | Out-Null; Start-Service -Name WSearch')
  })
})

describe('power plans', () => {
  const list = (active: string): ReturnType<typeof parsePlans> => parsePlans([[BAL, 'Balanced'], [HIGH, 'High performance'], ['469c0eda-67a7-4a8e-bb12-c57233f11b89', 'Ultimate Performance']].map(([id, n]) => `Power Scheme GUID: ${id}  (${n})${id === active ? ' *' : ''}`).join('\r\n'))
  it('keeps a fast plan, and uses Balanced for Ryzens with the cache on one half', () => {
    expect(bestPlan(list('469c0eda-67a7-4a8e-bb12-c57233f11b89'), 'AMD Ryzen 7 9800X3D')).toEqual({ note: 'Already on Ultimate Performance.' })
    expect(bestPlan(list(BAL), 'Intel(R) Core(TM) i9-14900K')).toEqual({ id: HIGH })
    expect(bestPlan(list(HIGH), 'AMD Ryzen 9 9950X3D 16-Core Processor')).toEqual({ id: BAL })
    expect(bestPlan(list(BAL), 'AMD Ryzen 9 7900X3D 12-Core Processor').note).toContain('Already on Balanced')
    expect(bestPlan(parsePlans(`GUID: ${BAL}  (Balanced) *`), 'Intel').id).toBeUndefined()
  })
})

describe('programs to offer', () => {
  it('leaves out Windows, Switchboard and what has no window', () => {
    const p = (o: object): object => ({ exe: 'x', name: '', window: true, mb: 1, pids: [1], ...o })
    const out = windowsApps(
      JSON.stringify([
        p({ path: 'C:\\Windows\\explorer.exe', exe: 'explorer' }),
        p({ path: 'C:\\Users\\me\\AppData\\Local\\Programs\\Switchboard\\Switchboard.exe', exe: 'Switchboard' }),
        p({ path: 'C:\\a\\chrome.exe', exe: 'chrome', name: 'Google Chrome', mb: 3754 }),
        p({ path: 'C:\\b\\OneDrive.exe', exe: 'OneDrive', window: false, mb: 90 }),
        p({ path: 'C:\\c\\nvcontainer.exe', exe: 'nvcontainer', window: false })
      ]),
      'C:\\x\\node.exe'
    )
    expect(out.map((a) => [a.id, a.name, a.mb])).toEqual([['chrome.exe', 'Google Chrome', 3754], ['onedrive.exe', 'OneDrive', 90]])
    expect(windowsApps('not json', '')).toEqual([])
  })
  it('adds a Mac app’s helpers to it', () => {
    const out = macApps(
      JSON.stringify([{ id: 'com.apple.finder', name: 'Finder', path: '/System/Library/CoreServices/Finder.app', pid: 1 }, { id: 'com.google.Chrome', name: 'Chrome', path: '/Applications/Google Chrome.app', pid: 9 }]),
      '102400 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n 204800 /Applications/Google Chrome.app/Contents/Frameworks/Helper\n 1 /usr/bin/x'
    )
    expect(out).toEqual([{ id: 'com.google.Chrome', name: 'Chrome', path: '/Applications/Google Chrome.app', mb: 300, pids: [9] }])
  })
})

describe('lines in gaming mode', () => {
  it('still pauses busy lines as they finish after the hub restarts, and says what came free', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-later-')), 'modes.json')
    const pc = new Pc()
    pc.wait = () => new Promise((r) => setTimeout(r, 50))
    const lines = Object.assign(new FakeLines(), { weigh: async () => ({ a: 1500, b: 1000, c: 600 }) })
    const { m } = make(file, pc, lines)
    await m.set({ mode: 'game' })
    const note = async (x: Modes): Promise<string | undefined> => (await x.state()).game.find((i) => i.id === 'lines')!.note
    expect(await note(m)).toBe('Paused 2, about 2.4 GB freed. 1 still busy; it pauses when done.')
    m.tick()
    expect(lines.paused).toEqual(['a', 'b'])
    // The finished one counts too, with what it held.
    const again = make(file, pc, lines).m
    lines.idle = lines.busy.splice(0)
    again.tick()
    expect(lines.paused).toEqual(['a', 'b', 'c'])
    expect(await note(again)).toBe('Paused 3, about 2.4 GB freed.')
    await again.set({ mode: 'normal' })
    expect(lines.resumed).toEqual(['a', 'b', 'c'])
  })
})
