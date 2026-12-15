import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { AgentMemoryCap, applyWslDefault, ensureReclaim, MEMORY_HELPER, parseHelperLine, parseMeminfo, parseSize, setWslMemory, sharedDefaultFor, sharedWindowsLimit, windowsDefaultFor, withReclaim, withWslMemory, wslCapGb, wslDefaultFor, wslMemoryOf, wslPending } from '../src/main/hub/memory'
import { withOptions } from '../src/main/hub/config'
import { programSource } from '../src/main/winhelper'

describe('.wslconfig memory', () => {
  it('reads sizes the way WSL writes them', () => {
    expect(parseSize('32GB')).toBe(32)
    expect(parseSize('8G')).toBe(8)
    expect(parseSize(' 512MB ')).toBe(0.5)
    expect(parseSize('1TB')).toBe(1024)
    expect(parseSize('lots')).toBeNull()
  })

  it('finds memory= only in [wsl2]', () => {
    const text = '[wsl2]\r\nmemory=32GB\r\nnetworkingMode=mirrored\r\n'
    expect(wslMemoryOf(text)).toBe(32)
    expect(wslMemoryOf('[experimental]\nmemory=8GB\n')).toBe(0)
    expect(wslMemoryOf('')).toBe(0)
    expect(wslMemoryOf('[WSL2]\n  memory = 24GB  # for games\n')).toBe(24)
  })

  it('changes the memory line and keeps everything else, line endings included', () => {
    const text = '[wsl2]\r\nmemory=32GB\r\nnetworkingMode=mirrored\r\ndnsTunneling=true\r\n'
    expect(withWslMemory(text, 24)).toBe('[wsl2]\r\nmemory=24GB\r\nnetworkingMode=mirrored\r\ndnsTunneling=true\r\n')
    expect(withWslMemory(text, 0)).toBe('[wsl2]\r\nnetworkingMode=mirrored\r\ndnsTunneling=true\r\n')
  })

  it('adds the line, or the section, when missing', () => {
    expect(withWslMemory('[wsl2]\nprocessors=8\n', 16)).toBe('[wsl2]\nmemory=16GB\nprocessors=8\n')
    expect(withWslMemory('[experimental]\nautoMemoryReclaim=gradual\n', 16)).toBe('[experimental]\nautoMemoryReclaim=gradual\n\n[wsl2]\nmemory=16GB\n')
    expect(withWslMemory('', 16)).toBe('[wsl2]\nmemory=16GB\n')
    expect(withWslMemory('[experimental]\nx=1\n', 0)).toBe('[experimental]\nx=1\n')
  })

  it('only touches [wsl2] when another section also has memory=', () => {
    const text = '[other]\nmemory=1GB\n[wsl2]\nswap=0\n'
    expect(withWslMemory(text, 20)).toBe('[other]\nmemory=1GB\n[wsl2]\nmemory=20GB\nswap=0\n')
  })

  it('leaves one memory= line when a file has several', () => {
    expect(withWslMemory('[wsl2]\nswap=0\nmemory=8GB\nmemory=12GB\n', 32)).toBe('[wsl2]\nswap=0\nmemory=32GB\n')
    expect(withWslMemory('[wsl2]\nmemory=8GB\nswap=0\nmemory=12GB\n', 0)).toBe('[wsl2]\nswap=0\n')
  })

  it('starts with 16 GB for Windows and 32 GB for WSL, and less on smaller computers', () => {
    // [memory Windows reports, lines on Windows, WSL (0: WSL keeps its own half)]
    const table: [number, number, number][] = [
      [127.2, 16, 32],
      [61.4, 16, 32],
      [63.7, 16, 32],
      [47.3, 12, 0],
      [31.4, 8, 0],
      [15.3, 8, 0],
      [7.8, 4, 0]
    ]
    for (const [total, win, wsl] of table) expect([total, windowsDefaultFor(total), wslDefaultFor(total)]).toEqual([total, win, wsl])
  })

  it('shares three quarters of the memory between Windows lines and WSL', () => {
    const table: [number, number][] = [
      [127.2, 96],
      [61.4, 48],
      [47.3, 32],
      [31.4, 24],
      [15.3, 12],
      [7.8, 4]
    ]
    for (const [total, shared] of table) expect([total, sharedDefaultFor(total)]).toEqual([total, shared])
  })

  it('gives lines on Windows what WSL leaves of the budget, never less than 4 GB', () => {
    expect(sharedWindowsLimit(48, 0)).toBe(48)
    expect(sharedWindowsLimit(48, 12.3)).toBe(35.5)
    expect(sharedWindowsLimit(48, 45)).toBe(4)
    expect(sharedWindowsLimit(48, 60)).toBe(4)
    expect(sharedWindowsLimit(48, -1)).toBe(48)
    expect(sharedWindowsLimit(0, 10)).toBe(0)
  })

  it('asks WSL to give back its cache, once, and keeps anyone’s own choice', () => {
    expect(withReclaim('[wsl2]\nmemory=32GB\n')).toBe('[wsl2]\nmemory=32GB\n\n[experimental]\nautoMemoryReclaim=dropCache\n')
    expect(withReclaim('')).toBe('[experimental]\nautoMemoryReclaim=dropCache\n')
    expect(withReclaim('[experimental]\r\nsparseVhd=true\r\n\r\n[wsl2]\r\nmemory=8GB')).toBe('[experimental]\r\nsparseVhd=true\r\nautoMemoryReclaim=dropCache\r\n\r\n[wsl2]\r\nmemory=8GB')
    const mine = '[experimental]\nautoMemoryReclaim=gradual\n'
    expect(withReclaim(mine)).toBe(mine)
    expect(withReclaim(withReclaim('[wsl2]\n'))).toBe(withReclaim('[wsl2]\n'))
    // In [wsl2] it means nothing to WSL, so it doesn't count.
    expect(withReclaim('[wsl2]\nautoMemoryReclaim=gradual\n')).toContain('[experimental]\nautoMemoryReclaim=dropCache')
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-reclaim-')), '.wslconfig')
    fs.writeFileSync(file, '[wsl2]\nmemory=32GB\nnetworkingMode=mirrored\n')
    setWslMemory(48, file)
    expect(ensureReclaim(file)).toBe(true)
    expect(ensureReclaim(file)).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe('[wsl2]\nmemory=48GB\nnetworkingMode=mirrored\n\n[experimental]\nautoMemoryReclaim=dropCache\n')
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  })

  it('keeps a cap someone picked, “no cap” included, and only fills in what was never picked', () => {
    expect(withOptions({ memoryWindowsGb: 0 }).memoryWindowsGb).toBe(0)
    expect(withOptions({ memoryWindowsGb: 24 }).memoryWindowsGb).toBe(24)
    expect(withOptions({}).memoryWindowsGb).toBeUndefined()
  })

  describe('the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-wsl-'))
    const file = path.join(dir, '.wslconfig')
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

    it('gets the default only when it says nothing about memory', () => {
      fs.writeFileSync(file, '[wsl2]\nnetworkingMode=mirrored\n')
      expect(applyWslDefault(61.4, file)).toBe(32)
      expect(fs.readFileSync(file, 'utf8')).toBe('[wsl2]\nmemory=32GB\nnetworkingMode=mirrored\n')
      // A size someone chose stays, and so does a line WSL can't read (it's theirs to fix).
      for (const text of ['[wsl2]\nmemory=40GB\n', '[wsl2]\nmemory=50%\n']) {
        fs.writeFileSync(file, text)
        expect(applyWslDefault(61.4, file)).toBe(0)
        expect(fs.readFileSync(file, 'utf8')).toBe(text)
      }
      // Too small a computer: nothing written.
      fs.writeFileSync(file, '')
      expect(applyWslDefault(31.4, file)).toBe(0)
      expect(fs.readFileSync(file, 'utf8')).toBe('')
      fs.rmSync(file)
      expect(applyWslDefault(61.4, file)).toBe(32)
      expect(wslCapGb(file)).toBe(32)
    })

    it('keeps its encoding', () => {
      fs.writeFileSync(file, Buffer.from('\ufeff[wsl2]\r\nprocessors=8\r\n', 'utf16le'))
      setWslMemory(16, file)
      expect(fs.readFileSync(file).toString('utf16le')).toBe('\ufeff[wsl2]\r\nmemory=16GB\r\nprocessors=8\r\n')
      fs.writeFileSync(file, Buffer.from('# caf\xe9\n[wsl2]\nswap=0\n', 'latin1'))
      setWslMemory(16, file)
      expect(fs.readFileSync(file).toString('latin1')).toBe('# caf\xe9\n[wsl2]\nmemory=16GB\nswap=0\n')
    })

    it('stays a link when it is one', () => {
      const real = path.join(dir, 'dotfiles.wslconfig')
      fs.writeFileSync(real, '[wsl2]\n')
      fs.rmSync(file, { force: true })
      fs.symlinkSync(real, file)
      setWslMemory(20, file)
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true)
      expect(fs.readFileSync(real, 'utf8')).toBe('[wsl2]\nmemory=20GB\n')
      fs.rmSync(file)
    })

    it('is never replaced when it can’t be read', () => {
      const folder = path.join(dir, 'unreadable')
      fs.mkdirSync(folder)
      expect(() => setWslMemory(16, folder)).toThrow()
      expect(() => applyWslDefault(61.4, folder)).toThrow()
      expect(fs.statSync(folder).isDirectory()).toBe(true)
    })
  })

  it('reads /proc/meminfo', () => {
    expect(parseMeminfo('MemTotal:       32213852 kB\nMemFree:  100 kB\nMemAvailable:   28843212 kB\n')).toEqual({ totalGb: 32213852 / 1024 ** 2, availGb: 28843212 / 1024 ** 2 })
    expect(parseMeminfo('')).toBeNull()
  })

  it('knows when WSL is still on its old size', () => {
    // memory=32GB shows up as about 31.3 GB inside WSL: applied.
    expect(wslPending(32, 31.3, 61.4)).toBe(false)
    expect(wslPending(24, 31.3, 61.4)).toBe(true)
    // No cap: WSL takes half.
    expect(wslPending(0, 30.2, 61.4)).toBe(false)
    expect(wslPending(16, undefined, 61.4)).toBe(false)
  })
})

