import fs from 'node:fs'
import path from 'node:path'
import type { Profile, Project } from '../../shared/protocol'

/**
 * Moving a line between Windows and WSL. The agent restarts on the other side in the same
 * folder; for Claude Code and Codex the conversation file is copied across so the new line
 * resumes the exact same chat (each side keeps its own `~/.claude` / `~/.codex`).
 */

export type Side = 'local' | 'wsl'

const program = (p: Pick<Profile, 'command'>): string => (p.command.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').toLowerCase()

/** PowerShell or Command Prompt: it stays a Windows terminal, also in a project whose files are in WSL. */
export const isWinShell = (p: Pick<Profile, 'kind' | 'command'>): boolean => p.kind === 'shell' && ['pwsh', 'powershell', 'cmd'].includes(program(p))

/** Command Prompt can't have a WSL folder (a network path to it) as its current folder. */
export const needsDriveFolder = (p: Pick<Profile, 'kind' | 'command'>): boolean => p.kind === 'shell' && program(p) === 'cmd'

/** A line runs inside WSL: it starts wsl.exe itself, or its project is there (Windows terminals aside). */
export const runsInWsl = (p: Pick<Profile, 'kind' | 'command'>, project?: Pick<Project, 'where'>): boolean => program(p) === 'wsl' || (project?.where === 'wsl' && !isWinShell(p))

/** Where each agent keeps its conversations, under its home (or account) folder. */
export const AGENT_HOME: Record<string, string> = { claude: '.claude', codex: '.codex' }

/** `C:\Users\me\x` → `C--Users-me-x`, `/home/me/x` → `-home-me-x`: Claude Code's folder name for a project. */
export const claudeProjectDir = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** `/mnt/c/Users/x` → `C:\Users\x`; any other Linux path → `\\wsl.localhost\<distro>\…`. */
export function fromWslPath(p: string, distro: string): string {
  const m = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(p)
  if (m) return `${m[1]!.toUpperCase()}:\\${(m[2] ?? '').replace(/\//g, '\\')}`
  return `\\\\wsl.localhost\\${distro}${p.replace(/\//g, '\\')}`
}

/** `\\wsl.localhost\Ubuntu\home\me\x` (or `\\wsl$\…`) → `/home/me/x`; `C:\x` → `/mnt/c/x`. */
export function toLinuxPath(p: string): string {
  const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(p)
  if (unc) return (unc[1] ?? '\\').replace(/\\/g, '/')
  const m = /^([A-Za-z]):[\\/]?(.*)$/.exec(p)
  return m ? `/mnt/${m[1]!.toLowerCase()}/${m[2]!.replace(/\\/g, '/')}`.replace(/\/$/, '') : p.replace(/\\/g, '/')
}

/** The distro in a `\\wsl.localhost\<distro>\…` path. */
export const distroOf = (unc: string | null | undefined): string | undefined => /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(unc ?? '')?.[1]

/** The folder a `wsl.exe --cd <dir> …` line starts in. */
export function wslCdOf(p: Profile): string | undefined {
  const i = p.args.indexOf('--cd')
  return i >= 0 ? p.args[i + 1] : undefined
}

/**
 * Where an editor should open a folder: in WSL when the files are there, on Windows when they are,
 * whichever side the line runs on. `home` is WSL's home folder as Linux sees it.
 */
export function editorPlace(dir: string, side: Side, o: { distro?: string; home?: string } = {}): { path: string; where: Side; distro?: string } {
  if (distroOf(dir)) return { path: toLinuxPath(dir) || '/', where: 'wsl', distro: distroOf(dir) }
  if (side === 'local') return { path: dir, where: 'local' }
  const at = dir === '~' || dir.startsWith('~/') ? (o.home ?? '/') + dir.slice(1) : toLinuxPath(dir)
  if (/^\/mnt\/[a-zA-Z](?:\/|$)/.test(at)) return { path: fromWslPath(at, ''), where: 'local' }
  return { path: at, where: 'wsl', distro: o.distro }
}

/** Same folder, ignoring trailing slashes (and case, for Windows paths). */
export function sameDir(a: string, b: string): boolean {
  const n = (s: string): string => {
    const t = s.replace(/[\\/]+$/, '')
    return /^[A-Za-z]:|^\\\\/.test(t) ? t.replace(/\//g, '\\').toLowerCase() : t
  }
  return n(a) === n(b)
}

/**
 * Where the copied conversation goes on the other side.
 * Claude Code finds a chat by folder: `<home>/projects/<folder name>/<id>.jsonl`.
 * Codex finds it by id anywhere under `<home>/sessions/`, so the dated path is kept.
 */
export function carryDest(agent: string, file: string, targetHome: string, targetDir: string, id: string, join: (...p: string[]) => string): string | null {
  if (agent === 'claude') return join(targetHome, 'projects', claudeProjectDir(targetDir), `${id}.jsonl`)
  if (agent === 'codex') {
    const m = /[\\/](sessions[\\/].+)$/.exec(file)
    return m ? join(targetHome, ...m[1]!.split(/[\\/]/)) : null
  }
  return null
}

/** Copy a transcript (and Claude Code's per-chat folder of subagent logs, when there is one). */
export function copyChat(agent: string, file: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(file, dest)
  if (agent !== 'claude') return
  const extra = file.replace(/\.jsonl$/, '')
  if (fs.existsSync(extra) && fs.statSync(extra).isDirectory()) fs.cpSync(extra, dest.replace(/\.jsonl$/, ''), { recursive: true })
}

/**
 * A folder as one comparable key on any hub: a WSL path under `/mnt/<drive>` is the Windows
 * folder, `\\wsl.localhost\<distro>\…` is the WSL folder, and Windows paths ignore case.
 */
export function folderKey(where: 'local' | 'wsl', p: string): string {
  let w = where
  let x = p.replace(/[\\/]+$/, '') || p
  const mnt = /^\/mnt\/([a-zA-Z])(\/.*)?$/.exec(x)
  if (w === 'wsl' && mnt) {
    w = 'local'
    x = `${mnt[1]!.toUpperCase()}:${(mnt[2] ?? '\\').replace(/\//g, '\\')}`
  }
  const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(x)
  if (w === 'local' && unc) {
    w = 'wsl'
    x = (unc[1] ?? '\\').replace(/\\/g, '/')
  }
  if (w === 'local' && /^[A-Za-z]:/.test(x)) x = x.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return `${w}:${x}`
}

/** `child` is `parent` or a folder inside it (both from folderKey). */
export function folderWithin(child: string, parent: string): boolean {
  if (child === parent) return true
  const sep = /^local:[a-z]:/.test(parent) ? '\\' : '/'
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
}
