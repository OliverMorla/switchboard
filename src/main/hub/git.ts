import { execFile } from 'node:child_process'
import path from 'node:path'
import type { GitBranch, GitWorktree } from '../../shared/protocol'
import { childEnv, which } from './env'

export interface GitResult {
  ok: boolean
  out: string
  err: string
}

/**
 * `git status` for looking only. Without the flag it also refreshes the index, taking its lock, and
 * an agent committing at that moment fails with "index.lock exists".
 */
export const STATUS = ['--no-optional-locks', 'status', '--porcelain=v1', '-b']

/** Run git in `dir`, on this machine or inside WSL. Arguments never pass through a shell. */
export function runGit(where: 'local' | 'wsl', dir: string, args: string[], o: { distro?: string; timeout?: number } = {}): Promise<GitResult> {
  const local = which('git')
  if (where === 'local' && !local) return Promise.resolve({ ok: false, out: '', err: 'Git isn’t installed on this computer.' })
  const [file, argv] =
    where === 'wsl' ? ['wsl.exe', [...(o.distro ? ['-d', o.distro] : []), '-e', 'git', '-C', dir, ...args]] : [local!, ['-C', dir, ...args]]
  return new Promise((resolve) => {
    execFile(file, argv, { timeout: o.timeout ?? 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: childEnv() }, (err, out, errOut) =>
      resolve({ ok: !err, out: String(out), err: String(errOut || (err as Error | null)?.message || '').trim() })
    )
  })
}

/** `git worktree list --porcelain` → worktrees, main first. */
export function parseWorktrees(out: string): Omit<GitWorktree, 'here' | 'lines'>[] {
  const list: (Omit<GitWorktree, 'here' | 'lines'> & { bare?: boolean })[] = []
  for (const block of out.replace(/\r/g, '').split(/\n\n+/)) {
    const wt: Omit<GitWorktree, 'here' | 'lines'> & { bare?: boolean } = { path: '', main: list.length === 0 }
    for (const line of block.split('\n')) {
      const [k, ...rest] = line.split(' ')
      const v = rest.join(' ')
      if (k === 'worktree') wt.path = v
      else if (k === 'branch') wt.branch = v.replace(/^refs\/heads\//, '')
      else if (k === 'HEAD') wt.head = v.slice(0, 7)
      else if (k === 'detached') wt.detached = true
      else if (k === 'bare') wt.bare = true
      else if (k === 'locked') wt.locked = true
      else if (k === 'prunable') wt.prunable = true
    }
    if (wt.path) list.push(wt)
  }
  // A bare repository has no files to work in; its worktrees are what count.
  return list.filter((w) => !w.bare).map(({ bare: _bare, ...w }) => w)
}

/**
 * `git for-each-ref --format=%(refname)%09%(committerdate:unix) refs/heads refs/remotes`
 * → local branches, then remote ones that have no local branch yet. Newest first.
 */
export function parseBranches(out: string, max = 120): GitBranch[] {
  const local: GitBranch[] = []
  const remote: GitBranch[] = []
  for (const line of out.replace(/\r/g, '').split('\n')) {
    const [ref, ts] = line.split('\t')
    if (!ref) continue
    const at = (Number(ts) || 0) * 1000
    if (ref.startsWith('refs/heads/')) local.push({ name: ref.slice(11), at })
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
      const full = ref.slice(13)
      const name = full.slice(full.indexOf('/') + 1)
      if (name) remote.push({ name, at, remote: full })
    }
  }
  const have = new Set(local.map((b) => b.name))
  const seen = new Set<string>()
  const extra = remote.filter((b) => !have.has(b.name) && !seen.has(b.name) && seen.add(b.name))
  const byDate = (a: GitBranch, b: GitBranch): number => b.at - a.at
  return [...local.sort(byDate), ...extra.sort(byDate)].slice(0, max)
}

/** Branch names git would accept, minus anything that could read as an option. */
export function validBranch(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    !/^[-./]|[/.]$|\.\.|\/\/|@\{|\.lock$|[\x00-\x20\x7f~^:?*[\\]/.test(name) &&
    name !== '@' &&
    !name.split('/').some((p) => p.startsWith('.'))
  )
}

/** Folder-safe name for a branch's worktree: `feature/login` → `feature-login`. */
export const worktreeSlug = (branch: string): string =>
  branch
    .replace(/[^\w.-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60) || 'worktree'

/** Where Switchboard puts new worktrees: inside the repo, in a folder git is told to ignore. */
export const worktreePath = (mainPath: string, branch: string, where: 'local' | 'wsl'): string =>
  (where === 'wsl' ? path.posix : path).join(mainPath, '.worktrees', worktreeSlug(branch))

/** Compare paths the way the filesystem does (case-insensitive, either slash, on Windows). */
export function normPath(p: string, where: 'local' | 'wsl'): string {
  const s = p.replace(/[\\/]+$/, '')
  return where === 'local' && process.platform === 'win32' ? s.replace(/\\/g, '/').toLowerCase() : s
}

/** The worktree a folder belongs to: the deepest one that contains it. */
export function worktreeOf<T extends { path: string }>(dir: string, worktrees: T[], where: 'local' | 'wsl'): T | undefined {
  const d = normPath(dir, where)
  let best: T | undefined
  for (const w of worktrees) {
    const p = normPath(w.path, where)
    if ((d === p || d.startsWith(p + '/')) && (!best || p.length > normPath(best.path, where).length)) best = w
  }
  return best
}

/** The first useful line of a git error, without the "fatal:" / "error:" prefix. */
export const gitError = (err: string): string =>
  (err
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^(fatal|error):/i.test(l)) ?? err.split('\n')[0] ?? 'Git failed.')
    .replace(/^(fatal|error):\s*/i, '')
    .slice(0, 300) || 'Git failed.'
