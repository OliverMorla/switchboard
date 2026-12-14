import type { GitChange, GitStatusInfo } from '../../shared/protocol'

const STRIP_LEAD = /^[\s│┃|>▌•●⏺⎿·✢✳✶✻✽*◐◓◑◒⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏-]+/u

const short = (s: string, n = 64): string => {
  const t = s.trim().replace(/\s+/g, ' ')
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}
const file = (p: string): string => short(p.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? p, 48)

/** Claude Code tool calls: `⏺ Bash(npm test)`, `⏺ Update(src/x.ts)`. */
function fromTool(tool: string, arg: string): string | undefined {
  const a = arg.replace(/\)\s*$/, '')
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return `Running ${short(a, 56)}`
    case 'Update':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return `Editing ${file(a)}`
    case 'Read':
      return `Reading ${file(a)}`
    case 'Grep':
    case 'Glob':
    case 'Search':
      return 'Searching the code'
    case 'WebFetch':
    case 'WebSearch':
    case 'Fetch':
      return 'Reading the web'
    case 'Task':
    case 'Agent':
      return 'Running a subagent'
    default:
      return undefined
  }
}

/**
 * Best guess at what an agent is doing, from the bottom of its screen. Knows Claude Code,
 * Codex and OpenCode; anything else falls back to their spinner text. Returns undefined
 * when nothing is recognisable.
 */
export function detectStep(screen: string[]): string | undefined {
  for (let i = screen.length - 1, seen = 0; i >= 0 && seen < 30; i--) {
    const raw = screen[i]!
    if (!raw.trim()) continue
    seen++
    // Claude Code: ⏺ Tool(arg)
    let m = /⏺\s+([A-Z][A-Za-z]+)\((.+)$/u.exec(raw)
    if (m) {
      const s = fromTool(m[1]!, m[2]!)
      if (s) return s
    }
    // Codex / OpenCode: • Running npm test · • Edited src/x.ts (+3 -1)
    m = /^\s*[•●]\s+(Running|Ran|Edited|Editing|Writing|Reading|Read|Searching|Searched|Exploring|Explored)\s+(.+)$/u.exec(raw)
    if (m) {
      const verb = m[1]!
      const arg = m[2]!.replace(/\s*\([+-]\d.*$/, '')
      if (/^Run/.test(verb)) return `Running ${short(arg, 56)}`
      if (/^Edit|^Writ/.test(verb)) return `Editing ${file(arg)}`
      if (/^Read/.test(verb)) return `Reading ${file(arg)}`
      return 'Searching the code'
    }
    // Spinner lines: "✻ Compacting conversation… (esc to interrupt)", "Working (12s • esc to interrupt)"
    m = /^\s*[·✢✳✶✻✽*◐◓◑◒⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]?\s*([A-Z][\p{L} '-]{2,40}?)(?:…|\.\.\.)?\s*\((?:\d+s|esc|[^)]*esc to interrupt)/u.exec(raw)
    if (m) {
      const w = m[1]!.trim()
      return /^(Working|Thinking)$/i.test(w) ? 'Thinking' : short(w, 40)
    }
  }
  return undefined
}

/**
 * Something the agent started still runs behind its prompt: "1 shell", "2 background tasks",
 * "1 shell still running", "1 monitor". Only the last lines count; further up it's history.
 */
export function backgroundWork(screen: string[]): boolean {
  const foot = screen.filter((l) => l.trim()).slice(-8)
  return foot.some((l) => /(^|[^\w.])[1-9]\d*\s+(?:(?:background|local|running|remote|active)\s+){0,2}(?:shells?|bash(?:es)?|tasks?|agents?|monitors?|terminals?|processes|commands?)(?=$|\s*(?:still running|running|in the background|in background)|\s*[·•,│|)]|\s{2,})/iu.test(l))
}

const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

/** Which group a porcelain `XY` code belongs to (a file can be both staged and unstaged). */
export function changeKind(xy: string): { staged: boolean; unstaged: boolean; untracked: boolean; conflict: boolean } {
  if (xy === '??') return { staged: false, unstaged: false, untracked: true, conflict: false }
  if (CONFLICT.has(xy)) return { staged: false, unstaged: false, untracked: false, conflict: true }
  return { staged: xy[0] !== ' ' && xy[0] !== '?', unstaged: xy[1] !== ' ' && xy[1] !== '?', untracked: false, conflict: false }
}

/** Parse `git status --porcelain=v1 -b`: branch, counts per group, ahead/behind, and the first `max` files. */
export function parseGitStatus(out: string, max = 40): GitStatusInfo {
  const lines = out.split(/\r?\n/).filter(Boolean)
  const r: GitStatusInfo = { changes: [], count: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0 }
  for (const l of lines) {
    if (l.startsWith('## ')) {
      const h = l.slice(3)
      const m = /^No commits yet on (.+)$/.exec(h) ?? /^([^.\s]+(?:\.(?!\.)[^.\s]+)*)/.exec(h)
      r.branch = h.startsWith('HEAD (no branch)') ? 'detached' : m?.[1]
      const up = /\.\.\.(\S+)/.exec(h)
      if (up) r.upstream = up[1]
      const ahead = /\bahead (\d+)/.exec(h)
      const behind = /\bbehind (\d+)/.exec(h)
      if (ahead) r.ahead = Number(ahead[1])
      if (behind) r.behind = Number(behind[1])
      if (/\[gone\]/.test(h)) r.gone = true
      continue
    }
    if (l.length < 4 || l.startsWith('!!')) continue
    const xy = l.slice(0, 2)
    const k = changeKind(xy)
    r.count++
    if (k.staged) r.staged++
    if (k.unstaged) r.unstaged++
    if (k.untracked) r.untracked++
    if (k.conflict) r.conflicts++
    if (r.changes.length < max) {
      const p = l.slice(3)
      r.changes.push({ s: xy, path: (p.includes(' -> ') ? p.split(' -> ')[1]! : p).replace(/^"|"$/g, '') })
    }
  }
  return r
}

/** Plain text of the last `n` non-empty lines, for briefs and attachments. */
export function tailText(lines: string[], n: number): string {
  const out: string[] = []
  for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
    const l = lines[i]!.replace(/\s+$/, '')
    if (l || out.length) out.push(l)
  }
  return out.reverse().join('\n').trim()
}

/**
 * Input a person typed, as opposed to what the terminal sends on its own: focus in and out,
 * answers to the agent's queries (cursor position, device attributes, colours), and mouse reports
 * from clicking or scrolling. Only typing counts as using a line.
 */
export function typedByPerson(data: string): boolean {
  const rest = data
    // OSC and DCS replies (colours, terminal name).
    .replace(/\x1b[\]P][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // SGR and legacy mouse reports.
    .replace(/\x1b\[<[\d;]*[mM]/g, '')
    .replace(/\x1b\[M[\s\S]{3}/g, '')
    // Focus, cursor position, device status and attributes, mode reports.
    .replace(/\x1b\[[IO]/g, '')
    .replace(/\x1b\[[?>=]?[\d;]*(?:R|n|c|\$y)/g, '')
  return rest.length > 0
}
