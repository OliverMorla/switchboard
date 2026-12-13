import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  Asker,
  buildInfo,
  cpuBetween,
  disk,
  parseIoreg,
  parseNvidia,
  parseVmStat,
  parseWinSample,
  parseWslLine,
  placeName,
  ResourceMonitor,
  RESOURCES_HELPER,
  roomFor,
  type Around,
  type Raw,
  type Source
} from '../src/main/hub/resources'
import { PROC_LOOP } from '../src/main/hub/line-memory'
import { programSource } from '../src/main/winhelper'

const raw = (o: Partial<Raw> = {}): Raw => ({ totalGb: 61.4, availGb: 36, cpu: 12.4, gpus: [], disks: [], ...o })
const around = (o: Partial<Around> = {}): Around => ({ name: 'Windows', lines: { local: 2, wsl: 3 }, capGb: 16, capUsedGb: 3.2, wslCapGb: 32, ...o })
const env = (i: ReturnType<typeof buildInfo>, id: string) => i.envs.find((e) => e.id === id)!

describe('room for another line', () => {
  it('counts the least of what the cap and the computer have left', () => {
    const i = buildInfo(raw({ wsl: { totalGb: 31.3, availGb: 27 }, wslHeldGb: 6 }), around())
    expect(env(i, 'local')).toMatchObject({ usedGb: 25.4, totalGb: 61.4, capGb: 16, capUsedGb: 3.2, freeGb: 12.8, lines: 2, room: 'ok' })
    expect(env(i, 'local').note).toBe('Room for another line: 13 GB of memory left on Windows under the 16 GB cap.')
    expect(env(i, 'wsl')).toMatchObject({ usedGb: 4.3, totalGb: 31.3, capGb: 32, freeGb: 27, lines: 3, room: 'ok' })
    expect(i.cpu).toBe(12)
  })

  it('says a place is nearly full, and why', () => {
    const capped = env(buildInfo(raw(), around({ capUsedGb: 15.3 })), 'local')
    expect(capped.room).toBe('full')
    expect(capped.note).toBe('Nearly full: 0.7 GB of memory left on Windows under the 16 GB cap. Let a line finish, or stop one, before opening another.')
    // Over the cap already (it was lowered): nothing left, not less than nothing.
    expect(env(buildInfo(raw(), around({ capUsedGb: 20 })), 'local').freeGb).toBe(0)
    // WSL has room inside, but the computer (a game, say) hasn't.
    const wsl = env(buildInfo(raw({ availGb: 2, wsl: { totalGb: 31.3, availGb: 27 }, wslHeldGb: 5.3 }), around()), 'wsl')
    expect(wsl).toMatchObject({ freeGb: 3, room: 'tight' })
    expect(wsl.note).toBe('Getting full: 3 GB of memory left in WSL, because the whole computer is short of it. One more line fits, but a build or test run may not.')
  })

  it('doesn’t call a small, mostly empty place tight', () => {
    expect(roomFor(3, 8)).toBe('ok')
    expect(roomFor(1.8, 8)).toBe('tight')
    expect(roomFor(3, 64)).toBe('tight')
    expect(roomFor(1.4, 64)).toBe('full')
  })

  it('knows WSL that is stopped, only seen from outside, or not there', () => {
    const off = env(buildInfo(raw(), around({ lines: { local: 0, wsl: 0 } })), 'wsl')
    expect(off).toMatchObject({ running: false, usedGb: 0, totalGb: 32, freeGb: 32, room: 'ok' })
    // No size set: WSL takes half the computer's.
    expect(env(buildInfo(raw(), around({ wslCapGb: 0 })), 'wsl')).toMatchObject({ totalGb: 30.7 })
    // Its machine holds 30 GB, mostly old caches: not "full".
    expect(env(buildInfo(raw({ wslHeldGb: 30 }), around({ lines: { local: 0, wsl: 0 } })), 'wsl')).toMatchObject({ running: true, usedGb: 30, room: 'ok' })
    expect(buildInfo(raw(), around({ wslCapGb: null })).envs.map((e) => e.id)).toEqual(['local'])
  })

  it('leaves out what a computer doesn’t have', () => {
    const i = buildInfo(raw({ cpu: undefined }), around({ name: 'macOS', capGb: 0, capUsedGb: undefined, wslCapGb: null }))
    expect('cpu' in i).toBe(false)
    expect('capGb' in i.envs[0]!).toBe(false)
    expect(i.envs[0]!.note).toBe('Room for another line: 36 GB of memory left on this Mac.')
    expect([placeName('win32', false), placeName('darwin', false), placeName('linux', true), placeName('linux', false)]).toEqual(['Windows', 'macOS', 'WSL', 'Linux'])
  })
})

