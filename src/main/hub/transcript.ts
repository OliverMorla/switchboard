import type { ChatAgent, ChatFile, ChatTurn } from '../../shared/protocol'
import { promptText } from './chats'

/**
 * A whole conversation, read back as what was said (your prompts, the agent's replies) plus what
 * it did: the files it changed or read and the commands it ran. Built one transcript line (or
 * OpenCode part) at a time, so gigabyte transcripts never sit in memory whole.
 */

/** Longest a single turn is kept; readers ask for less. */
const KEEP = 20_000
const MAX_COMMANDS = 400

const ms = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(t) && t > 0 ? t : undefined
}

/** Text out of the content shapes agents use: a string, or blocks with `text`. */
export function textOf(c: unknown, kinds = ['text', 'input_text', 'output_text']): string {
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c
    // Codex has written both `text` and `Text`.
    .filter((x) => x && typeof x === 'object' && (kinds.includes(((x as { type?: string }).type ?? '').toLowerCase()) || ((x as { type?: string }).type === undefined && typeof (x as { text?: unknown }).text === 'string')))
    .map((x) => (x as { text?: string }).text ?? '')
    .join('\n')
}

/** A typed prompt, without the wrappers agents add (reminders, command output, caveats). */
export function typed(c: unknown): string | null {
  if (Array.isArray(c) && c.some((x) => (x as { type?: string })?.type === 'tool_result')) return null
  // Text pasted into the prompt arrives wrapped; it's still what you sent.
  const t = textOf(c)
    .trim()
    .replace(/^<pasted_content\b[^>]*>\s*/, '(pasted) ')
    .replace(/\s*<\/pasted_content\b[^>]*>/g, '')
  // promptText squeezes to one line for titles; here only its "is this a person typing" test counts.
  if (!t || !promptText(t.slice(0, 400))) return null
  // Codex hands the project's AGENTS.md over as a user message.
  if (/^# AGENTS\.md instructions\b/.test(t)) return null
  return t
}

/** Files named in an apply_patch body (Codex). */
export function patchFiles(patch: string): string[] {
  const out: string[] = []
  for (const m of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
    const f = (m[1] ?? m[2])!.trim()
    if (f && !out.includes(f)) out.push(f)
  }
  return out
}

/** A shell command out of the argument shapes Codex has used (`["bash","-lc","…"]`, `cmd`, `command`). */
export function shellCommand(args: unknown): string | null {
  const a = args as { command?: unknown; cmd?: unknown } | null
  if (!a) return null
  const c = a.command ?? a.cmd
  if (typeof c === 'string') return c
  if (Array.isArray(c) && c.every((x) => typeof x === 'string')) {
    const i = c.findIndex((x) => x === '-lc' || x === '-c' || x === '/c' || x === '-Command')
    return i >= 0 && c[i + 1] ? c.slice(i + 1).join(' ') : c.join(' ')
  }
  return null
}

const parseJson = (s: unknown): unknown => {
  if (typeof s !== 'string') return s
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

export class TranscriptReader {
  private turns: ChatTurn[] = []
  private fileMap = new Map<string, ChatFile>()
  private cmds: string[] = []
  // Codex writes what was said up to three ways; the first kind seen with any text wins.
  private codexSaid: Record<'event' | 'item' | 'response', ChatTurn[]> = { event: [], item: [], response: [] }

  constructor(readonly agent: ChatAgent) {}

  private file(p: unknown, how: 'changed' | 'read'): void {
    if (typeof p !== 'string' || !p.trim() || p.length > 1000) return
    const f = this.fileMap.get(p) ?? this.fileMap.set(p, { path: p, changed: 0, read: 0 }).get(p)!
    f[how]++
  }

  private command(c: string | null): void {
    const t = c?.trim()
    if (!t) return
    this.cmds.push(t.length > 400 ? `${t.slice(0, 400)}…` : t)
    if (this.cmds.length > MAX_COMMANDS) this.cmds.shift()
  }

  private say(list: ChatTurn[], who: ChatTurn['who'], text: string, at?: number): void {
    const t = text.trim()
    if (!t) return
    list.push({ i: 0, who, text: t.length > KEEP ? `${t.slice(0, KEEP)}…` : t, at })
  }

  /** One line of a Claude Code or Codex transcript. */
  line(raw: string): void {
    if (!raw.startsWith('{')) return
    let o: Record<string, unknown>
    try {
      o = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    if (this.agent === 'claude') this.claude(o)
    else if (this.agent === 'codex') this.codex(o)
  }

  private claude(o: Record<string, unknown>): void {
    const at = ms(o.timestamp)
    const content = (o.message as { content?: unknown } | undefined)?.content
    // Tool use counts from helpers too (files they changed are this chat's work); words don't.
    if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
        if (b?.type !== 'tool_use') continue
        const i = b.input ?? {}
        if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(b.name ?? '')) this.file(i.file_path ?? i.notebook_path, 'changed')
        else if (b.name === 'Read') this.file(i.file_path, 'read')
        else if (b.name === 'Bash' || b.name === 'PowerShell') this.command(typeof i.command === 'string' ? i.command : null)
      }
    }
    if (o.isSidechain) return
    if (o.isCompactSummary) return this.say(this.turns, 'summary', textOf(content))
    if (o.isMeta) return
    if (o.type === 'user') {
      const t = typed(content)
      if (t) this.say(this.turns, 'you', t, at)
    } else if (o.type === 'assistant') {
      this.say(this.turns, 'agent', textOf(content, ['text']), at)
    }
  }

  private codex(o: Record<string, unknown>): void {
    const at = ms(o.timestamp)
    const p = (o.payload ?? {}) as Record<string, unknown>
    if (o.type === 'event_msg') {
      if (p.type === 'user_message' && typeof p.message === 'string') {
        const t = typed(p.message)
        if (t) this.say(this.codexSaid.event, 'you', t, at)
      } else if (p.type === 'agent_message' && typeof p.message === 'string') this.say(this.codexSaid.event, 'agent', p.message, at)
      else if ((p.type === 'patch_apply_begin' || p.type === 'patch_apply_end') && p.changes && typeof p.changes === 'object') {
        if (p.type === 'patch_apply_begin') for (const f of Object.keys(p.changes)) this.file(f, 'changed')
      } else if (p.type === 'item_completed') {
        const it = (p.item ?? {}) as Record<string, unknown>
        if (it.type === 'UserMessage') {
          const t = typed(it.content)
          if (t) this.say(this.codexSaid.item, 'you', t, at)
        } else if (it.type === 'AgentMessage') this.say(this.codexSaid.item, 'agent', textOf(it.content), at)
        else if (it.type === 'CommandExecution') this.command(shellCommand(it) ?? null)
        else if (it.type === 'FileChange' && Array.isArray(it.changes)) for (const ch of it.changes as { path?: unknown }[]) this.file(ch?.path, 'changed')
        // A tool that saved a file of its own (image generation and the like).
        else if (it.type === 'Extension' && typeof it.savedPath === 'string') this.file(it.savedPath, 'changed')
      }
      return
    }
    if (o.type !== 'response_item') return
    if (p.type === 'message') {
      if (p.role === 'user') {
        const t = typed(p.content)
        if (t) this.say(this.codexSaid.response, 'you', t, at)
      } else if (p.role === 'assistant') this.say(this.codexSaid.response, 'agent', textOf(p.content), at)
    } else if (p.type === 'function_call') {
      if (/^(shell|shell_command|exec_command|local_shell|container\.exec)$/.test(String(p.name))) this.command(shellCommand(parseJson(p.arguments)))
    } else if (p.type === 'local_shell_call') {
      this.command(shellCommand(p.action))
    } else if (p.type === 'custom_tool_call' && typeof p.input === 'string') {
      if (p.name === 'apply_patch') for (const f of patchFiles(p.input)) this.file(f, 'changed')
      else if (p.name === 'exec') {
        // "Code mode": a small script calling tools. Pull out the shell commands and patches.
        for (const m of p.input.matchAll(/tools\.exec_command\((\{[^\n]*?\})\)/g)) this.command(shellCommand(parseJson(m[1])))
        for (const f of patchFiles(p.input)) this.file(f, 'changed')
      }
    }
  }

  /** One OpenCode part, with the role of the message it belongs to. */
  openCodePart(data: Record<string, unknown>, role: string, at?: number): void {
    if (data.type === 'text' && !data.synthetic && typeof data.text === 'string') {
      if (role === 'user') {
        const t = typed(data.text)
        if (t) this.say(this.turns, 'you', t, at)
      } else this.say(this.turns, 'agent', data.text, at)
    } else if (data.type === 'tool') {
      const input = ((data.state as { input?: Record<string, unknown> } | undefined)?.input ?? {}) as Record<string, unknown>
      // OpenCode 2 calls a file `path` and the shell `shell`.
      const file = input.filePath ?? input.path
      if (data.tool === 'edit' || data.tool === 'write' || data.tool === 'patch') this.file(file, 'changed')
      else if (data.tool === 'read') this.file(file, 'read')
      else if (data.tool === 'bash' || data.tool === 'shell') this.command(typeof input.command === 'string' ? input.command : null)
    } else if (data.type === 'patch' && Array.isArray(data.files)) {
      for (const f of data.files) this.file(f, 'changed')
    }
  }

  result(): { turns: ChatTurn[]; files: ChatFile[]; commands: string[] } {
    // Codex: the record kind that holds the most of the conversation (they overlap; never mix them).
    const said =
      this.agent === 'codex'
        ? (['event', 'item', 'response'] as const).map((k) => this.codexSaid[k]).reduce((best, l) => (l.length > best.length ? l : best), [] as ChatTurn[])
        : this.turns
    // Agents often repeat a reply (streamed, then final): drop exact repeats in a row.
    const turns: ChatTurn[] = []
    for (const t of said) if (!(turns.at(-1)?.who === t.who && turns.at(-1)?.text === t.text)) turns.push({ ...t, i: turns.length })
    const files = [...this.fileMap.values()].sort((a, b) => b.changed - a.changed || b.read - a.read || a.path.localeCompare(b.path))
    return { turns, files, commands: this.cmds }
  }
}

