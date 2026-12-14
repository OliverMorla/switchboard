import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Profile, Project, ProjectRoot } from '../../shared/protocol'
import { setWslHome, which } from './env'
import { fromWslPath, isWinShell, needsDriveFolder } from './sides'

const isWin = process.platform === 'win32'

/** Files that mark a folder as a project. */
export const MARKERS = [
  '.git',
  '.gitignore',
  'package.json',
  'turbo.json',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'requirements.txt',
  'pubspec.yaml',
  'Package.swift',
  'deno.json',
  'Gemfile',
  'composer.json',
  'CMakeLists.txt'
]

/** package.json dependencies worth naming, most specific first. */
const FRAMEWORKS: [string, string][] = [
  ['expo', 'Expo'],
  ['react-native', 'React Native'],
  ['next', 'Next.js'],
  ['electron', 'Electron'],
  ['astro', 'Astro'],
  ['nuxt', 'Nuxt'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['@remix-run/react', 'Remix'],
  ['@angular/core', 'Angular'],
  ['svelte', 'Svelte'],
  ['vite', 'Vite'],
  ['vue', 'Vue'],
  ['react', 'React']
]
const LANGUAGES: [string, string][] = [
  ['turbo.json', 'Turborepo'],
  ['Cargo.toml', 'Rust'],
  ['go.mod', 'Go'],
  ['pubspec.yaml', 'Flutter'],
  ['Package.swift', 'Swift'],
  ['pyproject.toml', 'Python'],
  ['requirements.txt', 'Python'],
  ['deno.json', 'Deno'],
  ['Gemfile', 'Ruby'],
  ['composer.json', 'PHP'],
  ['CMakeLists.txt', 'C++'],
  ['package.json', 'Node']
]

/** Common names for a folder of projects, relative to home. */
const ROOT_NAMES = ['projects', 'Projects', 'code', 'Code', 'dev', 'Developer', 'src', 'repos', 'git', 'work', 'source/repos']

export function stackOf(markers: Set<string>, deps: Set<string>): string | undefined {
  for (const [dep, label] of FRAMEWORKS) if (deps.has(dep)) return label
  for (const [file, label] of LANGUAGES) if (markers.has(file)) return label
  return undefined
}

const depPattern = new RegExp(`"(${FRAMEWORKS.map(([d]) => d.replace(/[/@-]/g, (c) => `\\${c}`)).join('|')})"\\s*:`, 'g')

export const wslAvailable = (): boolean => isWin && !!which('wsl.exe')

// ── Default roots ────────────────────────────────────────────────────────────

export async function defaultRoots(): Promise<ProjectRoot[]> {
  const roots: ProjectRoot[] = []
  if (wslAvailable()) {
    const script = `for c in ${ROOT_NAMES.join(' ')}; do [ -d "$HOME/$c" ] && echo "$c"; done; true`
    const out = await wslRun(['bash', '-c', script], 15000).catch(() => '')
    for (const name of out.split('\n').map((l) => l.trim()).filter(Boolean)) roots.push({ where: 'wsl', path: `~/${name}` })
  }
  const seen = new Set<string>()
  for (const name of ROOT_NAMES) {
    const full = path.join(os.homedir(), name)
    const key = isWin || process.platform === 'darwin' ? full.toLowerCase() : full
    if (seen.has(key) || !isDir(full)) continue
    seen.add(key)
    // Case-insensitive disks: keep the folder's real spelling.
    let real = full
    try {
      real = fs.realpathSync.native(full)
    } catch {
      /* keep as typed */
    }
    roots.push({ where: 'local', path: tilde(real, os.homedir()) })
  }
  return roots
}

// ── Scanning ─────────────────────────────────────────────────────────────────

export interface ScanResult {
  list: Project[]
  missing: ProjectRoot[]
  /** WSL couldn't be asked; nothing is known about its folders. */
  wslError?: string
}

export async function scanRoots(roots: ProjectRoot[]): Promise<ScanResult> {
  const list: Project[] = []
  const missing: ProjectRoot[] = []
  const wslRoots = roots.filter((r) => r.where === 'wsl')
  const localRoots = roots.filter((r) => r.where === 'local')

  const wslJob: Promise<ScanResult> =
    wslRoots.length && wslAvailable()
      ? scanWsl(wslRoots).catch((e: Error) => ({ list: [], missing: [], wslError: e.message }))
      : Promise.resolve({ list: [], missing: wslRoots })

  for (const r of localRoots) {
    const dir = expand(r.path)
    if (!isDir(dir)) {
      missing.push(r)
      continue
    }
    // A folder that is itself a project (added on its own, outside any folder of projects).
    const markers = markersOf(dir)
    if (markers.size) list.push(localProject(dir, markers))
    else scanLocalDir(dir, 0, list)
  }
  const w = await wslJob
  list.push(...w.list)
  missing.push(...w.missing)

  // One entry per path, even when roots overlap.
  const unique = new Map<string, Project>()
  for (const p of list) if (!unique.has(p.id)) unique.set(p.id, p)
  return { list: [...unique.values()], missing, ...(w.wslError ? { wslError: w.wslError } : {}) }
}

/** The projects to show after a scan. When WSL didn't answer, the ones known there stay: not being able to look doesn't mean they're gone. */
export function keepKnown(r: ScanResult, before: Project[], roots: ProjectRoot[]): Project[] {
  if (!r.wslError) return r.list
  const under = roots.filter((x) => x.where === 'wsl').map((x) => x.path.replace(/\/+$/, ''))
  const inside = (p: string): boolean => under.some((u) => p === u || p.startsWith(`${u}/`))
  return [...r.list, ...before.filter((p) => p.where === 'wsl' && (inside(p.path) || inside(p.display)))]
}

function scanLocalDir(dir: string, depth: number, out: Project[]): boolean {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  let found = false
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue
    const full = path.join(dir, e.name)
    const markers = markersOf(full)
    // A plain folder may group projects one level down (e.g. ~/projects/clients/*);
    // if nothing inside looks like a project, the folder itself is the project.
    if (!markers.size) {
      if (depth >= 1) continue
      if (scanLocalDir(full, depth + 1, out)) {
        found = true
        continue
      }
    }
    out.push(localProject(full, markers))
    found = true
  }
  return found
}

