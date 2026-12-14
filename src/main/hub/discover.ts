import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Project, ProjectRoot, ProjectWhere } from '../../shared/protocol'
import { localProject, MARKERS, scanWsl, wslRun } from './projects'

/**
 * Finding projects anywhere on this computer, for someone who just installed Switchboard and
 * keeps code all over the place. It walks the drives (Windows) or the home folder (macOS,
 * Linux) and WSL's home, looking for the files that mark a project (.git, package.json,
 * Cargo.toml…). It stops at a project (a monorepo shows once) and skips system, app and
 * dependency folders. Nothing leaves the computer.
 */

/** Folders never worth looking in, by name (case doesn't matter). */
const SKIP = new Set(
  [
    // Dependencies, build output, environments.
    'node_modules', 'bower_components', 'jspm_packages', 'vendor', 'venv', 'virtualenv', '__pycache__', 'site-packages', 'dist-packages',
    'target', 'build', 'dist', 'out', 'pods', 'deriveddata',
    // Package managers and toolchains that keep their own copies of projects.
    'scoop', 'snap', 'miniconda3', 'anaconda3', 'miniforge3', 'mambaforge',
    // Windows system and app folders.
    'windows', 'program files', 'program files (x86)', 'programdata', 'appdata', 'application data', 'local settings',
    'system volume information', 'recovery', 'perflogs', 'msocache', 'intel', 'amd', 'nvidia', 'windowsapps', 'xboxgames',
    'steam', 'steamapps', 'epic games', 'riot games'
  ].map((n) => n.toLowerCase())
)

/** Skipped only right inside the home folder: macOS keeps app data there. */
const HOME_SKIP = new Set(['library', 'applications', 'pictures', 'music', 'movies', 'videos'])

/** Places that hold projects but aren't one, even with a stray package.json (from an `npm install` in the wrong folder). */
const CONTAINERS = new Set(['desktop', 'documents', 'downloads', 'onedrive', 'dropbox', 'google drive', 'icloud drive', 'source', 'repos', 'projects', 'code', 'dev', 'src', 'work', 'github'])

/** Whether to look inside `name` (a folder in `parent`). */
export function worthEntering(name: string, parent: string, home: string): boolean {
  const n = name.toLowerCase()
  if (n.startsWith('.') || n.startsWith('$') || SKIP.has(n)) return false
  if (HOME_SKIP.has(n) && parent.replace(/[\\/]+$/, '').toLowerCase() === home.replace(/[\\/]+$/, '').toLowerCase()) return false
  // Go's module cache (~/go/pkg/mod) is thousands of other people's projects.
  if (n === 'pkg' && path.basename(parent).toLowerCase() === 'go') return false
  return true
}

/**
 * A folder that may have project files but should still be looked through, not listed: the
 * home folder and drives always (a dotfiles repo or a stray package.json there), and folders
 * named like Documents or `dev` unless they're a git repo of their own.
 */
export function isContainer(dir: string, home: string, starts: string[], git: boolean): boolean {
  const norm = (p: string): string => p.replace(/[\\/]+$/, '').toLowerCase()
  const d = norm(dir)
  if (d === norm(home) || starts.some((s) => norm(s) === d) || /^[a-z]:$/.test(d) || d === '') return true
  if (git) return false
  const base = path.basename(dir).toLowerCase()
  return CONTAINERS.has(base) || base.startsWith('onedrive')
}

export interface Walk {
  signal: AbortSignal
  home: string
  /** Give up after this time (ms since epoch); what was found so far is kept. */
  deadline: number
  maxDepth?: number
  onFound: (p: Project) => void
  onScanned: (n: number) => void
}

/** Walk `starts` on this computer's own disks. Resolves true when it looked everywhere. */
export async function walkLocal(starts: string[], w: Walk): Promise<boolean> {
  const maxDepth = w.maxDepth ?? 12
  const stack = starts.map((dir) => ({ dir, depth: 0 }))
  let scanned = 0
  let complete = true
  const worker = async (): Promise<void> => {
    for (;;) {
      if (w.signal.aborted || Date.now() > w.deadline) return void (complete = false)
      const next = stack.pop()
      if (!next) return
      let entries: fs.Dirent[]
      try {
        entries = await fs.promises.readdir(next.dir, { withFileTypes: true })
      } catch {
        continue
      }
      w.onScanned(++scanned)
      const names = new Set(entries.map((e) => e.name))
      const markers = new Set(MARKERS.filter((m) => names.has(m)))
      if (markers.size && !isContainer(next.dir, w.home, starts, markers.has('.git'))) {
        try {
          w.onFound(localProject(next.dir, markers))
        } catch {
          /* unreadable details: skip it */
        }
        continue
      }
      if (next.depth >= maxDepth) continue
      // Junctions and symlinks are skipped (isDirectory is false for them), so nothing loops.
      for (const e of entries) if (e.isDirectory() && worthEntering(e.name, next.dir, w.home)) stack.push({ dir: path.join(next.dir, e.name), depth: next.depth + 1 })
    }
  }
  // A handful at a time: fast on an SSD without starving the hub.
  await Promise.all(Array.from({ length: 8 }, worker))
  return complete && !w.signal.aborted
}

