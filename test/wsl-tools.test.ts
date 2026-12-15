import { describe, expect, it } from 'vitest'
import { decode, parseDistros, parseVersion, report, said, WslTools, type WslAnswer, type WslDeps, type WslLine } from '../src/main/hub/wsl-tools'

// Never a real wsl.exe: every test hands WslTools a fake runner, so nothing here can stop WSL.

const LIST = '  NAME              STATE           VERSION\r\n* Ubuntu            Running         2\r\n  docker-desktop    Stopped         2\r\n'
const VERSION = 'WSL version: 2.7.3.0\r\nKernel version: 6.6.114.1-1\r\nWSLg version: 1.0.73\r\nWindows version: 10.0.26300.10251\r\n'
const BROKEN = 'Catastrophic failure \r\nError code: Wsl/Service/E_UNEXPECTED\r\n'

type Script = Record<string, WslAnswer | ((n: number) => WslAnswer)>

function fake(script: Script, lines: WslLine[] = []) {
  const calls: string[] = []
  const notes: string[] = []
  const logs: string[] = []
  let rescans = 0
  const counts = new Map<string, number>()
  const deps: WslDeps = {
    run: async (args) => {
      const key = args.join(' ')
      calls.push(key)
      const n = (counts.get(key) ?? 0) + 1
      counts.set(key, n)
      const a = script[key]
      if (!a) throw new Error(`unexpected wsl.exe ${key}`)
      return typeof a === 'function' ? a(n) : a
    },
    available: () => true,
    lines: () => lines,
    log: (_p, kind, text) => logs.push(`${kind}: ${text}`),
    note: (t) => notes.push(t),
    rescan: () => void rescans++,
    logTail: () => ['2026-12-15T15:56:25.554Z WARN  wsl Catastrophic failure Error code: Wsl/Service/E_UNEXPECTED', '2026-12-15T15:56:26.000Z INFO  hub something else'],
    wait: async () => {}
  }
  return { tools: new WslTools(deps), deps, calls, notes, logs, rescans: () => rescans }
}

function line(id: string, resumable: boolean, inWsl = true): WslLine & { paused: boolean } {
  const l = {
    id,
    name: id,
    personId: 'me',
    inWsl,
    resumable,
    paused: false,
    pause() {
      l.paused = true
      l.inWsl = false
    }
  }
  return l
}

const ok = (out = ''): WslAnswer => ({ ok: true, out })
const failed = (out: string, code: number | string = 4294967295): WslAnswer => ({ ok: false, out, code })

describe('reading what wsl.exe says', () => {
  it('decodes its UTF-16 and plain UTF-8, dropping NULs and the byte-order mark', () => {
    expect(decode(Buffer.from('﻿' + BROKEN, 'utf16le'))).toBe(BROKEN)
    expect(decode(Buffer.from('hello from linux\n', 'utf8'))).toBe('hello from linux\n')
    expect(decode('C\0a\0t\0')).toBe('Cat')
    expect(decode(undefined)).toBe('')
  })

  it('reads the list, with the default starred', () => {
    expect(parseDistros(LIST)).toEqual([
      { name: 'Ubuntu', state: 'Running', version: 2, default: true },
      { name: 'docker-desktop', state: 'Stopped', version: 2 }
    ])
    expect(parseDistros('Windows Subsystem for Linux has no installed distributions.')).toEqual([])
  })

  it('reads the version and keeps every line of it', () => {
    const v = parseVersion(VERSION)
    expect(v.version).toBe('2.7.3.0')
    expect(v.details).toHaveLength(4)
    // Other languages: the first line still names WSL.
    expect(parseVersion('WSL-Version: 2.7.3.0\nKernelversion: 6.6').version).toBe('2.7.3.0')
  })

  it('says what went wrong in one short line', () => {
    expect(said(failed(BROKEN))).toBe('Catastrophic failure Error code: Wsl/Service/E_UNEXPECTED')
    expect(said({ ok: false, out: '', timedOut: true })).toBe('It took too long to answer.')
    expect(said({ ok: false, out: '', code: 'ENOENT' })).toMatch(/isn’t on this computer/)
    expect(said(failed('x'.repeat(500))).length).toBeLessThanOrEqual(300)
  })
})