function markersOf(dir: string): Set<string> {
  return new Set(MARKERS.filter((m) => fs.existsSync(path.join(dir, m))))
}

export function localProject(full: string, markers: Set<string>): Project {
  const git = gitDir(full)
  const times = [mtime(full), git && mtime(path.join(git, 'index')), git && mtime(path.join(git, 'HEAD'))].filter((t): t is number => !!t)
  return {
    id: `local:${full}`,
    name: path.basename(full),
    path: full,
    display: tilde(full, os.homedir()),
    where: 'local',
    branch: git ? branchOf(readSmall(path.join(git, 'HEAD'))) : undefined,
    stack: stackOf(markers, markers.has('package.json') ? depsOf(readSmall(path.join(full, 'package.json'), 512 * 1024)) : new Set()),
    changedAt: Math.max(0, ...times)
  }
}

function gitDir(dir: string): string | null {
  const g = path.join(dir, '.git')
  try {
    const st = fs.statSync(g)
    if (st.isDirectory()) return g
    // Worktrees and submodules: `.git` is a file pointing at the real git dir.
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'))
    return m?.[1] ? path.resolve(dir, m[1].trim()) : null
  } catch {
    return null
  }
}

function branchOf(head: string): string | undefined {
  const h = head.trim()
  if (!h) return undefined
  const m = /^ref:\s*refs\/heads\/(.+)$/.exec(h)
  return m ? m[1] : h.slice(0, 7)
}

function depsOf(pkg: string): Set<string> {
  const out = new Set<string>()
  for (const m of pkg.matchAll(depPattern)) if (m[1]) out.add(m[1])
  return out
}

/**
 * One WSL round trip for every WSL root. Reading `\\wsl.localhost` from Windows is slow;
 * a small bash script inside the distro reads the same facts in a few milliseconds.
 */
