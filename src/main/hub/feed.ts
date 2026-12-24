import { promises as fsp } from 'node:fs'
import path from 'node:path'
import type { ChatAgent, ChatGlance, ChatItem } from '../../shared/protocol'
import { isImageName, splitMessage } from '../../shared/say'
import { patchFiles, shellCommand, textOf, typed } from './transcript'

/**
 * A line's conversation as it happens, for the chat view: what was said, and what the agent did in
 * between. Built from the same files the agents write (see chats.ts), one record at a time, so new
 * lines cost nothing but themselves. An entry keeps its id while it changes (a command finishing).
 */

const KEEP_TEXT = 60_000
const KEEP_OUT = 1600
const KEEP_DETAIL = 2000
const KEEP_DIFF = 60

const clipEnd = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)
/** The end of some output: where the answer (or the error) is. */
const clipStart = (s: string, n: number): string => (s.length > n ? `…${s.slice(-n)}` : s)
const base = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const time = (v: unknown): number | undefined => {
  const t = typeof v === 'number' ? v : Date.parse(str(v))
  return Number.isFinite(t) && t > 0 ? t : undefined
}
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const json = (v: unknown): unknown => {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v)
  } catch {
    return null
  }
}
// eslint-disable-next-line no-control-regex
const plain = (s: string): string => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim()

/** `mcp__switchboard__switchboard_send` → "Switchboard: send". */
export function toolName(raw: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(raw)
  const words = (s: string): string => s.replace(/[_-]+/g, ' ').trim()
  if (!m) return words(raw)
  const server = words(m[1]!)
  const tool = words(m[2]!)
  const cap = server.charAt(0).toUpperCase() + server.slice(1)
  return `${cap}: ${tool.toLowerCase().startsWith(`${server.toLowerCase()} `) ? tool.slice(server.length + 1) : tool}`
}

type Tool = Pick<ChatItem, 'text' | 'tool' | 'detail' | 'diff' | 'added' | 'removed'>

const diffOf = (lines: string[]): Pick<ChatItem, 'diff' | 'added' | 'removed'> => ({
  diff: lines.slice(0, KEEP_DIFF).map((l) => clipEnd(l, 300)),
  added: lines.filter((l) => l.startsWith('+')).length,
  removed: lines.filter((l) => l.startsWith('-')).length
})
const marked = (text: string, mark: '+' | '-'): string[] => (text ? text.replace(/\n$/, '').split('\n').map((l) => mark + l) : [])

/** What a Claude Code (or OpenCode) tool call is, in a few words. */
export function describeTool(name: string, i: Record<string, unknown>): Tool {
  const file = str(i.file_path) || str(i.filePath) || str(i.notebook_path) || str(i.path)
  const detail = (s: string): string | undefined => (s ? clipEnd(s, KEEP_DETAIL) : undefined)
  switch (name.toLowerCase()) {
    case 'bash':
    case 'shell':
    case 'powershell':
      return { tool: 'run', text: str(i.description) || clipEnd(str(i.command).split('\n')[0]!, 120) || 'Ran a command', detail: detail(str(i.command)) }
    case 'read':
      return { tool: 'read', text: base(file) || 'a file', detail: detail(file) }
    case 'edit':
    case 'multiedit':
    case 'notebookedit': {
      const edits = Array.isArray(i.edits) ? (i.edits as Record<string, unknown>[]) : [i]
      const lines = edits.flatMap((e) => [...marked(str(e.old_string) || str(e.oldString), '-'), ...marked(str(e.new_string) || str(e.newString) || str(e.new_source), '+')])
      return { tool: 'edit', text: base(file) || 'a file', detail: detail(file), ...(lines.length ? diffOf(lines) : {}) }
    }
    case 'write':
      return { tool: 'edit', text: base(file) || 'a file', detail: detail(file), ...diffOf(marked(str(i.content), '+')) }
    case 'grep':
    case 'glob':
    case 'list':
      return { tool: 'search', text: str(i.pattern) || base(file) || 'the project', detail: detail([str(i.pattern), file].filter(Boolean).join('\n')) }
    case 'websearch':
      return { tool: 'web', text: str(i.query) || 'the web', detail: detail(str(i.query)) }
    case 'webfetch':
      return { tool: 'web', text: str(i.url).replace(/^https?:\/\/(www\.)?/, '').slice(0, 120) || 'a page', detail: detail(str(i.url)) }
    case 'task':
    case 'agent':
      return { tool: 'agent', text: str(i.description) || 'Started a helper', detail: detail(str(i.prompt)) }
    case 'skill':
      return { tool: 'other', text: `Used ${str(i.skill) || str(i.name) || str(i.id) || 'a skill'}` }
    case 'todowrite':
    case 'taskcreate':
    case 'taskupdate': {
      const todos = Array.isArray(i.todos) ? (i.todos as { content?: string; status?: string }[]) : []
      const list = todos.map((t) => `${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '›' : '·'} ${str(t.content)}`).join('\n')
      return { tool: 'plan', text: str(i.subject) || 'Updated the plan', detail: detail(list) }
    }
    case 'askuserquestion':
    case 'question': {
      const qs = Array.isArray(i.questions) ? (i.questions as { question?: string; options?: { label?: string }[] }[]) : []
      return {
        tool: 'ask',
        text: qs.map((q) => str(q.question)).filter(Boolean).join('\n') || 'Asked you a question',
        detail: detail(qs.flatMap((q) => (q.options ?? []).map((o) => `· ${str(o.label)}`)).join('\n'))
      }
    }
    default: {
      const args = Object.entries(i)
        .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n')
      return { tool: 'other', text: toolName(name), detail: detail(args) }
    }
  }
}

