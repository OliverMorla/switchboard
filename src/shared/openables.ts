/**
 * Links and file paths in an agent's output, for the "Files and links" panel and clickable paths in
 * the terminal. Pure text work: whether a path exists is the hub's job.
 */

export type OpenableKind = 'link' | 'image' | 'video' | 'doc' | 'folder' | 'file'

const EXT: Record<string, OpenableKind> = {}
for (const e of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic']) EXT[e] = 'image'
for (const e of ['mp4', 'webm', 'mov', 'mkv', 'mp3', 'wav', 'ogg', 'm4a']) EXT[e] = 'video'
for (const e of ['pdf', 'md', 'markdown', 'mdx', 'txt', 'html', 'htm', 'docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'csv', 'tsv', 'pptx', 'log', 'epub'])
  EXT[e] = 'doc'
for (const e of [
  'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'scss', 'py', 'rs', 'go', 'java', 'kt', 'swift', 'c', 'h', 'cpp',
  'cs', 'rb', 'php', 'sh', 'ps1', 'sql', 'zip', 'tar', 'gz', 'tgz', 'dmg', 'exe', 'msi', 'apk', 'ipa', 'gputrace', 'har'
])
  EXT[e] = 'file'

export const extOf = (p: string): string => /\.([A-Za-z0-9]{1,9})$/.exec(p)?.[1]?.toLowerCase() ?? ''

/** What kind of thing a path is, from its extension (`folder` when it ends in a slash). */
export function kindOfPath(p: string): OpenableKind {
  if (/[\\/]$/.test(p)) return 'folder'
  return EXT[extOf(p)] ?? 'file'
}

export interface Candidate {
  /** The link or path, cleaned of quotes, punctuation and `:12:3` line numbers. */
  text: string
  type: 'url' | 'path'
  /** Where it sits in the line it came from (for terminal links). */
  start: number
  end: number
}

const URL_RE = /^https?:\/\/[^\s]+$/i
// Absolute (Linux, `~`, Windows drive, UNC) or explicitly relative.
const ABS_RE = /^(?:\/[^/\s]|~\/|[A-Za-z]:[\\/]|\\\\[^\\\s]|\.{1,2}[\\/])/
// A bare relative path: needs a known extension (`reports/2026-11-30.md`) or a trailing slash.
const REL_RE = /^[\w@+-][\w.@+\-/\\]*(?:\.[A-Za-z0-9]{1,9}|[\\/])$/
// The same inside quotes or backticks, where names may have spaces ("My Report.pdf").
const REL_QUOTED_RE = /^[\w@+-][\w .@+\-/\\()]*(?:\.[A-Za-z0-9]{1,9}|[\\/])$/

/** Strip what an agent wraps around a path: markdown, quotes, brackets, punctuation, line numbers. */
function clean(raw: string, type: 'url' | 'path'): { text: string; lead: number } {
  let s = raw
  let lead = 0
  const head = /^[\s"'`*_<([{]+/.exec(s)?.[0] ?? ''
  s = s.slice(head.length)
  lead = head.length
  // Markdown link: [label](target) leaves "](target"; keep the target.
  const md = /\]\((.+)$/.exec(s)
  if (md) {
    lead += s.length - md[1]!.length
    s = md[1]!
  }
  // Trailing punctuation, and any ")" that closes prose around it ("(see https://x.y/a_(b))").
  const count = (c: string): number => s.split(c).length - 1
  for (let n = 0; n < 4; n++) {
    s = s.replace(/[\s"'`*_>\]},;!?.:]+$/, '')
    if (s.endsWith(')') && count('(') < count(')')) s = s.slice(0, -1)
    else break
  }
  if (type === 'path') s = s.replace(/(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$/, '')
  return { text: s, lead }
}

/**
 * Links and paths in one line of output. Quoted or backticked spans may hold spaces; everything
 * else splits on whitespace and on the box-drawing characters TUIs draw around text.
 */
export function candidatesIn(line: string): Candidate[] {
  const out: Candidate[] = []
  const taken: [number, number][] = []
  const add = (raw: string, at: number, quoted = false): void => {
    const type = /(?:^\W*|\]\()https?:\/\//i.test(raw) ? 'url' : 'path'
    const { text, lead } = clean(raw, type)
    if (text.length < 2) return
    const rel = quoted ? REL_QUOTED_RE : REL_RE
    if (type === 'url' ? !URL_RE.test(text) : !(ABS_RE.test(text) || (rel.test(text) && (/[\\/]$/.test(text) || EXT[extOf(text)])))) return
    if (type === 'url' && /\s/.test(text)) return
    if (type === 'path' && (/^\/\//.test(text) || /^\/[\w-]+$/.test(text))) return // "//comment", "/ws": not worth a stat
    const start = at + lead
    out.push({ text, type, start, end: start + text.length })
  }
  // Spans in quotes or backticks first, so `My Report.pdf` stays whole.
  for (const m of line.matchAll(/`([^`]{2,400})`|"([^"]{2,400})"/g)) {
    const inner = m[1] ?? m[2]!
    if (!/[\\/.]/.test(inner) || /^\s|\s$/.test(inner)) continue
    const before = out.length
    add(inner, m.index! + 1, true)
    if (out.length > before) taken.push([m.index!, m.index! + m[0].length])
  }
  for (const m of line.matchAll(/[^\s│┃║|╭╮╰╯─━═]+/g)) {
    if (taken.some(([a, b]) => m.index! >= a && m.index! < b)) continue
    add(m[0], m.index!)
  }
  return out.sort((a, b) => a.start - b.start)
}

/** Every distinct link and path in some output, the most recent mention first. */
export function scanOutput(lines: string[], max = 300): Candidate[] {
  const seen = new Set<string>()
  const out: Candidate[] = []
  // Newest line first; within a line, in reading order.
  for (let i = lines.length - 1; i >= 0 && out.length < max; i--) {
    for (const c of candidatesIn(lines[i]!)) {
      if (seen.has(c.text)) continue
      seen.add(c.text)
      out.push(c)
    }
  }
  return out
}

/** One thing in a line's output that can be opened. */
export interface Openable {
  id: string
  kind: OpenableKind
  /** File or folder name, or the link's host and path. */
  name: string
  /** As the agent printed it, or the full link. */
  shown: string
  /** Links only. */
  url?: string
  /** Files and folders: the path as the hub (and this computer) sees it. */
  path?: string
  size?: number
  mtime?: number
}