export const WSL_SCAN = String.raw`
deps='"(${FRAMEWORKS.map(([d]) => d).join('|')})"[[:space:]]*:'
marks() { m=; for f in ${MARKERS.join(' ')}; do [ -e "$1/$f" ] && m="$m $f"; done; }
emit() {
  local d="$1" g h b t pk
  g="$d/.git"; b=
  if [ -f "$g" ]; then g=$(sed -n 's/^gitdir: *//p' "$g"); case "$g" in /*) ;; *) g="$d/$g";; esac; fi
  if [ -f "$g/HEAD" ]; then h=$(head -c 200 "$g/HEAD"); case "$h" in "ref: refs/heads/"*) b="${'$'}{h#ref: refs/heads/}";; *) b="${'$'}{h:0:7}";; esac; fi
  t=$(stat -c %Y "$d" "$g/index" "$g/HEAD" 2>/dev/null | sort -n | tail -1)
  pk=
  [ -f "$d/package.json" ] && pk=$(head -c 524288 "$d/package.json" | grep -oE "$deps" | sed -E 's/^"([^"]+)".*/\1/' | sort -u | tr '\n' ' ')
  printf 'P\t%s\t%s\t%s\t%s\t%s\n' "$d" "$b" "$t" "$m" "$pk"
}
scan() {
  local found= d n m f
  for d in "$1"/*/; do
    [ -d "$d" ] || continue
    d="${'$'}{d%/}"; n="${'$'}{d##*/}"
    [ "$n" = node_modules ] && continue
    marks "$d"
    if [ -z "$m" ]; then
      [ "$2" -ge 1 ] && continue
      scan "$d" 1 && { found=1; continue; }
    fi
    emit "$d"
    found=1
  done
  [ -n "$found" ]
}
printf 'H\t%s\n' "$HOME"
printf 'D\t%s\n' "$WSL_DISTRO_NAME"
for r in "$@"; do
  p="${'$'}{r/#\~/$HOME}"; p="${'$'}{p%/}"
  if [ ! -d "$p" ]; then printf 'M\t%s\n' "$r"; continue; fi
  # A folder that is itself a project, added on its own.
  marks "$p"
  if [ -n "$m" ]; then emit "$p"; else scan "$p" 0; fi
done
printf 'E\n'
`

export async function scanWsl(roots: ProjectRoot[]): Promise<ScanResult> {
  return parseWslScan(await wslRun(['bash', '-c', WSL_SCAN, 'switchboard', ...roots.map((r) => r.path)], 30000))
}

export function parseWslScan(out: string): ScanResult {
  // The script ends with `E`. Without it the list is cut short, and what isn't in it may still be there.
  if (!/^E\r?$/m.test(out)) throw new Error('The answer was cut short.')
  let home = ''
  let distro = ''
  const list: Project[] = []
  const missing: ProjectRoot[] = []
  for (const line of out.split('\n')) {
    const [tag, ...f] = line.replace(/\r$/, '').split('\t')
    if (tag === 'H') setWslHome((home = f[0] ?? ''))
    else if (tag === 'D') distro = f[0] ?? ''
    else if (tag === 'M') missing.push({ where: 'wsl', path: f[0] ?? '' })
    else if (tag === 'P' && f[0]) {
      const [p, branch, t, markers = '', deps = ''] = f
      list.push({
        id: `wsl:${p}`,
        name: p.slice(p.lastIndexOf('/') + 1),
        path: p,
        display: tilde(p, home),
        where: 'wsl',
        distro: distro || undefined,
        branch: branch || undefined,
        stack: stackOf(new Set(markers.split(' ').filter(Boolean)), new Set(deps.split(' ').filter(Boolean))),
        changedAt: (Number(t) || 0) * 1000
      })
    }
  }
  return { list, missing }
}

/** What went wrong, in words. wsl.exe writes its own errors where the answer should be, in UTF-16. */
export function wslFailure(err: { killed?: boolean; code?: unknown }, stdout: string): Error {
  const said = stdout.replace(/\0/g, '').replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim()
  return new Error(said || (err.killed ? 'It took too long to answer.' : `It stopped with code ${String(err.code ?? 'unknown')}.`))
}

