import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Profile, Project } from '@shared/protocol'
import { COMMAND_PROMPT, withCommandPrompt } from '../src/main/hub/detect'
import { lineMemory, parseProcs, parsePs, PROC_LOOP, type Seen } from '../src/main/hub/line-memory'
import { projectLaunch } from '../src/main/hub/projects'
import { Asker, buildInfo, parseWinSample } from '../src/main/hub/resources'
import { runsInWsl } from '../src/main/hub/sides'

const owners = (roots: [number, string][], ...ids: string[]) => ({ roots: new Map(roots), ids: new Set([...roots.map((r) => r[1]), ...ids]) })

describe('memory per line', () => {
  it('adds up an agent and everything it started, and nothing else', () => {
    const m = lineMemory(
      [
        { pid: 10, ppid: 1, kb: 100 },
        { pid: 11, ppid: 10, kb: 20 },
        { pid: 12, ppid: 11, kb: 3 },
        { pid: 20, ppid: 1, kb: 1000 },
        { pid: 30, ppid: 1, kb: 5000 }
      ],
      owners([[10, 'a'], [20, 'b']])
    )
    expect(Object.fromEntries(m)).toEqual({ a: 123, b: 1000 })
  })

  it('goes by the line named in the environment, also inside another line’s tree', () => {
    const m = lineMemory(
      [
        { pid: 10, ppid: 1, kb: 1, mark: 'a' },
        { pid: 11, ppid: 10, kb: 10, mark: 'b' },
        // A hub someone runs inside line a: its lines aren't ours, so they count as a's.
        { pid: 12, ppid: 10, kb: 100, mark: 'elsewhere' },
        { pid: 13, ppid: 1, kb: 1000, mark: 'a' }
      ],
      owners([], 'a', 'b')
    )
    expect(Object.fromEntries(m)).toEqual({ a: 1101, b: 10 })
  })

  it('isn’t fooled by a reused id, and keeps a program whose parent ended', () => {
    const seen: Seen = new Map()
    const o = owners([[10, 'a']])
    const child = { pid: 12, ppid: 11, kb: 5, at: 3 }
    expect(lineMemory([{ pid: 10, ppid: 1, kb: 1, at: 1 }, { pid: 11, ppid: 10, kb: 1, at: 2 }, child], o, seen).get('a')).toBe(7)
    // 11 ended, and another program got its number later.
    expect(lineMemory([{ pid: 10, ppid: 1, kb: 1, at: 1 }, { pid: 11, ppid: 1, kb: 900, at: 9 }, child], o, seen).get('a')).toBe(6)
    // The line ended: what's left is nobody's.
    expect(lineMemory([child], owners([]), seen).size).toBe(0)
  })

  it('survives a loop of parents', () => {
    expect(lineMemory([{ pid: 1, ppid: 2, kb: 1 }, { pid: 2, ppid: 1, kb: 1 }], owners([[3, 'a']])).size).toBe(0)
  })

  it('reads what each system says', () => {
    expect(parseProcs('31529040 26383984 p=1:0:4168,20:1:204800, e=/proc/20/environ:SWITCHBOARD_SESSION=ab12,')).toEqual([
      { pid: 1, ppid: 0, kb: 4168 },
      { pid: 20, ppid: 1, kb: 204800, mark: 'ab12' }
    ])
    expect(parseProcs('31529040 26383984')).toBeUndefined()
    expect(parseProcs(null)).toBeUndefined()
    expect(parsePs('    1     0   9000\n  512     1 123456\nrubbish\n')).toEqual([
      { pid: 1, ppid: 0, kb: 9000 },
      { pid: 512, ppid: 1, kb: 123456 }
    ])
    expect(parseWinSample('{"gpus":[],"disks":[],"procs":[[8,4,100,7]]}')!.procs).toEqual([{ pid: 8, ppid: 4, kb: 100, at: 7 }])
  })

  it('reports both sides in MB, only for lines it found', () => {
    const i = buildInfo(
      { totalGb: 64, availGb: 30, gpus: [], disks: [], procs: [{ pid: 10, ppid: 1, kb: 307200 }], wslProcs: [{ pid: 10, ppid: 1, kb: 614400, mark: 'w' }] },
      { name: 'Windows', lines: { local: 2, wsl: 1 }, capGb: 0, wslCapGb: 0, owners: owners([[10, 'a'], [99, 'gone']], 'w') }
    )
    expect(i.lines).toEqual({ a: 300, w: 600 })
  })
})

describe.skipIf(!fs.existsSync('/proc/meminfo'))('the loop that reads them', () => {
  it('finds this very program by its environment', async () => {
    const a = new Asker(() => spawn('sh', ['-c', PROC_LOOP]))
    const child = spawn('sleep', ['30'], { env: { ...process.env, SWITCHBOARD_SESSION: 'test-line' } })
    try {
      await new Promise((r) => child.on('spawn', r))
      const procs = parseProcs(await a.ask(8000, 'p'))!
      expect(procs.find((p) => p.pid === child.pid)?.mark).toBe('test-line')
      expect(lineMemory(procs, owners([[process.pid, 'me']])).get('me')).toBeGreaterThan(10_000)
    } finally {
      child.kill()
      a.stop()
    }
  })
})

describe('Windows terminals', () => {
  const project = { id: 'p', name: 'site', path: '/home/me/site', display: '~/site', where: 'wsl', distro: 'Debian' } as Project
  const shell = (command: string, kind = 'shell'): Profile => ({ id: 'x', name: 'x', kind, command, args: [], color: '#fff', enabled: true })

  it('stay on Windows in a project whose files are in WSL', () => {
    const ps = projectLaunch(shell('pwsh.exe'), project)
    expect(ps).toMatchObject({ cwd: '\\\\wsl.localhost\\Debian\\home\\me\\site', profile: { command: 'pwsh.exe' } })
    // Command Prompt can't start in one.
    expect(projectLaunch(shell('cmd.exe'), project)).toMatchObject({ cwd: undefined, profile: { command: 'cmd.exe' } })
    expect(projectLaunch(shell('cmd.exe'), { ...project, where: 'local', path: 'C:\\x' }).cwd).toBe('C:\\x')
    expect(runsInWsl(shell('C:\\Windows\\System32\\cmd.exe'), project)).toBe(false)
  })

  it('leaves everything else there in WSL', () => {
    expect(projectLaunch(shell('/bin/zsh'), project).profile.command).toBe('wsl.exe')
    expect(runsInWsl(shell('claude', 'claude'), project)).toBe(true)
    expect(runsInWsl(shell('wsl.exe', 'wsl'))).toBe(true)
    expect(runsInWsl(shell('claude', 'claude'))).toBe(false)
  })

  it('adds Command Prompt once, at the end', () => {
    const had = [shell('pwsh.exe')]
    expect(withCommandPrompt(had)).toEqual([...had, COMMAND_PROMPT])
    expect(withCommandPrompt(withCommandPrompt(had))).toHaveLength(2)
    expect(withCommandPrompt([shell('C:\\Windows\\System32\\cmd.exe')])).toHaveLength(1)
  })
})