describe('status', () => {
  it('only counts lines unless asked to check, and runs no wsl.exe for that', async () => {
    const f = fake({}, [line('a', true), line('b', false), line('c', true, false)])
    const s = await f.tools.status()
    expect(s).toMatchObject({ state: 'unknown', lines: 2, resumable: 1 })
    expect(f.calls).toEqual([])
  })

  it('answering: a new call works', async () => {
    const f = fake({ '--list --verbose': ok(LIST), '--version': ok(VERSION), '-e true': ok() })
    const s = await f.tools.status({ check: true })
    expect(s.state).toBe('ok')
    expect(s.version).toBe('2.7.3.0')
    expect(s.distros[0]).toMatchObject({ name: 'Ubuntu', default: true })
    expect(f.calls).toContain('-e true')
  })

  it('broken: the service fails every new call (the E_UNEXPECTED morning)', async () => {
    const f = fake({ '--list --verbose': failed(BROKEN), '--version': failed(BROKEN), '-e true': failed(BROKEN) }, [line('a', true)])
    const s = await f.tools.status({ check: true })
    expect(s).toMatchObject({ state: 'broken', said: 'Catastrophic failure Error code: Wsl/Service/E_UNEXPECTED', lines: 1, distros: [] })
  })

  it('stopped: looking doesn’t start it', async () => {
    const f = fake({ '--list --verbose': ok(LIST.replace('Running', 'Stopped')), '--version': ok(VERSION) })
    expect((await f.tools.status({ check: true })).state).toBe('stopped')
    expect(f.calls).not.toContain('-e true')
  })

  it('missing: no wsl.exe, or no Linux in it', async () => {
    const none = fake({ '--list --verbose': { ok: false, out: '', code: 'ENOENT' }, '--version': { ok: false, out: '', code: 'ENOENT' } })
    expect((await none.tools.status({ check: true })).state).toBe('missing')
    const empty = fake({ '--list --verbose': ok('Windows Subsystem for Linux has no installed distributions.'), '--version': ok(VERSION) })
    expect((await empty.tools.status({ check: true })).state).toBe('missing')
    const off = fake({})
    off.deps.available = () => false
    expect((await off.tools.status({ check: true })).state).toBe('missing')
    expect(off.calls).toEqual([])
  })

  it('a report for a bug: the state, what WSL said, its versions and only WSL’s log lines', async () => {
    const f = fake({ '--list --verbose': failed(BROKEN), '--version': ok(VERSION), '-e true': failed(BROKEN) })
    const s = await f.tools.status({ report: true })
    expect(s.report).toContain('State: not answering')
    expect(s.report).toContain('WSL said: Catastrophic failure')
    expect(s.report).toContain('Kernel version: 6.6.114.1-1')
    expect(s.report).toContain('WARN  wsl Catastrophic')
    expect(s.report).not.toContain('something else')
    expect(report({ state: 'ok', distros: [], details: [], lines: 0, resumable: 0, checkedAt: 0 }, [])).toMatch(/^WSL check from Switchboard, 1970-01-01 00:00:00 UTC\nState: answering/)
  })
})

describe('restart and shut down', () => {
  it('restart: pauses the lines that can resume, shuts down, wakes it, rescans', async () => {
    const a = line('a', true)
    const b = line('b', false)
    const elsewhere = line('w', true, false)
    const f = fake({ '--shutdown': ok(), '-e true': ok() }, [a, b, elsewhere])
    const msg = await f.tools.restart(true, { personId: 'me' })
    expect(a.paused).toBe(true)
    expect(b.paused).toBe(false) // a shell ends with WSL; there's nothing to pause
    expect(elsewhere.paused).toBe(false)
    expect(f.calls).toEqual(['--shutdown', '-e true'])
    expect(f.rescans()).toBe(1)
    expect(msg).toBe('WSL restarted and is answering. 1 line is paused with its conversation; resume it when you’re ready. 1 other line ended.')
    expect(f.logs).toContain('line.pause: Paused @a to restart WSL')
    expect(f.logs).toContain('wsl: Restarted WSL')
  })

  it('shut down: no waking it again', async () => {
    const f = fake({ '--shutdown': ok() })
    expect(await f.tools.restart(false, { personId: 'me' })).toBe('WSL is shut down. It starts again when a line needs it.')
    expect(f.calls).toEqual(['--shutdown'])
    expect(f.rescans()).toBe(0)
  })

  it('says so when WSL didn’t shut down, and doesn’t try to wake it', async () => {
    const f = fake({ '--shutdown': failed(BROKEN) })
    await expect(f.tools.restart(true, { personId: 'me' })).rejects.toThrow(/didn’t shut down. It said: Catastrophic failure/)
    expect(f.calls).toEqual(['--shutdown'])
    expect(f.notes.join()).toMatch(/shutdown failed/)
  })

  it('says so when it shut down but didn’t come back', async () => {
    const f = fake({ '--shutdown': ok(), '-e true': failed(BROKEN) })
    await expect(f.tools.restart(true, { personId: 'me' })).rejects.toThrow(/didn’t start again/)
    expect(f.rescans()).toBe(1)
  })

  it('one at a time, and status says one is under way', async () => {
    let release!: () => void
    const f = fake({ '-e true': ok() })
    f.deps.run = async (args) => {
      f.calls.push(args.join(' '))
      if (args[0] === '--shutdown') await new Promise<void>((r) => (release = r))
      return ok()
    }
    const first = f.tools.restart(true, { personId: 'me' })
    await new Promise((r) => setTimeout(r, 0))
    await expect(f.tools.restart(false, { personId: 'me' })).rejects.toThrow(/restarting already/)
    expect((await f.tools.status()).busy).toBe('restart')
    release()
    await first
    expect((await f.tools.status()).busy).toBeUndefined()
  })

  it('waits for paused lines to close before shutting down', async () => {
    const slow = line('s', true)
    slow.pause = () => void (slow.paused = true) // still closing
    let waits = 0
    const f = fake({ '--shutdown': ok(), '-e true': ok() }, [slow])
    f.deps.wait = async () => {
      if (++waits === 3) slow.inWsl = false
    }
    await f.tools.restart(true, { personId: 'me' })
    expect(waits).toBe(3)
    expect(f.calls[0]).toBe('--shutdown')
  })

  it('never anything but --shutdown to stop it', async () => {
    const f = fake({ '--shutdown': ok(), '-e true': ok() }, [line('a', true)])
    await f.tools.restart(true, { personId: 'me' })
    await f.tools.restart(false, { personId: 'me' })
    expect(f.calls.filter((c) => /terminate|unregister|-t\b/.test(c))).toEqual([])
  })
})
