import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditLog, verifyChain } from '../src/main/hub/audit'
import { gitError, parseBranches, parseWorktrees, validBranch, worktreeOf, worktreePath, worktreeSlug } from '../src/main/hub/git'

describe('git worktrees and branches', () => {
  it('reads `git worktree list --porcelain`', () => {
    const out = [
      'worktree /home/me/app',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree /home/me/app/.worktrees/feat-login',
      'HEAD 2222222222222222222222222222222222222222',
      'branch refs/heads/feat/login',
      'locked',
      '',
      'worktree /tmp/scratch',
      'HEAD 3333333333333333333333333333333333333333',
      'detached',
      ''
    ].join('\n')
    expect(parseWorktrees(out)).toEqual([
      { path: '/home/me/app', head: '1111111', branch: 'main', main: true },
      { path: '/home/me/app/.worktrees/feat-login', head: '2222222', branch: 'feat/login', main: false, locked: true },
      { path: '/tmp/scratch', head: '3333333', detached: true, main: false }
    ])
  })

  it('skips the bare entry of a bare repository', () => {
    expect(parseWorktrees('worktree /r.git\nbare\n\nworktree /r/main\nHEAD abcdef0123\nbranch refs/heads/main\n').map((w) => w.path)).toEqual(['/r/main'])
  })

  it('lists local branches first, then remote-only ones, newest first', () => {
    const out = ['refs/heads/old\t100', 'refs/heads/main\t300', 'refs/remotes/origin/HEAD\t300', 'refs/remotes/origin/main\t300', 'refs/remotes/origin/release\t200', 'refs/remotes/upstream/release\t250'].join('\n')
    expect(parseBranches(out)).toEqual([
      { name: 'main', at: 300_000 },
      { name: 'old', at: 100_000 },
      { name: 'release', at: 200_000, remote: 'origin/release' }
    ])
  })

  it('accepts real branch names and refuses option-like or broken ones', () => {
    for (const ok of ['main', 'feat/login', 'fix-12', 'v2.0', 'user/ada/try']) expect(validBranch(ok), ok).toBe(true)
    for (const bad of ['', '-f', '--orphan', 'a..b', 'a b', 'x~1', 'y^', 'z:', 'w?', 'q*', 'a/', '/a', 'a//b', 'x.lock', '.hidden', 'a/.b', '@', 'a@{1}', 'tab\tx'])
      expect(validBranch(bad), bad).toBe(false)
  })

  it('places new worktrees inside the repo, under .worktrees', () => {
    expect(worktreeSlug('feat/login page')).toBe('feat-login-page')
    expect(worktreePath('/home/me/app', 'feat/login', 'wsl')).toBe('/home/me/app/.worktrees/feat-login')
  })

  it('finds the worktree a folder belongs to, preferring the deepest', () => {
    const wts = [{ path: '/app' }, { path: '/app/.worktrees/x' }]
    expect(worktreeOf('/app/src', wts, 'wsl')?.path).toBe('/app')
    expect(worktreeOf('/app/.worktrees/x/src', wts, 'wsl')?.path).toBe('/app/.worktrees/x')
    expect(worktreeOf('/apple', wts, 'wsl')).toBeUndefined()
  })

  it('keeps the useful line of a git error', () => {
    expect(gitError("hint: blah\nfatal: invalid reference: nope\n")).toBe('invalid reference: nope')
  })
})

describe('audit log', () => {
  it('chains every record to the one before and notices tampering', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-audit-')), 'audit.jsonl')
    const log = new AuditLog(file)
    log.add('ada', { at: 1, kind: 'line.start', text: 'Started @claude' })
    log.add('sam', { at: 2, kind: 'line.start', text: 'Started @codex' })
    log.add('system', { at: 3, kind: 'remote', text: 'Turned on access' })
    expect(log.verify()).toBe(-1)
    // Each person sees only their own entries (plus system ones if asked), newest first.
    expect(log.list(['ada']).map((e) => e.text)).toEqual(['Started @claude'])
    expect(log.list(['ada', 'system']).map((e) => e.kind)).toEqual(['remote', 'line.start'])
    // A reopened log continues the same chain.
    new AuditLog(file).add('ada', { at: 4, kind: 'line.end', text: 'Ended' })
    expect(new AuditLog(file).verify()).toBe(-1)

    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    lines[1] = lines[1]!.replace('Started @codex', 'Started @nobody')
    fs.writeFileSync(file, lines.join('\n') + '\n')
    expect(new AuditLog(file).verify()).toBe(1)
    expect(verifyChain(lines.filter((_, i) => i !== 1).map((l) => JSON.parse(l)))).toBe(1)
  })
})
