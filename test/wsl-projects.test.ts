import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Project, ProjectRoot } from '../src/shared/protocol'
import { keepKnown, parseWslScan, WSL_SCAN, wslFailure } from '../src/main/hub/projects'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-wslscan-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const roots: ProjectRoot[] = [
  { where: 'wsl', path: '~/projects' },
  { where: 'local', path: '~/code' }
]
const project = (where: 'wsl' | 'local', display: string): Project => ({ id: `${where}:${display}`, name: path.posix.basename(display), path: display.replace('~', '/home/u'), display, where, changedAt: 1 }) as Project

describe('projects in WSL when WSL is in trouble', () => {
  it('takes wsl.exe’s own error for an error, not for an empty list', () => {
    const said = 'Catastrophic failure \r\nError code: Wsl/Service/E_UNEXPECTED\r\n'
    const utf16AsUtf8 = Buffer.from(said, 'utf16le').toString('utf8')
    expect(utf16AsUtf8).toContain('\0')
    expect(wslFailure({ code: 4294967295 }, utf16AsUtf8).message).toBe('Catastrophic failure Error code: Wsl/Service/E_UNEXPECTED')
    expect(wslFailure({ killed: true }, '').message).toBe('It took too long to answer.')
    expect(() => parseWslScan(utf16AsUtf8)).toThrow()
  })

  it('doesn’t take half an answer for the whole list', () => {
    expect(() => parseWslScan('H\t/home/u\nD\tUbuntu\nP\t/home/u/projects/a\t\t1\t .git\t\n')).toThrow()
  })

  it('keeps the projects known there, and only those', () => {
    const before = [project('wsl', '~/projects/a'), project('wsl', '~/projects-old/b'), project('local', '~/code/gone')]
    const now = [project('local', '~/code/c')]
    const ids = (l: Project[]): string[] => l.map((p) => p.id)
    expect(ids(keepKnown({ list: now, missing: [], wslError: 'x' }, before, roots))).toEqual(['local:~/code/c', 'wsl:~/projects/a'])
    expect(ids(keepKnown({ list: now, missing: [] }, before, roots))).toEqual(['local:~/code/c'])
    expect(ids(keepKnown({ list: now, missing: [], wslError: 'x' }, before, [{ where: 'wsl', path: '/home/u/projects/' }]))).toContain('wsl:~/projects/a')
  })

  it.skipIf(process.platform === 'win32')('reads the real script’s answer to the end', () => {
    fs.mkdirSync(path.join(tmp, 'projects/app/.git'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'projects/app/.git/HEAD'), 'ref: refs/heads/main\n')
    const out = execFileSync('bash', ['-c', WSL_SCAN, 'switchboard', '~/projects', '~/nowhere'], { encoding: 'utf8', env: { ...process.env, HOME: tmp } })
    const r = parseWslScan(out)
    expect(r.list.map((p) => [p.name, p.branch])).toEqual([['app', 'main']])
    expect(r.missing).toEqual([{ where: 'wsl', path: '~/nowhere' }])
  })
})

describe('paths an agent prints', () => {
  it('never asks another computer whether a file is there', async () => {
    const { onAnotherComputer } = await import('../src/main/hub/openables')
    for (const p of ['\\\\203.0.113.5\\share\\logo.png', '//203.0.113.5/share/a', '/\\server\\x', '\\\\?\\UNC\\server\\share', '\\\\wsl.localhost.evil.example\\x']) expect([p, onAnotherComputer(p)]).toEqual([p, true])
    for (const p of ['C:\\Users\\a.png', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a.png', '\\\\wsl$\\Ubuntu\\x', '/home/u/a.png']) expect([p, onAnotherComputer(p)]).toEqual([p, false])
  })
})