export function wslRun(args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('wsl.exe', ['-e', ...args], { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) =>
      err && (!stdout || stdout.includes('\0')) ? reject(wslFailure(err, stdout)) : resolve(stdout)
    )
  })
}

// ── Opening a line in a project ──────────────────────────────────────────────

/** Quote one word for bash. */
function shq(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * Turn a line into one that starts in the project. WSL projects run the agent inside WSL:
 * `claude` on Windows becomes `claude` in the distro, so the agent sees Linux paths and tools.
 */
export function projectLaunch(profile: Profile, project: Project, opts: { wslPath?: string } = {}): { profile: Profile; cwd?: string } {
  if (project.where === 'local') return { profile, cwd: project.path }

  const base = path.basename(profile.command.replace(/\\/g, '/')).replace(/\.(exe|cmd|bat|com)$/i, '')
  if (base.toLowerCase() === 'wsl') {
    const args = [...profile.args]
    const i = args.indexOf('--cd')
    if (i >= 0) args.splice(i, 2, '--cd', project.path)
    else args.unshift('--cd', project.path)
    return { profile: { ...profile, args } }
  }
  // Windows terminals reach the files through \\wsl.localhost (Command Prompt can't: it starts in its own folder).
  if (isWinShell(profile)) return { profile, cwd: needsDriveFolder(profile) ? undefined : fromWslPath(project.path, project.distro ?? 'Ubuntu') }
  if (profile.kind === 'shell') return { profile: { ...profile, command: 'wsl.exe', args: ['--cd', project.path] } }

  const env = Object.entries(profile.env ?? {}).map(([k, v]) => `${k}=${v.startsWith('~/') ? `"$HOME"/${shq(v.slice(2))}` : shq(v)}`)
  const run = [...(env.length ? ['env', ...env] : []), shq(base), ...profile.args.map(shq)].join(' ')
  const script =
    (opts.wslPath ? `export PATH=${shq(opts.wslPath)}:"$PATH"; ` : '') +
    `command -v ${shq(base)} >/dev/null 2>&1 || { ` +
    `printf '\\n  \\033[38;2;232;135;93m%s is not installed in WSL.\\033[0m\\n  \\033[2mInstall it there, or open this project with a WSL shell line.\\033[0m\\n' ${shq(base)}; exit 127; }; ` +
    `exec ${run}`
  return { profile: { ...profile, command: 'wsl.exe', args: ['--cd', project.path, '-e', 'bash', '-lic', script], env: undefined } }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** How many project folders a profile may have: room for projects found all over a computer. */
export const MAX_ROOTS = 200

export function sanitizeRoots(input: unknown): ProjectRoot[] {
  if (!Array.isArray(input)) throw new Error('Invalid project folders.')
  const out: ProjectRoot[] = []
  for (const r of input.slice(0, MAX_ROOTS)) {
    const where = r?.where === 'wsl' ? 'wsl' : 'local'
    const p = typeof r?.path === 'string' ? r.path.trim() : ''
    if (!p || p.length > 400 || /[\0\n\r\t]/.test(p)) continue
    if (where === 'wsl' && !p.startsWith('/') && !p.startsWith('~')) continue
    if (!out.some((x) => x.where === where && x.path === p)) out.push({ where, path: p })
  }
  return out
}

function expand(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return p
}

function tilde(p: string, home: string): string {
  const norm = p.replace(/\\/g, '/')
  const h = home.replace(/\\/g, '/')
  const same = isWin ? norm.toLowerCase().startsWith(h.toLowerCase() + '/') : norm.startsWith(h + '/')
  return h && same ? `~${norm.slice(h.length)}` : norm
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function mtime(p: string): number {
  try {
    return fs.statSync(p).mtimeMs
  } catch {
    return 0
  }
}

function readSmall(p: string, max = 4096): string {
  try {
    const fd = fs.openSync(p, 'r')
    try {
      const buf = Buffer.alloc(max)
      const n = fs.readSync(fd, buf, 0, max, 0)
      return buf.subarray(0, n).toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}