/** Search terms: words, or "quoted phrases"; every one must appear. */
const termsOf = (q: string): string[] => [...q.toLowerCase().matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] ?? m[2])!).filter(Boolean).slice(0, 8)

export interface Pick {
  /** Only turns that contain every word (and `around` turns either side). */
  q?: string
  /** First turn to show (0-based), for paging. */
  from?: number
  /** How many turns at most. */
  count?: number
  /** Turns either side of a match. */
  around?: number
  /** Longest each turn's text may be. */
  chars?: number
}

/**
 * The turns a reader asked for: the ones matching a search (with neighbours), a page from
 * `from`, or else the last `count`. Long turns are cut to `chars`.
 */
export function pickTurns(turns: ChatTurn[], o: Pick): { turns: ChatTurn[]; matches?: number } {
  const count = Math.max(1, Math.min(200, o.count ?? (o.q ? 30 : 20)))
  const chars = Math.max(200, Math.min(KEEP, o.chars ?? 2000))
  const cut = (t: ChatTurn): ChatTurn => (t.text.length > chars ? { ...t, text: `${t.text.slice(0, chars)}… (${t.text.length - chars} more characters)` } : t)
  const ts = o.q ? termsOf(o.q) : []
  if (ts.length) {
    const hit = turns.filter((t) => ts.every((w) => t.text.toLowerCase().includes(w)))
    const around = Math.max(0, Math.min(5, o.around ?? 1))
    const keep = new Set<number>()
    for (const h of hit) for (let i = h.i - around; i <= h.i + around; i++) if (i >= 0 && i < turns.length) keep.add(i)
    const from = Math.max(0, o.from ?? 0)
    const list = [...keep].sort((a, b) => a - b).filter((i) => i >= from)
    return { turns: list.slice(0, count).map((i) => cut(turns[i]!)), matches: hit.length }
  }
  if (o.from !== undefined) return { turns: turns.slice(Math.max(0, o.from), Math.max(0, o.from) + count).map(cut) }
  return { turns: turns.slice(-count).map(cut) }
}