/** Where a message's file came from: its id, when this line received it through the chat view. */
export type FileId = (path: string) => string | undefined

export class ChatFeed {
  readonly items: ChatItem[] = []
  private dirty = new Set<number>()
  private calls = new Map<string, ChatItem>()
  /**
   * Codex writes the same words and commands up to three ways (event, item, response). The nth time
   * one source says something, it's the nth entry that says it, whichever source got there first.
   */
  private said = new Map<string, ChatItem[]>()
  private seen = new Map<string, number>()

  constructor(
    readonly agent: ChatAgent,
    private fileId: FileId = () => undefined
  ) {}

  /** Entries added or changed since the last call. */
  take(): ChatItem[] {
    const out = [...this.dirty].sort((a, b) => a - b).map((i) => this.items[i]!)
    this.dirty.clear()
    return out
  }

  private add(it: Omit<ChatItem, 'id'>): ChatItem {
    const item = { id: this.items.length, ...it }
    this.items.push(item)
    this.dirty.add(item.id)
    return item
  }

  private patch(item: ChatItem, p: Partial<ChatItem>): void {
    Object.assign(item, p)
    this.dirty.add(item.id)
  }

  private once(source: string, key: string, make: () => ChatItem): { item: ChatItem; fresh: boolean } {
    const n = this.seen.get(`${source}\0${key}`) ?? 0
    this.seen.set(`${source}\0${key}`, n + 1)
    const list = this.said.get(key) ?? this.said.set(key, []).get(key)!
    if (list[n]) return { item: list[n], fresh: false }
    const item = make()
    list.push(item)
    return { item, fresh: true }
  }

  private attached(p: string, image = isImageName(p)): { name: string; image: boolean; id?: string } {
    // Codex keeps its own copy of a picture, under a name that says nothing.
    return { name: /^codex-clipboard-/.test(base(p)) ? 'Photo' : base(p).replace(/^[0-9a-f]{12}-/, ''), image, id: this.fileId(p) }
  }

  private you(raw: string, at?: number, images: string[] = []): ChatItem | null {
    const m = splitMessage(raw)
    const files = [...m.paths, ...images].map((p) => this.attached(p))
    if (!m.text && !files.length) return null
    return this.add({ k: 'you', text: clipEnd(m.text, KEEP_TEXT), at, ...(files.length ? { files } : {}), ...(m.voice ? { voice: true } : {}) })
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
    else this.codex(o)
  }

  // ── Claude Code ─────────────────────────────────────────────────────────────