/** Where to look on this computer: each local fixed drive on Windows, else the home folder. */
export async function localStarts(): Promise<string[]> {
  if (process.platform !== 'win32') return [os.homedir()]
  // DriveType 3 is a local disk: no network, USB sticks or DVD drives.
  const out = await new Promise<string>((resolve) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { $_.DeviceID }'],
      { timeout: 15000, windowsHide: true },
      (_e, stdout) => resolve(String(stdout ?? ''))
    )
  )
  const drives = [...new Set(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[A-Z]:$/i.test(l)))].map((d) => `${d.toUpperCase()}\\`)
  return drives.length ? drives : [path.parse(os.homedir()).root]
}

/**
 * WSL's home, searched inside the distro with `find` (reading it from Windows is slow). Folders
 * pruned as on the Windows side; it prints the marker files, and nested projects are folded away.
 */
export const WSL_FIND = String.raw`
cd "$HOME" || exit 0
find . -maxdepth 10 \
  \( -name .git -print -prune \) -o \
  \( -type d \( -name '.*' -o -iname node_modules -o -name target -o -name build -o -name dist -o -name out -o -name venv -o -name __pycache__ -o -name site-packages -o -name vendor -o -name snap -o -name miniconda3 -o -name anaconda3 -o -path ./go/pkg \) -prune \) -o \
  \( -type f \( ${MARKERS.filter((m) => m !== '.git').map((m) => `-name '${m}'`).join(' -o ')} \) -print \) 2>/dev/null
printf 'HOME\t%s\n' "$HOME"
`

export async function walkWsl(signal: AbortSignal): Promise<{ projects: Project[]; complete: boolean }> {
  if (signal.aborted) return { projects: [], complete: false }
  const out = await wslRun(['bash', '-c', WSL_FIND], 180_000).catch(() => '')
  let home = ''
  const files: string[] = []
  for (const line of out.split('\n')) {
    const l = line.replace(/\r$/, '')
    if (l.startsWith('HOME\t')) home = l.slice(5)
    else if (l.startsWith('./')) files.push(l.slice(2))
  }
  if (!home) return { projects: [], complete: false }
  const dirs = outermost(files.map((f) => path.posix.dirname(f)).filter((d) => d !== '.'))
  // The existing scanner reads branch, framework and activity for each, in one round trip each 200.
  const projects: Project[] = []
  let whole = true
  for (let i = 0; i < dirs.length && !signal.aborted; i += 200) {
    const r = await scanWsl(dirs.slice(i, i + 200).map((d) => ({ where: 'wsl' as const, path: `${home}/${d}` }))).catch(() => null)
    if (r) projects.push(...r.list)
    else whole = false
  }
  return { projects, complete: whole && !signal.aborted }
}

/**
 * Keep only the outermost folders: a project inside another project (a package in a monorepo)
 * is part of it. Containers like Documents are never "outer" (see isContainer); the caller
 * leaves those out first.
 */
export function outermost(dirs: string[]): string[] {
  const sorted = [...new Set(dirs.map((d) => d.replace(/[\\/]+$/, '')))].sort((a, b) => a.length - b.length)
  const kept: string[] = []
  for (const d of sorted) {
    const lower = d.toLowerCase()
    if (!kept.some((k) => lower.startsWith(`${k.toLowerCase()}/`) || lower.startsWith(`${k.toLowerCase()}\\`))) kept.push(d)
  }
  return kept
}

/** The folder a path is in, for Windows and POSIX paths alike. */
export function parentOf(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '')
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (i <= 0) return trimmed.slice(0, i + 1) || '/'
  return /^[A-Za-z]:$/.test(trimmed.slice(0, i)) ? `${trimmed.slice(0, i)}\\` : trimmed.slice(0, i)
}

/**
 * Which project folders to add for the projects someone picked. Several picked projects that
 * are the only folders in their parent become that one parent folder (new projects there show
 * up too); anything else is added on its own. Projects a folder already covers are skipped.
 * `children` lists a parent's subfolders (null when unknown, e.g. inside WSL: no grouping).
 */
export function planRoots(
  picked: { where: ProjectWhere; path: string }[],
  existing: ProjectRoot[],
  children: (where: ProjectWhere, dir: string) => string[] | null,
  isContainerDir: (where: ProjectWhere, dir: string) => boolean
): ProjectRoot[] {
  const same = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
  const covered = (where: ProjectWhere, p: string): boolean => {
    const up1 = parentOf(p)
    const up2 = parentOf(up1)
    return existing.some((r) => r.where === where && (same(r.path, p) || same(r.path, up1) || same(r.path, up2)))
  }
  const fresh = picked.filter((x) => !covered(x.where, x.path))
  const groups = new Map<string, { where: ProjectWhere; parent: string; paths: string[] }>()
  for (const x of fresh) {
    const parent = parentOf(x.path)
    const key = `${x.where}:${parent.toLowerCase()}`
    const g = groups.get(key) ?? { where: x.where, parent, paths: [] }
    g.paths.push(x.path)
    groups.set(key, g)
  }
  const out: ProjectRoot[] = []
  for (const g of groups.values()) {
    const kids = g.paths.length >= 2 && !isContainerDir(g.where, g.parent) ? children(g.where, g.parent) : null
    const all = kids !== null && kids.length === g.paths.length && kids.every((k) => g.paths.some((p) => same(p, k)))
    if (all) out.push({ where: g.where, path: g.parent })
    else for (const p of g.paths) out.push({ where: g.where, path: p })
  }
  return out
}
