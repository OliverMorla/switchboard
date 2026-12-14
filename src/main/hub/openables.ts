import crypto from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { kindOfPath, type Candidate, type Openable } from '../../shared/openables'

/** How a line sees files, and how to turn its paths into ones this process can open. */
export interface LineView {
  side: 'local' | 'wsl'
  /** Folders a relative path may be relative to, best first, and home, as the line spells them. */
  cwds: string[]
  home: string
  /** A path as the line spells it → a path this process can read. */
  toHub: (p: string) => string
}

const idOf = (s: string): string => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12)

/**
 * A folder on another computer (`\\server\share`). Only looking whether something is there makes Windows
 * sign in to that server, and the path may come from a web page an agent printed.
 */
export const onAnotherComputer = (p: string): boolean => /^[\\/]{2}/.test(p) && !/^[\\/]{2}wsl(?:\.localhost|\$)[\\/]/i.test(p)

const isAbsolute = (t: string): boolean => /^(?:[\\/~]|[A-Za-z]:[\\/])/.test(t)

/** Where a printed path may be, best guess first, as paths this process can read. */
export function resolvePaths(text: string, v: LineView): string[] {
  const drive = /^[A-Za-z]:[\\/]/.test(text)
  const unc = /^\\\\/.test(text)
  if (drive || unc) return process.platform === 'win32' && !onAnotherComputer(text) ? [text] : []
  const out = new Set<string>()
  if (v.side === 'wsl') {
    const t = text.replace(/\\/g, '/')
    if (t.startsWith('~/')) out.add(v.toHub(path.posix.join(v.home, t.slice(2))))
    else for (const d of v.cwds) out.add(v.toHub(path.posix.resolve(d, t)))
  } else if (text.startsWith('~/')) out.add(path.join(v.home, text.slice(2)))
  else for (const d of v.cwds) out.add(path.resolve(d, text))
  return process.platform === 'win32' ? [...out].filter((p) => !onAnotherComputer(p)) : [...out]
}

/** The first place a printed path resolves to (for tests and single lookups). */
export const resolvePath = (text: string, v: LineView): string | null => resolvePaths(text, v)[0] ?? null

function linkItem(url: string): Openable {
  let name = url
  try {
    const u = new URL(url)
    name = `${u.host}${u.pathname === '/' ? '' : u.pathname}`
  } catch {
    /* keep it as printed */
  }
  return { id: idOf(url), kind: 'link', name, shown: url, url }
}

/**
 * The links and existing files and folders among `found`, in the same order. Paths that don't
 * exist on this computer are dropped (an agent's example paths, other people's machines).
 */
export async function toOpenables(found: Candidate[], v: LineView): Promise<Openable[]> {
  const seen = new Set<string>()
  // Agents often name a folder once ("in ~/work/reports/") and then paths relative to where they
  // are: try those folders and their parents too.
  const near = new Set(v.cwds)
  for (const c of found) {
    if (c.type !== 'path' || !isAbsolute(c.text) || near.size >= v.cwds.length + 8) continue
    const t = c.text.replace(/[\\/]+$/, '')
    const abs = t.startsWith('~/') ? (v.side === 'wsl' ? path.posix.join(v.home, t.slice(2)) : path.join(v.home, t.slice(2))) : t
    const dir = v.side === 'wsl' ? path.posix : path
    near.add(dir.dirname(abs))
    near.add(dir.dirname(dir.dirname(abs)))
  }
  const view = { ...v, cwds: [...near] }
  const items = await Promise.all(
    found.map(async (c): Promise<Openable | null> => {
      if (c.type === 'url') return linkItem(c.text)
      let p: string | null = null
      let st: import('node:fs').Stats | null = null
      for (const at of isAbsolute(c.text) ? resolvePaths(c.text, v) : resolvePaths(c.text, view)) {
        st = await fsp.stat(at).catch(() => null)
        if (st) {
          p = at
          break
        }
      }
      if (!p || !st || (!st.isFile() && !st.isDirectory())) return null
      const kind = st.isDirectory() ? 'folder' : kindOfPath(p)
      return { id: idOf(p), kind, name: path.basename(p.replace(/[\\/]+$/, '')) || p, shown: c.text, path: p, size: st.isFile() ? st.size : undefined, mtime: st.mtimeMs }
    })
  )
  return items.filter((x): x is Openable => !!x && !seen.has(x.id) && !!seen.add(x.id))
}

const SERVE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4'
}
/** Shown as text in the browser: never run (HTML is shown as its source, not rendered). */
const AS_TEXT = new Set(['md', 'markdown', 'mdx', 'txt', 'log', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'html', 'htm', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'scss', 'py', 'rs', 'go', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'rb', 'php', 'sh', 'ps1', 'sql'])

/**
 * How the hub serves a file to a browser. Everything is sandboxed (no scripts, its own origin), so a
 * page or SVG an agent wrote can't reach Switchboard; anything else downloads.
 */
export function serveAs(file: string): { type: string; inline: boolean } {
  const ext = path.extname(file).slice(1).toLowerCase()
  if (SERVE[ext]) return { type: SERVE[ext], inline: true }
  if (AS_TEXT.has(ext)) return { type: 'text/plain; charset=utf-8', inline: true }
  return { type: 'application/octet-stream', inline: false }
}