describe('the Windows memory helper', () => {
  it('is a program of its own with a Main, named for what it does', () => {
    expect(MEMORY_HELPER.title).toBe('Switchboard memory cap')
    expect(MEMORY_HELPER.source).toContain('public static void Main()')
    expect(programSource(MEMORY_HELPER).split('\n')[0]).toMatch(/^using /)
    // A hard limit on the whole job's commit, never kill-on-close: agents outlive a helper crash.
    expect(MEMORY_HELPER.source).toContain('JOB_MEMORY = 0x200')
    expect(MEMORY_HELPER.source).not.toMatch(/KILL_ON_JOB_CLOSE|0x2000\b/)
  })

  it('reads what WSL holds', () => {
    expect(parseHelperLine('wsl 12884901888')).toEqual({ k: 'wsl', bytes: 12884901888 })
    expect(parseHelperLine('wsl 0')).toEqual({ k: 'wsl', bytes: 0 })
    expect(parseHelperLine('wsl x')).toBeNull()
    expect(MEMORY_HELPER.source).toContain('case "wsl": SbMem.Say(SbMem.Wsl())')
    expect(MEMORY_HELPER.ps).toContain("'wsl' { [SbMem]::Say([SbMem]::Wsl()) }")
  })

  it('reads its replies', () => {
    expect(parseHelperLine('ready ok')).toEqual({ k: 'ready', ok: true })
    expect(parseHelperLine('limit err 5')).toEqual({ k: 'limit', ok: false, err: '5' })
    expect(parseHelperLine('usage 3221225472 4294967296 7\r')).toEqual({ k: 'usage', used: 3221225472, peak: 4294967296, count: 7 })
    expect(parseHelperLine('usage x y z')).toBeNull()
    expect(parseHelperLine('err Access is denied')).toEqual({ k: 'err', err: 'Access is denied' })
    expect(parseHelperLine('')).toBeNull()
  })

  it('does nothing away from Windows', async () => {
    const cap = new AgentMemoryCap(() => [1234], 'linux')
    expect(cap.supported).toBe(false)
    cap.setLimit(32)
    cap.add(1234)
    expect(cap.limitGb).toBe(32)
    expect(await cap.usage()).toBeNull()
    cap.close()
  })

  /** A stand-in for the helper program: what the hub wrote to it, and a way to make it die. */
  const fakeHelper = () => {
    const runs: { wrote: string[]; die: () => void; say: (s: string) => void }[] = []
    const spawn = (): ChildProcessWithoutNullStreams => {
      const p = new EventEmitter() as ChildProcessWithoutNullStreams & { exitCode: number | null }
      const wrote: string[] = []
      const stdout = new PassThrough()
      p.exitCode = null
      Object.assign(p, { stdout, kill: () => true, stdin: new Writable({ write: (d, _e, cb) => (wrote.push(...String(d).trim().split('\n')), cb()) }) })
      runs.push({ wrote, say: (x) => stdout.write(`${x}\n`), die: () => ((p.exitCode = 1), p.emit('exit', 1, null)) })
      return p
    }
    return { runs, spawn }
  }

  it('puts every running line under the cap, also those started while it was off', () => {
    const { runs, spawn } = fakeHelper()
    const pids = [11]
    const cap = new AgentMemoryCap(() => pids, 'win32', () => 'C:\\data', spawn)
    cap.setLimit(0)
    expect(runs).toHaveLength(0)
    cap.setLimit(16)
    expect(runs[0]!.wrote[0]).toMatch(/^open Local\\SwitchboardLines-[0-9a-f]{16}$/)
    expect(runs[0]!.wrote.slice(1)).toEqual([`limit ${16 * 1024 ** 3}`, 'add 11'])
    cap.setLimit(0)
    pids.push(22)
    cap.add(22) // No cap: nothing to join.
    cap.setLimit(8)
    expect(runs[0]!.wrote.slice(3)).toEqual(['limit 0', `limit ${8 * 1024 ** 3}`, 'add 11', 'add 22'])
    cap.close()
  })

  it('comes back when its helper dies, into the same job, without taking the hub down', async () => {
    vi.useFakeTimers()
    try {
      const { runs, spawn } = fakeHelper()
      const cap = new AgentMemoryCap(() => [11], 'win32', () => 'C:\\data', spawn)
      cap.setLimit(16)
      const asked = cap.usage()
      runs[0]!.die()
      expect(await asked).toBeNull()
      vi.advanceTimersByTime(31_000)
      expect(runs).toHaveLength(2)
      expect(runs[1]!.wrote).toEqual(runs[0]!.wrote.filter((x) => x !== 'usage'))
      // Closed on purpose: stays away.
      cap.close()
      runs[1]!.die()
      vi.advanceTimersByTime(120_000)
      expect(runs).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