describe('reading the tools', () => {
  it('reads the Windows helper, and drops the copies virtual displays make of a card', () => {
    // Taken from a real PC: one RTX listed three times, plus built-in graphics.
    const s = parseWinSample(
      '{"cpu":7.7,"gpus":[{"name":"NVIDIA GeForce RTX 5070 Ti","pct":0.6,"used":2368167936,"total":16771973120},{"name":"AMD Radeon(TM) Graphics","pct":0,"used":10371072,"total":2119974912},{"name":"NVIDIA GeForce RTX 5070 Ti","pct":0,"used":0,"total":16771973120},{"name":"NVIDIA GeForce RTX 5070 Ti","pct":0,"used":0,"total":16771973120}],"disks":[{"name":"C:","total":999073771520,"free":186144161792}],"wsl":4283703296}'
    )!
    expect(s.gpus).toEqual([
      { name: 'NVIDIA GeForce RTX 5070 Ti', pct: 1, usedGb: 2.2, totalGb: 15.6 },
      { name: 'AMD Radeon(TM) Graphics', pct: 0 }
    ])
    expect(s.disks).toEqual([{ name: 'C:', usedGb: 757.1, totalGb: 930.5 }])
    expect(s).toMatchObject({ cpu: 7.7, wslHeldGb: 4 })
    expect(parseWinSample('{}')).toEqual({ gpus: [], disks: [] })
    expect(parseWinSample('Access is denied.')).toBeNull()
    // One idle card isn't a copy of anything, and two real ones both count.
    const idle = (used: number) => ({ name: 'X', pct: 0, used, total: 8 * 1024 ** 3 })
    expect(parseWinSample(JSON.stringify({ gpus: [idle(0)] }))!.gpus).toHaveLength(1)
    expect(parseWinSample(JSON.stringify({ gpus: [idle(0), idle(0)] }))!.gpus).toHaveLength(1)
    expect(parseWinSample(JSON.stringify({ gpus: [idle(5), idle(5)] }))!.gpus).toHaveLength(2)
  })

  it('reads nvidia-smi, ioreg and vm_stat', () => {
    expect(parseNvidia('0, NVIDIA GeForce RTX 5070 Ti, 31, 1, 2254, 16303')).toEqual({ index: 0, gpu: { name: 'NVIDIA GeForce RTX 5070 Ti', pct: 1, temp: 31, usedGb: 2.2, totalGb: 15.9 } })
    expect(parseNvidia('1, Tesla T4, [N/A], [N/A], [N/A], [N/A]')).toEqual({ index: 1, gpu: { name: 'Tesla T4' } })
    expect(parseNvidia('NVIDIA-SMI has failed because it couldn’t talk to the driver')).toBeNull()
    expect(parseIoreg('+-o AGXAcceleratorG16X  <class AGXAcceleratorG16X>\n    {\n      "model" = "Apple M4 Max"\n      "PerformanceStatistics" = {"In use system memory"=812,"Device Utilization %"=27,"Tiler Utilization %"=3}\n    }\n')).toEqual([{ name: 'Apple M4 Max', pct: 27 }])
    expect(parseIoreg('')).toEqual([])
    const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               10.\nPages wired down:                     131072.\nPages purgeable:                       65536.\nAnonymous pages:                      589824.\nPages occupied by compressor:          131072.\n'
    expect(parseVmStat(vm)).toBe(12)
    expect(parseVmStat('')).toBeNull()
    expect(parseWslLine('32213852 28843212')).toEqual({ totalGb: 32213852 / 1024 ** 2, availGb: 28843212 / 1024 ** 2 })
    expect(parseWslLine(null)).toBeUndefined()
    expect(cpuBetween({ idle: 100, all: 200 }, { idle: 130, all: 300 })).toBe(70)
    expect(cpuBetween({ idle: 1, all: 1 }, { idle: 1, all: 1 })).toBeUndefined()
  })

  it('has a Windows helper that is a program of its own', () => {
    expect(RESOURCES_HELPER.source).toContain('public static void Main()')
    expect(programSource(RESOURCES_HELPER).split('\n')[0]).toMatch(/^using /)
    expect(RESOURCES_HELPER.ps).toContain('[SbRes]::Sample()')
    // Double quotes would have to survive Windows' command line.
    expect(PROC_LOOP).not.toContain('"')
  })
})