  private claude(o: Record<string, unknown>): void {
    if (o.isSidechain) return
    const at = time(o.timestamp)
    // Typed while the agent was busy, and handed to it in the middle of its work.
    const att = obj(o.attachment)
    if (att.type === 'queued_command') {
      const from = obj(att.origin).kind
      if (att.commandMode === 'prompt' && (from === undefined || from === 'human')) this.person(att.prompt, at)
      return
    }
    const content = obj(o.message).content
    if (o.isCompactSummary) return void this.add({ k: 'note', text: 'Earlier conversation summarized', at })
    if (o.isMeta) return
    if (o.type === 'user') {
      if (Array.isArray(content)) for (const b of content as Record<string, unknown>[]) if (b?.type === 'tool_result') this.claudeResult(b, o.toolUseResult)
      this.person(content, at)
    } else if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content as Record<string, unknown>[]) {
        if (b?.type === 'text' && str(b.text).trim()) this.add({ k: o.isApiErrorMessage ? 'note' : 'agent', text: clipEnd(str(b.text).trim(), KEEP_TEXT), at })
        else if (b?.type === 'tool_use') this.claudeCall(b, at)
      }
    }
  }

  private person(content: unknown, at?: number): void {
    const raw = textOf(content).trim()
    const cmd = /<command-name>\s*(\/?[\w:.-]+)\s*<\/command-name>/.exec(raw)
    if (cmd) {
      const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1]?.trim()
      return void this.add({ k: 'note', text: [cmd[1], args].filter(Boolean).join(' '), at })
    }
    if (/^\[Request interrupted/.test(raw)) return void this.add({ k: 'note', text: 'You stopped it', at })
    // The whole message can arrive wrapped as pasted text; it's still what you wrote.
    const text = raw.replace(/<\/?pasted_content\b[^>]*>\n?/g, '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
    const pasted = Array.isArray(content) && content.some((b) => obj(b).type === 'tool_result')
    if (pasted || !typed(text)) return
    this.you(text.replace(/\[Image #\d+\]\s*/g, '') || 'Sent an image', at)
  }

  private claudeCall(b: Record<string, unknown>, at?: number): void {
    const name = str(b.name)
    const input = obj(b.input)
    // Its plan, shown for approval: that's something said, not something done.
    if (name === 'ExitPlanMode' && str(input.plan)) return void this.add({ k: 'agent', text: clipEnd(str(input.plan), KEEP_TEXT), at })
    const item = this.add({ k: 'tool', state: 'running', at, ...describeTool(name, input) })
    if (str(b.id)) this.calls.set(str(b.id), item)
  }

  private claudeResult(b: Record<string, unknown>, extra: unknown): void {
    const item = this.calls.get(str(b.tool_use_id))
    if (!item) return
    this.calls.delete(str(b.tool_use_id))
    const out = plain(textOf(b.content, ['text']))
    const p: Partial<ChatItem> = { state: b.is_error ? 'failed' : 'done' }
    // What a file says isn't worth a phone's screen; what a command printed is. Errors always are.
    if (out && (b.is_error || !['read', 'edit'].includes(item.tool ?? ''))) p.out = clipStart(out, KEEP_OUT)
    const hunks = obj(extra).structuredPatch
    if (item.tool === 'edit' && Array.isArray(hunks) && hunks.length) {
      const lines = (hunks as { lines?: unknown }[]).flatMap((h) => (Array.isArray(h.lines) ? (h.lines as string[]) : []))
      if (lines.length) Object.assign(p, diffOf(lines))
    }
    if (item.tool === 'ask') {
      const answers = obj(obj(extra).answers)
      const said = Object.values(answers).map(String).join('\n')
      if (said) p.out = said
    }
    this.patch(item, p)
  }

  // ── Codex ───────────────────────────────────────────────────────────────────

  private codex(o: Record<string, unknown>): void {
    const at = time(o.timestamp)
    const p = obj(o.payload)
    if (o.type === 'event_msg') {
      if (p.type === 'user_message') this.codexYou('event', str(p.message), at)
      else if (p.type === 'agent_message') this.codexAgent('event', str(p.message), at)
      else if (p.type === 'turn_aborted') this.add({ k: 'note', text: 'You stopped it', at })
      else if (p.type === 'error' && str(p.message)) this.add({ k: 'note', text: str(p.message), at })
      else if (p.type === 'item_completed') this.codexItem(obj(p.item), at)
      return
    }
    if (o.type === 'compacted') return void this.add({ k: 'note', text: 'Earlier conversation summarized', at })
    if (o.type !== 'response_item') return
    if (p.type === 'message') {
      if (p.role === 'user') this.codexYou('response', textOf(p.content), at)
      else if (p.role === 'assistant') this.codexAgent('response', textOf(p.content), at)
      return
    }
    if (p.type === 'function_call') {
      const args = obj(json(p.arguments))
      const id = str(p.call_id)
      if (/^(shell|shell_command|exec_command|local_shell|container\.exec)$/.test(str(p.name))) return void this.codexRun('call', shellCommand(args), at, id)
      // Waiting on a command that's already shown.
      if (/^(wait|write_stdin|update_plan)$/.test(str(p.name))) return
      const item = this.add({ k: 'tool', state: 'running', at, ...describeTool(str(p.name), args) })
      if (id) this.calls.set(id, item)
    } else if (p.type === 'local_shell_call') this.codexRun('call', shellCommand(p.action), at, str(p.call_id))
    else if (p.type === 'custom_tool_call' && typeof p.input === 'string') {
      if (p.name === 'apply_patch') this.codexPatch('call', p.input, at)
      else for (const m of p.input.matchAll(/tools\.exec_command\((\{[^\n]*?\})\)/g)) this.codexRun('call', shellCommand(json(m[1])), at)
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const item = this.calls.get(str(p.call_id))
      if (!item) return
      this.calls.delete(str(p.call_id))
      const res = json(p.output)
      const out = plain(typeof p.output === 'string' ? str(obj(res).output) || p.output : textOf(p.output))
      const code = obj(obj(res).metadata).exit_code
      this.patch(item, { state: typeof code === 'number' && code !== 0 ? 'failed' : 'done', out: out ? clipStart(out, KEEP_OUT) : undefined })
    }
  }

  private codexYou(source: string, raw: string, at?: number, images: string[] = []): void {
    const text = typed(raw.replace(/<\/?image\b[^>]*>/g, '').replace(/\[Image #\d+\]\s*/g, ''))
    if (!text && !images.length) return
    const key = `you\0${(text ?? '').replace(/\s+/g, ' ')}`
    const { item, fresh } = this.once(source, key, () => this.you(text ?? '', at, images) ?? this.add({ k: 'you', text: '', at }))
    // The item record is the one that names the pictures.
    if (!fresh && images.length && !item.files?.some((f) => f.image)) this.patch(item, { files: [...(item.files ?? []), ...images.map((p) => this.attached(p, true))] })
  }

  private codexAgent(source: string, raw: string, at?: number): void {
    const text = raw.trim()
    if (text) void this.once(source, `agent\0${text.replace(/\s+/g, ' ')}`, () => this.add({ k: 'agent', text: clipEnd(text, KEEP_TEXT), at }))
  }

  private codexRun(source: string, command: string | null, at?: number, id?: string): ChatItem | undefined {
    const c = command?.trim()
    if (!c) return undefined
    const { item } = this.once(source, `run\0${c}`, () => this.add({ k: 'tool', tool: 'run', state: 'running', text: clipEnd(c.split('\n')[0]!, 120), detail: clipEnd(c, KEEP_DETAIL), at }))
    if (id) this.calls.set(id, item)
    return item
  }

  private codexPatch(source: string, patch: string, at?: number): void {
    const files = patchFiles(patch)
    if (!files.length) return
    const lines = patch.split('\n').filter((l) => /^[+\- ]/.test(l))
    this.once(source, `edit\0${files.map(base).join('\0')}`, () =>
      this.add({ k: 'tool', tool: 'edit', state: 'done', text: files.map(base).join(', '), detail: files.join('\n'), at, ...diffOf(lines) })
    )
  }

  private codexItem(it: Record<string, unknown>, at?: number): void {
    switch (it.type) {
      case 'UserMessage': {
        const images = Array.isArray(it.content) ? (it.content as Record<string, unknown>[]).filter((x) => /^local_?image$/i.test(str(x?.type))).map((x) => str(x.path)) : []
        return this.codexYou('item', textOf(it.content), at, images.filter(Boolean))
      }
      case 'AgentMessage':
        return this.codexAgent('item', textOf(it.content), at)
      case 'CommandExecution': {
        const item = this.codexRun('item', shellCommand(it), at)
        const out = plain(str(it.aggregated_output))
        if (item) this.patch(item, { state: (typeof it.exit_code === 'number' && it.exit_code !== 0) || it.status === 'failed' ? 'failed' : 'done', out: out ? clipStart(out, KEEP_OUT) : undefined })
        return
      }
      case 'FileChange': {
        const files = (Array.isArray(it.changes) ? (it.changes as { path?: unknown }[]).map((c) => str(c?.path)) : Object.keys(obj(it.changes))).filter(Boolean)
        if (files.length)
          this.once('item', `edit\0${files.map(base).join('\0')}`, () => this.add({ k: 'tool', tool: 'edit', state: it.status === 'failed' ? 'failed' : 'done', text: files.map(base).join(', '), detail: files.join('\n'), at }))
        return
      }
      case 'McpToolCall':
        return void this.add({ k: 'tool', tool: 'other', state: it.error || it.status === 'failed' ? 'failed' : 'done', text: toolName(`mcp__${str(it.server)}__${str(it.tool)}`), at })
      case 'WebSearch':
        return void this.add({ k: 'tool', tool: 'web', state: 'done', text: str(it.query) || 'the web', detail: str(it.query) || undefined, at })
      case 'Extension':
        if (str(it.savedPath)) this.add({ k: 'tool', tool: 'edit', state: 'done', text: base(str(it.savedPath)), detail: str(it.savedPath), at })
        return
    }
  }

  // ── OpenCode ────────────────────────────────────────────────────────────────

  /** One OpenCode part, with the role of its message. */
  openCodePart(data: Record<string, unknown>, role: string, at?: number): void {
    if (data.type === 'text' && !data.synthetic && str(data.text).trim()) {
      if (role === 'user') {
        if (typed(data.text)) this.you(str(data.text), at)
      } else this.add({ k: 'agent', text: clipEnd(str(data.text).trim(), KEEP_TEXT), at })
    } else if (data.type === 'tool') {
      const st = obj(data.state)
      const out = plain(str(st.output) || str(st.error))
      const d = describeTool(str(data.tool), obj(st.input))
      const state = st.status === 'completed' ? 'done' : st.status === 'error' ? 'failed' : 'running'
      this.add({ k: 'tool', state, at, ...d, ...(out && (state === 'failed' || !['read', 'edit'].includes(d.tool ?? '')) ? { out: clipStart(out, KEEP_OUT) } : {}) })
    } else if (data.type === 'compaction') this.add({ k: 'note', text: 'Earlier conversation summarized', at })
    // A reply that failed (a usage limit, a model that isn't available): what OpenCode said about it.
    else if (data.type === 'error' && str(data.text).trim()) this.add({ k: 'note', text: clipEnd(str(data.text).trim(), KEEP_TEXT), at })
  }
}

/** How much of a long transcript the chat view starts with; "earlier" asks for four times as much. */
export const FIRST_WINDOW = 1.5 * 1024 * 1024
/** Opening shows at least this many entries, unless that means reading more than the limit. */
const FIRST_ITEMS = 60
const FIRST_LIMIT = 24 * 1024 * 1024
const MAX_WINDOW = 96 * 1024 * 1024
/** Entries sent at once; a feed this long is already more than anyone scrolls. */
const MAX_ITEMS = 4000

export interface FeedUpdate {
  reset: boolean
  items: ChatItem[]
  more: boolean
}

/**
 * Entries a device is sent when it opens a chat or comes back: about 60 rows on screen take far fewer, and
 * a long conversation was the better part of a megabyte each time. "Show earlier" asks for four times as many.
 */
export const CHAT_FIRST = 400

/** The newest `n` entries of a whole-conversation update; new and changed entries go as they are. */
export function lastOf(u: FeedUpdate, n: number): FeedUpdate {
  if (!u.reset || u.items.length <= n) return u
  return { reset: true, items: u.items.slice(-n), more: true }
}

/** A paused line's glance starts with the end of the transcript, and reads at most this much. */
export const GLANCE_WINDOW = 256 * 1024
const GLANCE_LIMIT = 4 * 1024 * 1024
const YOU_CHARS = 400
const AGENT_CHARS = 1500

/** The last thing you said and the agent's last reply, out of a conversation's entries. Null: neither yet. */
export function glanceOf(items: ChatItem[]): ChatGlance | null {
  const you = items.findLastIndex((i) => i.k === 'you')
  const agent = items.findLastIndex((i) => i.k === 'agent')
  if (you < 0 && agent < 0) return null
  const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t)
  const y = items[you]
  const a = items[agent]
  return {
    ...(y ? { you: { text: cut(y.text, YOU_CHARS), ...(y.at ? { at: y.at } : {}) } } : {}),
    ...(a ? { agent: { text: cut(a.text, AGENT_CHARS), ...(a.at ? { at: a.at } : {}) } } : {}),
    answered: agent > you,
    tools: items.slice(you + 1).filter((i) => i.k === 'tool').length
  }
}

/** Follows a transcript file as the agent appends to it. Poll it; it reads only what's new. */
export class FeedFile {
  private feed: ChatFeed
  private pos = -1
  private rest: Buffer = Buffer.alloc(0)
  private cut = false

  constructor(
    private agent: ChatAgent,
    readonly file: string,
    private fileId?: FileId,
    private window = FIRST_WINDOW
  ) {
    this.feed = new ChatFeed(agent, fileId)
  }

  get empty(): boolean {
    return this.feed.items.length === 0
  }

  /** Start again with a longer stretch of the conversation. */
  earlier(): void {
    this.window = Math.min(MAX_WINDOW, this.window * 4)
    this.restart()
  }

  private restart(): void {
    this.feed = new ChatFeed(this.agent, this.fileId)
    this.pos = -1
    this.rest = Buffer.alloc(0)
  }

  /** Everything so far, for a device that starts watching. */
  all(): FeedUpdate {
    return { reset: true, items: this.feed.items.slice(-MAX_ITEMS), more: this.cut && this.window < MAX_WINDOW }
  }

  /** Where it left off (`glanceOf`), reading back further only until both you and the agent turn up. */
  async glance(): Promise<ChatGlance | null> {
    for (;;) {
      await this.read()
      const g = glanceOf(this.feed.items)
      if ((g?.you && g.agent) || !this.cut || this.window >= GLANCE_LIMIT) return g
      this.earlier()
    }
  }

  async poll(): Promise<FeedUpdate | null> {
    const u = await this.read()
    if (!u?.reset) return u
    // Screenshots make records huge: widen until there's a conversation to look at.
    let now = u
    while (this.cut && this.feed.items.length < FIRST_ITEMS && this.window < FIRST_LIMIT) {
      this.earlier()
      now = (await this.read()) ?? now
    }
    return now
  }

  private async read(): Promise<FeedUpdate | null> {
    const st = await fsp.stat(this.file).catch(() => null)
    if (!st) return null
    // Rewritten shorter: what was read before is no longer what it says.
    if (this.pos > st.size) this.restart()
    if (st.size === this.pos) return null
    const first = this.pos < 0
    if (first) {
      this.pos = Math.max(0, st.size - this.window)
      this.cut = this.pos > 0
    }
    const fh = await fsp.open(this.file, 'r')
    try {
      const buf = Buffer.alloc(Math.min(st.size - this.pos, MAX_WINDOW))
      const { bytesRead } = await fh.read(buf, 0, buf.length, this.pos)
      this.pos += bytesRead
      const data = Buffer.concat([this.rest, buf.subarray(0, bytesRead)])
      // Whole lines only: the last one may still be being written.
      const end = data.lastIndexOf(0x0a)
      this.rest = Buffer.from(data.subarray(end + 1))
      if (end >= 0) for (const l of data.subarray(0, end).toString('utf8').split('\n')) this.feed.line(l)
    } finally {
      await fh.close()
    }
    const items = this.feed.take()
    if (first) return this.all()
    return items.length ? { reset: false, items, more: this.cut && this.window < MAX_WINDOW } : null
  }
}

/** The folder a line's received files live in, and the id in each one's name (`<id>-<name>`). */
export const uploadId =
  (dir: string, view: (p: string) => string = (p) => p): FileId =>
  (p) => {
    const at = view(dir).replace(/[\\/]+$/, '')
    if (!p.replace(/\\/g, '/').startsWith(`${at.replace(/\\/g, '/')}/`)) return undefined
    return /^([0-9a-f]{12})-/.exec(path.posix.basename(p.replace(/\\/g, '/')))?.[1]
  }


