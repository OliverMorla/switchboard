/** The file editor: what the hub and the window say to each other, and the rules both follow. */

/** The biggest file the editor opens or saves. */
export const MAX_EDIT = 2 * 1024 * 1024
/** Most rows for one folder, and most paths in the quick-open list. */
export const MAX_ENTRIES = 2000
export const MAX_INDEX = 20_000

export interface FileEntry {
  name: string
  dir: boolean
  /** A symbolic link (or junction): it only opens when it leads somewhere inside the project. */
  link?: boolean
}

/** `mixed`: the text still holds its own \r characters, so saving changes only what you edited. */
export type Eol = 'lf' | 'crlf' | 'mixed'
/** `utf8bom` and `utf16le` (Windows PowerShell writes it) keep their byte order mark. */
export type Encoding = 'utf8' | 'utf8bom' | 'utf16le'

export interface FileText {
  state: 'text'
  text: string
  eol: Eol
  enc: Encoding
  /** Names these exact bytes: a save says which version it started from. */
  version: string
  readOnly?: boolean
}
export type FileRead = FileText | { state: 'same' } | { state: 'gone' } | { state: 'binary'; size: number } | { state: 'big'; size: number }

/** `conflict`: what's on disk isn't what you started from; `version` is what's there now, null when it's gone. */
export type FileSaved = { state: 'saved'; version: string } | { state: 'conflict'; version: string | null }

/** Folders quick open leaves out: they hold installed or generated files. The tree still shows them (except .git). */
export const SKIP_DIRS = ['.git', '.hg', '.svn', 'node_modules', 'bower_components', 'dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt', '.output', '.svelte-kit', '.turbo', '.cache', '.parcel-cache', '.venv', 'venv', '__pycache__', '.gradle', '.expo', 'Pods', 'DerivedData', '.worktrees', '.pnpm-store', '.yarn']

const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i

/**
 * A path from a client, split into names, or null when it could mean anything but a file below the
 * project: absolute, drive or UNC paths, "..", empty parts, and on Windows also streams (a:b),
 * device names and the trailing dots and spaces Windows drops. The hub still resolves links after this.
 */
export function pathParts(rel: unknown, windows: boolean): string[] | null {
  if (typeof rel !== 'string' || rel.length > 4096) return null
  if (rel === '') return []
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(rel)) return null
  const parts = rel.split('/')
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.length > 255) return null
    if (windows && (/[\\:*?"<>|]/.test(p) || /[. ]$/.test(p) || DEVICE.test(p))) return null
  }
  return parts
}

export const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
export const dirName = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** .env, .env.local, prod.env, .envrc, Wrangler's .dev.vars: files that hold settings and secrets. */
export const isEnvFile = (path: string): boolean => /^\.env(rc)?($|[.-])|.\.env$|^\.dev\.vars($|\.)/i.test(baseName(path))

/** The env files in a project, the ones nearest its top first. */
export const envFiles = (paths: string[]): string[] =>
  paths.filter(isEnvFile).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))

/**
 * Quick open: paths that hold the typed letters in order, best first. Matches in the file's name,
 * at the start of a word and next to each other count for more; short paths win ties.
 */
export function findPaths(query: string, paths: string[], max = 50): string[] {
  const q = query.trim().toLowerCase().replace(/\\/g, '/').replace(/\s+/g, '')
  if (!q) return []
  const hits: { p: string; score: number }[] = []
  for (const p of paths) {
    const low = p.toLowerCase()
    const name = low.lastIndexOf('/') + 1
    const score = scoreFrom(q, low, p, name) ?? scoreFrom(q, low, p, 0)
    if (score !== null) hits.push({ p, score: score - p.length / 100 })
  }
  return hits
    .sort((a, b) => b.score - a.score || a.p.localeCompare(b.p))
    .slice(0, max)
    .map((h) => h.p)
}

function scoreFrom(q: string, low: string, p: string, from: number): number | null {
  const whole = low.indexOf(q, from)
  if (whole >= 0) return 100 + (from ? 60 : 0) + (whole === from ? 40 : 0) + (whole === from && low.length === from + q.length ? 40 : 0)
  let at = from
  let score = from ? 40 : 0
  let last = -2
  for (const ch of q) {
    const i = low.indexOf(ch, at)
    if (i < 0) return null
    if (i === last + 1) score += 4
    if (i === from || /[/._\- ]/.test(low[i - 1] ?? '/') || (p[i] !== low[i] && p[i - 1] === low[i - 1])) score += 6
    last = i
    at = i + 1
  }
  return score
}