describe.skipIf(!fs.existsSync('/proc/meminfo'))('the shell that answers for WSL', () => {
  it('answers a line for a line, and ends with its input', async () => {
    let p!: ReturnType<typeof spawn>
    let ended!: Promise<unknown>
    const a = new Asker(() => {
      p = spawn('sh', ['-c', PROC_LOOP])
      ended = new Promise((r) => p.on('exit', r))
      return p
    })
    for (let i = 0; i < 3; i++) expect(parseWslLine(await a.ask())!.totalGb).toBeGreaterThan(0.5)
    p.stdin!.end()
    await ended
    expect(await a.ask()).toBeNull() // Not again right away.
    a.stop()
  })

  it('gives up on a program that doesn’t answer', async () => {
    const a = new Asker(() => spawn('sleep', ['5']))
    const at = Date.now()
    expect(await a.ask(100)).toBeNull()
    expect(Date.now() - at).toBeLessThan(2000)
    expect(await new Asker(() => spawn('/no/such/program')).ask()).toBeNull()
  })
})

describe('disks', () => {
  it('lists drives, not folders kept in memory', async () => {
    expect((await disk('/', '/'))!.totalGb).toBeGreaterThan(0)
    expect(await disk('/no/such/folder', 'x')).toBeNull()
    if (fs.existsSync('/dev/shm')) expect(await disk('/dev/shm', 'shm')).toBeNull()
  })
})

describe('the sampler', () => {
  const setup = (a: Partial<Around> = {}) => {
    const s = { taken: [] as { wslLines: number; asked: boolean }[], stopped: 0 }
    const source: Source = { sample: (o) => (s.taken.push(o), Promise.resolve(raw({ availGb: 30 - s.taken.length }))), stop: () => void s.stopped++ }
    return { s, m: new ResourceMonitor(() => around(a), { every: 1000, linger: 5000, source }) }
  }

  it('samples once for everyone, only while someone watches, and lets go soon after', async () => {
    vi.useFakeTimers()
    try {
      const { s, m } = setup()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(s.taken).toHaveLength(0)
      const [a, b] = [{}, {}]
      const got: number[] = []
      m.watch(a, () => got.push(1))
      m.watch(b, () => got.push(2))
      await vi.advanceTimersByTimeAsync(2500)
      expect(s.taken).toHaveLength(3)
      expect(got).toEqual([1, 2, 1, 2, 1, 2])
      // An agent asking meanwhile gets a look of its own: it may have just opened a line.
      await m.read()
      expect(s.taken).toHaveLength(4)
      m.unwatch(a)
      m.unwatch(b)
      await vi.advanceTimersByTimeAsync(4000)
      expect(s.stopped).toBe(0)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(s.taken).toHaveLength(4)
      expect(s.stopped).toBe(1)
      // And again later.
      m.watch(a, () => got.push(3))
      await vi.advanceTimersByTimeAsync(10)
      expect(got.at(-1)).toBe(3)
      m.close()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(s.taken).toHaveLength(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes one look when asked, and looks inside WSL then even if a watcher hadn’t', async () => {
    const { s, m } = setup({ lines: { local: 1, wsl: 0 } })
    m.watch({}, () => {})
    await m.read()
    expect(s.taken).toEqual([
      { wslLines: 0, asked: false },
      { wslLines: 0, asked: true }
    ])
    m.close()
  })

  it('keeps going after a sample fails', async () => {
    vi.useFakeTimers()
    try {
      let n = 0
      const m = new ResourceMonitor(() => around(), { every: 1000, source: { sample: () => (++n === 1 ? Promise.reject(new Error('no')) : Promise.resolve(raw())), stop: () => {} } })
      const got: number[] = []
      m.watch({}, (i) => got.push(i.envs.length))
      await vi.advanceTimersByTimeAsync(1500)
      expect(got).toEqual([2])
      m.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
