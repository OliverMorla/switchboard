import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { createReadStream, promises as fsp } from 'node:fs'
import readline from 'node:readline'
import os from 'node:os'
import path from 'node:path'
import type { ChatAgent, ChatFile, ChatInfo, ChatTurn } from '../../shared/protocol'
import { plainTitle } from './linetitle'
import { ChatFeed, type FeedUpdate, type FileId } from './feed'
import { TranscriptReader } from './transcript'

/**
 * Past Claude Code and Codex conversations, read from the agents' own files so you can jump
 * back into any of them. Transcripts run to gigabytes, so only the start and end of each file
 * are read, and results are cached by size and modified time.
 *
 *   Claude Code  <config>/projects/<folder>/<session>.jsonl   (resume: claude --resume <id>)
 *   Codex        <home>/sessions/YYYY/MM/DD/rollout-…-<id>.jsonl + session_index.jsonl
 *                                                               (resume: codex resume <id>)
 *   OpenCode     ~/.local/share/opencode/opencode.db (SQLite)   (resume: opencode --session <id>)
 *                read from a private copy, so OpenCode can keep writing while we look
 */

export interface ChatRoot {
  agent: ChatAgent
  where: 'local' | 'wsl'
  /** The agent's config folder, as this process can read it (a UNC path for WSL on Windows). */
  dir: string
  /** Profile id of an extra account (`claude-work`), when it isn't the default sign-in. */
  account?: string
}

interface Cached {
  mtimeMs: number
  size: number
  chat: ChatInfo | null
}

const HEAD = 256 * 1024
const TAIL = 96 * 1024
const MAX_FILES = 600

// ── Parsing (pure, tested) ────────────────────────────────────────────────────

/** Lines of a chunk that parse as JSON; a cut-off first or last line is skipped. */
function jsonLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const l of text.split('\n')) {
    if (!l.startsWith('{')) continue
    try {
      out.push(JSON.parse(l) as Record<string, unknown>)
    } catch {
      /* partial line at a chunk edge */
    }
  }
  return out
}

/** What a person typed, without the wrappers agents add (commands, reminders, tool output). */
export function promptText(content: unknown): string | null {
  let text: string | null = null
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    if (content.some((c) => (c as { type?: string })?.type === 'tool_result')) return null
    text = content
      .filter((c) => ['text', 'input_text'].includes((c as { type?: string })?.type ?? ''))
      .map((c) => (c as { text?: string }).text ?? '')
      .join('\n')
  }
  text = text?.trim() ?? null
  if (!text || text.startsWith('<') || /^Caveat:|^\[Request interrupted/.test(text)) return null
  return text.replace(/\s+/g, ' ').slice(0, 300)
}

const ms = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : 0
}

/** A Claude Code transcript, from its first and last chunks. */
export function parseClaude(head: string, tail: string): Omit<ChatInfo, 'where' | 'account' | 'size' | 'at'> & { at: number } | null {
  let id = ''
  let cwd = ''
  let branch: string | undefined
  let prompt: string | undefined
  let started = 0
  let auto = false
  let messages = 0
  for (const o of jsonLines(head)) {
    if (typeof o.sessionId === 'string' && !id) id = o.sessionId
    if (o.type !== 'user' || o.isSidechain) continue
    messages++
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
    if (!branch && typeof o.gitBranch === 'string' && o.gitBranch && o.gitBranch !== 'HEAD') branch = o.gitBranch
    if (!started) started = ms(o.timestamp)
    if (typeof o.entrypoint === 'string' && /^sdk/.test(o.entrypoint)) auto = true
    if (!prompt && !o.isMeta) prompt = promptText((o.message as { content?: unknown })?.content) ?? undefined
  }
  let title: string | undefined
  let custom: string | undefined
  let last: string | undefined
  let at = 0
  for (const o of jsonLines(tail)) {
    if (o.type === 'custom-title' && typeof o.customTitle === 'string') custom = o.customTitle
    else if (o.type === 'ai-title' && typeof o.aiTitle === 'string') title = o.aiTitle
    else if (o.type === 'summary' && typeof o.summary === 'string' && !title) title = o.summary
    else if (o.type === 'last-prompt' && typeof o.lastPrompt === 'string') last = o.lastPrompt.replace(/\s+/g, ' ').slice(0, 300)
    if (o.type === 'user' || o.type === 'assistant') at = Math.max(at, ms(o.timestamp))
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
  }
  if (!id || !cwd || (!prompt && !title && !custom && !last)) return null
  return { id, agent: 'claude', title: (custom && plainTitle(custom)) || title || prompt || last || 'Untitled', prompt, last: last !== prompt ? last : undefined, cwd, branch, at: at || started, started: started || undefined, auto: auto || undefined, messages }
}

/** A Codex rollout, from its first and last chunks. `names` is session_index.jsonl. */
export function parseCodex(head: string, tail: string, names: Map<string, string>): Omit<ChatInfo, 'where' | 'account' | 'size' | 'at'> & { at: number } | null {
  let id = ''
  let cwd = ''
  let branch: string | undefined
  let prompt: string | undefined
  let started = 0
  let auto = false
  let messages = 0
  const userText = (o: Record<string, unknown>): string | null => {
    const p = (o.payload ?? {}) as Record<string, unknown>
    if (o.type === 'event_msg' && p.type === 'user_message') return promptText(p.message)
    return null
  }
  const fallback = (o: Record<string, unknown>): string | null => {
    const p = (o.payload ?? {}) as Record<string, unknown>
    if (o.type === 'response_item' && p.type === 'message' && p.role === 'user') return promptText(p.content)
    return null
  }
  let firstFallback: string | undefined
  for (const o of jsonLines(head)) {
    const p = (o.payload ?? {}) as Record<string, unknown>
    if (o.type === 'session_meta') {
      id = typeof p.id === 'string' ? p.id : id
      cwd = typeof p.cwd === 'string' ? p.cwd : cwd
      started = ms(p.timestamp) || ms(o.timestamp)
      const git = p.git as { branch?: string } | undefined
      if (git?.branch) branch = git.branch
      if (p.originator === 'codex_exec' || p.source === 'exec') auto = true
      continue
    }
    const t = userText(o)
    if (t) {
      messages++
      prompt ??= t
    }
    firstFallback ??= fallback(o) ?? undefined
  }
  let last: string | undefined
  let at = 0
  for (const o of jsonLines(tail)) {
    const t = userText(o)
    if (t) last = t
    at = Math.max(at, ms(o.timestamp))
  }
  prompt ??= firstFallback
  if (!id || !cwd || (!prompt && !names.has(id))) return null
  return { id, agent: 'codex', title: names.get(id) ?? prompt ?? 'Untitled', prompt, last: last !== prompt ? last : undefined, cwd, branch, at: at || started, started: started || undefined, auto: auto || undefined, messages }
}

/** `session_index.jsonl` → id → latest thread name. */
export function parseCodexNames(text: string): Map<string, string> {
  const names = new Map<string, string>()
  for (const o of jsonLines(text)) if (typeof o.id === 'string' && typeof o.thread_name === 'string' && o.thread_name.trim()) names.set(o.id, o.thread_name.trim())
  return names
}

/**
 * The words in one transcript line that a person or an agent said: prompts and replies, not
 * tool calls, tool output or file contents. Null for any other kind of line.
 */
export function spokenText(line: string): string | null {
  let o: Record<string, unknown>
  try {
    o = JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
  const texts = (c: unknown): string =>
    typeof c === 'string'
      ? c
      : Array.isArray(c)
        ? c
            .filter((x) => ['text', 'input_text', 'output_text'].includes((x as { type?: string })?.type ?? ''))
            .map((x) => (x as { text?: string }).text ?? '')
            .join('\n')
        : ''
  if ((o.type === 'user' || o.type === 'assistant') && !o.isMeta) return texts((o.message as { content?: unknown })?.content) || null
  const p = (o.payload ?? {}) as Record<string, unknown>
  if (o.type === 'event_msg' && (p.type === 'user_message' || p.type === 'agent_message')) return typeof p.message === 'string' ? p.message : null
  return null
}

/** A short excerpt around the first match of `q` in what was said on a transcript line. */
export function snippet(line: string, q: string): string | undefined {
  let text = spokenText(line)
  if (!text || text.trimStart().startsWith('<')) return undefined
  text = text.replace(/\s+/g, ' ')
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return undefined
  const from = Math.max(0, i - 60)
  return `${from ? '…' : ''}${text.slice(from, i + q.length + 80).trim()}…`
}

/** One OpenCode session row (and its first and last typed prompts) as a chat. */
export function openCodeChat(
  row: { id: string; directory: string; title: string | null; time_created: number; time_updated: number },
  prompts: string[]
): Omit<ChatInfo, 'where' | 'account' | 'size'> | null {
  if (!row.id || !row.directory) return null
  const texts = prompts.map((p) => promptText(p)).filter((x): x is string => !!x)
  const prompt = texts[0]
  const last = texts.at(-1)
  // OpenCode names a session "New session - <date>" until it thinks of a title.
  const title = row.title && !/^New session - \d{4}-/.test(row.title) ? row.title.trim().slice(0, 200) : undefined
  if (!title && !prompt) return null
  return { id: row.id, agent: 'opencode', title: title ?? prompt ?? 'Untitled', prompt, last: last !== prompt ? last : undefined, cwd: row.directory, at: row.time_updated || row.time_created, started: row.time_created || undefined, messages: texts.length }
}

type Db = { prepare(sql: string): { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown }; close(): void }

/** Node's built-in SQLite (Node 22.13+, Electron 45+); null where it's missing. */
async function openDb(file: string): Promise<Db | null> {
  try {
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: new (f: string) => Db }
    return new DatabaseSync(file)
  } catch {
    return null
  }
}

/** Changes whenever an OpenCode database does (its write-ahead log included). */
async function dbSig(dir: string): Promise<string | null> {
  const file = path.join(dir, 'opencode.db')
  const st = await fsp.stat(file).catch(() => null)
  if (!st) return null
  const wal = await fsp.stat(`${file}-wal`).catch(() => null)
  return `${st.mtimeMs}:${st.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`
}

/** A private copy of a database and its write-ahead log, opened: reading it can't disturb OpenCode. */
async function copyDb(file: string, copy: string): Promise<Db | null> {
  await fsp.mkdir(path.dirname(copy), { recursive: true })
  await fsp.copyFile(file, copy)
  if (await fsp.stat(`${file}-wal`).catch(() => null)) await fsp.copyFile(`${file}-wal`, `${copy}-wal`)
  else await fsp.rm(`${copy}-wal`, { force: true })
  await fsp.rm(`${copy}-shm`, { force: true })
  return openDb(copy)
}

// ── Files ─────────────────────────────────────────────────────────────────────

async function readChunk(file: string, size: number, from: 'head' | 'tail', bytes: number): Promise<string> {
  const fh = await fsp.open(file, 'r')
  try {
    const n = Math.min(bytes, size)
    const buf = Buffer.alloc(n)
    await fh.read(buf, 0, n, from === 'head' ? 0 : size - n)
    return buf.toString('utf8')
  } finally {
    await fh.close()
  }
}

async function dirs(p: string): Promise<string[]> {
  try {
    return (await fsp.readdir(p, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => path.join(p, d.name))
  } catch {
    return []
  }
}

async function jsonlIn(p: string): Promise<string[]> {
  try {
    return (await fsp.readdir(p, { withFileTypes: true })).filter((d) => d.isFile() && d.name.endsWith('.jsonl')).map((d) => path.join(p, d.name))
  } catch {
    return []
  }
}

async function transcripts(root: ChatRoot, all = false): Promise<string[]> {
  if (root.agent === 'claude') return (await Promise.all((await dirs(path.join(root.dir, 'projects'))).map(jsonlIn))).flat()
  // Codex: sessions/YYYY/MM/DD, newest days first; stop once there are plenty.
  const out: string[] = []
  for (const y of (await dirs(path.join(root.dir, 'sessions'))).sort().reverse())
    for (const m of (await dirs(y)).sort().reverse())
      for (const d of (await dirs(m)).sort().reverse()) {
        out.push(...(await jsonlIn(d)))
        if (!all && out.length >= MAX_FILES * 2) return out
      }
  if (all) out.push(...(await jsonlIn(path.join(root.dir, 'archived_sessions'))))
  return out
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k]!)
      }
    })
  )
  return out
}

// ── Index ─────────────────────────────────────────────────────────────────────

export class Chats {
  private cache = new Map<string, Cached>()
  /** key `agent:where:id` → transcript path and what it says. */
  private known = new Map<string, { file: string; chat: ChatInfo }>()
  private wslHome?: { at: number; dir: string | null }
  /** OpenCode databases: their private copy and what was read from it, by file signature. */
  private dbs = new Map<string, { sig: string; copy: string; chats: ChatInfo[] }>()

  constructor(private tmpDir = path.join(os.tmpdir(), 'switchboard-chats')) {}

  /**
   * What OpenCode recorded as cost since `since` (Unix ms) in one data folder: paid providers
   * fill it in, subscriptions and local models leave it at 0. Read from a private copy.
   */
  async openCodeCost(dir: string, where: 'local' | 'wsl', since: number): Promise<number> {
    const file = path.join(dir, 'opencode.db')
    if (!(await fsp.stat(file).catch(() => null))) return 0
    await fsp.mkdir(this.tmpDir, { recursive: true })
    const copy = path.join(this.tmpDir, `opencode-cost-${where}-${crypto.createHash('sha1').update(dir).digest('hex').slice(0, 8)}.db`)
    try {
      await fsp.copyFile(file, copy)
      if (await fsp.stat(`${file}-wal`).catch(() => null)) await fsp.copyFile(`${file}-wal`, `${copy}-wal`)
      else await fsp.rm(`${copy}-wal`, { force: true })
      await fsp.rm(`${copy}-shm`, { force: true })
      const db = await openDb(copy)
      if (!db) return 0
      try {
        const r = db
          .prepare(`SELECT SUM(json_extract(data, '$.cost')) AS usd FROM message WHERE time_created >= ? AND json_extract(data, '$.role') = 'assistant'`)
          .get(since) as { usd: number | null } | undefined
        return Number(r?.usd) || 0
      } finally {
        db.close()
      }
    } catch {
      return 0
    }
  }

  /** Every OpenCode session in one data folder, newest first. */
  private async openCode(root: ChatRoot): Promise<ChatInfo[]> {
    const file = path.join(root.dir, 'opencode.db')
    const st = await fsp.stat(file).catch(() => null)
    if (!st) return []
    const wal = await fsp.stat(`${file}-wal`).catch(() => null)
    const sig = `${st.mtimeMs}:${st.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`
    const hit = this.dbs.get(file)
    if (hit?.sig === sig) return hit.chats
    // Copy the database and its write-ahead log: reading OpenCode's own file over \\wsl.localhost
    // (or while it writes) can lock or fail, and a copy can't disturb OpenCode.
    await fsp.mkdir(this.tmpDir, { recursive: true })
    const copy = path.join(this.tmpDir, `opencode-${root.where}${root.account ? `-${root.account}` : ''}.db`)
    let chats: ChatInfo[] = []
    try {
      await fsp.copyFile(file, copy)
      if (wal) await fsp.copyFile(`${file}-wal`, `${copy}-wal`)
      else await fsp.rm(`${copy}-wal`, { force: true })
      await fsp.rm(`${copy}-shm`, { force: true })
      const db = await openDb(copy)
      if (!db) return []
      try {
        const rows = db
          .prepare('SELECT id, directory, title, time_created, time_updated FROM session WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?')
          .all(MAX_FILES) as { id: string; directory: string; title: string | null; time_created: number; time_updated: number }[]
        const said = new Map<string, string[]>()
        if (rows.length) {
          const parts = db
            .prepare(
              `SELECT p.session_id AS sid, json_extract(p.data, '$.text') AS text FROM part p JOIN message m ON m.id = p.message_id
               WHERE json_extract(m.data, '$.role') = 'user' AND json_extract(p.data, '$.type') = 'text' AND json_extract(p.data, '$.synthetic') IS NOT 1
               AND p.session_id IN (SELECT id FROM session WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?)
               ORDER BY p.time_created`
            )
            .all(MAX_FILES) as { sid: string; text: string | null }[]
          for (const p of parts) if (p.text) (said.get(p.sid) ?? said.set(p.sid, []).get(p.sid)!).push(p.text)
        }
        for (const r of rows) {
          const c = openCodeChat(r, said.get(r.id) ?? [])
          if (c) chats.push({ ...c, where: root.where, account: root.account, size: 0 })
        }
      } finally {
        db.close()
      }
    } catch {
      chats = hit?.chats ?? []
    }
    this.dbs.set(file, { sig, copy, chats })
    for (const c of chats) this.known.set(`${c.agent}:${c.where}:${c.id}`, { file: copy, chat: c })
    return chats
  }

  /** The agents' default folders, plus each extra account's, on this machine and in WSL. */
  /**
   * `includeDefault`: the computer owner's own sign-ins (`~/.claude`, `~/.codex`, OpenCode's data).
   * `own`: another profile's folder (`.switchboard/people/<id>`), where its Claude Code and Codex
   * lines keep their chats, so each profile sees its own history and nobody else's.
   */
  async roots(accounts: { id: string; agent: string; where: 'local' | 'wsl'; dir: string }[], includeDefault: boolean, own?: string): Promise<ChatRoot[]> {
    const out: ChatRoot[] = []
    const wsl = process.platform === 'win32' ? await this.wslHomeDir() : null
    const home = (where: 'local' | 'wsl'): string | null => (where === 'local' ? os.homedir() : wsl)
    if (includeDefault)
      for (const where of ['local', 'wsl'] as const) {
        const h = home(where)
        if (!h) continue
        out.push(
          { agent: 'claude', where, dir: path.join(h, '.claude') },
          { agent: 'codex', where, dir: path.join(h, '.codex') },
          { agent: 'opencode', where, dir: path.join(h, '.local', 'share', 'opencode') }
        )
      }
    if (own)
      for (const where of ['local', 'wsl'] as const) {
        const h = home(where)
        if (!h) continue
        for (const agent of ['claude', 'codex'] as const) out.push({ agent, where, dir: path.join(h, ...own.split('/'), agent) })
        // OpenCode's data folder for that profile (XDG_DATA_HOME, see agents.yaml `personal`).
        out.push({ agent: 'opencode', where, dir: path.join(h, ...own.split('/'), 'opencode', 'data', 'opencode') })
      }
    for (const a of accounts) {
      if (a.agent !== 'claude' && a.agent !== 'codex') continue
      const h = home(a.where)
      if (!h) continue
      out.push({ agent: a.agent, where: a.where, dir: a.dir.startsWith('~/') ? path.join(h, ...a.dir.slice(2).split('/')) : a.dir, account: a.id })
    }
    return out
  }

  /** `\\wsl.localhost\<distro>\home\<user>` for reading WSL's files from Windows. */
  private wslHomeDir(): Promise<string | null> {
    if (this.wslHome && Date.now() - this.wslHome.at < 10 * 60_000) return Promise.resolve(this.wslHome.dir)
    return new Promise((resolve) => {
      execFile('wsl.exe', ['-e', 'sh', '-c', 'printf "%s|%s" "$WSL_DISTRO_NAME" "$HOME"'], { timeout: 8000, windowsHide: true }, (err, out) => {
        const m = /^([^|\r\n]+)\|(\/[^\r\n]*)$/.exec(String(out ?? '').replace(/\0/g, '').trim())
        const dir = !err && m ? `\\\\wsl.localhost\\${m[1]}${m[2]!.replace(/\//g, '\\')}` : null
        this.wslHome = { at: Date.now(), dir }
        resolve(dir)
      })
    })
  }

  /** Every chat in these folders, newest first; `everything`: past the newest few hundred too. */
  async list(roots: ChatRoot[], everything = false): Promise<ChatInfo[]> {
    const lists = await Promise.all(
      roots.map(async (root) => {
        if (root.agent === 'opencode') return this.openCode(root)
        const files = await transcripts(root, everything)
        const stats = await pool(files, 24, async (f) => {
          try {
            const st = await fsp.stat(f)
            return { f, st }
          } catch {
            return null
          }
        })
        const recent = stats
          .filter((x): x is NonNullable<typeof x> => !!x && x.st.size > 0)
          .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
          .slice(0, everything ? Infinity : MAX_FILES)
        const names = root.agent === 'codex' ? parseCodexNames(await fsp.readFile(path.join(root.dir, 'session_index.jsonl'), 'utf8').catch(() => '')) : new Map<string, string>()
        const chats = await pool(recent, 12, async ({ f, st }) => {
          const hit = this.cache.get(f)
          if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            // Codex names arrive later than the transcript; refresh the title only.
            if (hit.chat && root.agent === 'codex' && names.has(hit.chat.id)) hit.chat.title = names.get(hit.chat.id)!
            return hit.chat
          }
          let chat: ChatInfo | null = null
          try {
            const head = await readChunk(f, st.size, 'head', HEAD)
            const tail = st.size > HEAD ? await readChunk(f, st.size, 'tail', TAIL) : head
            const c = root.agent === 'claude' ? parseClaude(head, tail) : parseCodex(head, tail, names)
            if (c) chat = { ...c, where: root.where, account: root.account, size: st.size, at: c.at || st.mtimeMs }
          } catch {
            /* unreadable: skip */
          }
          this.cache.set(f, { mtimeMs: st.mtimeMs, size: st.size, chat })
          if (chat) this.known.set(`${chat.agent}:${chat.where}:${chat.id}`, { file: f, chat })
          return chat
        })
        return chats.filter((c): c is ChatInfo => !!c)
      })
    )
    // The same session can show up twice (an account folder that is also the default); keep one.
    const seen = new Set<string>()
    return lists
      .flat()
      .sort((a, b) => b.at - a.at)
      .filter((c) => {
        const k = `${c.agent}:${c.where}:${c.id}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
  }

  /** A chat seen by the last list, for resuming (never trust a folder sent by a client). */
  get(agent: string, where: string, id: string): ChatInfo | undefined {
    return this.known.get(`${agent}:${where}:${id}`)?.chat
  }

  /** What the last list read in a transcript; nothing when nothing was said in it. */
  at(file: string): ChatInfo | undefined {
    return this.cache.get(file)?.chat ?? undefined
  }

  /** The folder each transcript of one root ran in, the ones nothing was said in too (no list shows those). */
  async places(root: Pick<ChatRoot, 'agent' | 'dir'> & { where: 'local' | 'wsl' }): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    await pool(await transcripts(root, true), 12, async (f) => {
      const known = this.at(f)?.cwd
      if (known) return void out.set(f, known)
      const st = await fsp.stat(f).catch(() => null)
      const head = st?.size ? await readChunk(f, st.size, 'head', HEAD).catch(() => '') : ''
      const cwd = /"cwd":("(?:[^"\\]|\\.)*")/.exec(head)?.[1]
      if (cwd) out.set(f, JSON.parse(cwd) as string)
    })
    return out
  }

  /** It was open in Claude Code's Remote Control: claude.ai/code may have a copy. */
  async wasRemote(file: string): Promise<boolean> {
    const st = await fsp.stat(file).catch(() => null)
    if (!st) return false
    for (const part of ['head', 'tail'] as const) if ((await readChunk(file, st.size, part, part === 'head' ? HEAD : TAIL).catch(() => '')).includes('"type":"bridge-session"')) return true
    return false
  }

  /** Deleted transcripts: nothing read from them stays in memory. */
  forget(files: string[]): void {
    const gone = new Set(files)
    for (const f of gone) this.cache.delete(f)
    for (const [k, v] of this.known) if (gone.has(v.file)) this.known.delete(k)
    this.reads.clear()
  }

  /** The transcript file behind a chat seen by the last list. */
  fileOf(agent: string, where: string, id: string): string | undefined {
    return this.known.get(`${agent}:${where}:${id}`)?.file
  }

  /**
   * A whole conversation, read back: what was said, the files it changed or read and the
   * commands it ran. Read line by line, so even a huge transcript doesn't sit in memory.
   */
  async read(chat: ChatInfo): Promise<{ turns: ChatTurn[]; files: ChatFile[]; commands: string[] }> {
    const file = this.fileOf(chat.agent, chat.where, chat.id)
    if (!file) throw new Error('That conversation’s file is gone.')
    // Paging through one chat reads it once: kept while the file is unchanged.
    const st = await fsp.stat(file).catch(() => null)
    if (!st) throw new Error('That conversation’s file is gone.')
    const key = `${chat.agent}:${chat.id}:${file}:${st.size}:${st.mtimeMs}`
    const hit = this.reads.get(key)
    if (hit) return hit
    const out = await this.readFresh(chat, file)
    this.reads.set(key, out)
    while (this.reads.size > 4) this.reads.delete(this.reads.keys().next().value!)
    return out
  }

  private reads = new Map<string, { turns: ChatTurn[]; files: ChatFile[]; commands: string[] }>()

  private async readFresh(chat: ChatInfo, file: string): Promise<{ turns: ChatTurn[]; files: ChatFile[]; commands: string[] }> {
    const r = new TranscriptReader(chat.agent)
    if (chat.agent === 'opencode') {
      const db = await openDb(file)
      if (!db) throw new Error('Reading OpenCode chats needs a newer Switchboard (built-in SQLite).')
      try {
        const rows = db
          .prepare(
            `SELECT p.data AS data, json_extract(m.data, '$.role') AS role, p.time_created AS at FROM part p JOIN message m ON m.id = p.message_id
             WHERE p.session_id = ? ORDER BY p.time_created, p.id`
          )
          .all(chat.id) as { data: string; role: string; at: number }[]
        for (const row of rows) {
          try {
            r.openCodePart(JSON.parse(row.data) as Record<string, unknown>, row.role, row.at)
          } catch {
            /* one bad row */
          }
        }
      } finally {
        db.close()
      }
      return r.result()
    }
    const lines = readline.createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity })
    for await (const line of lines) r.line(line)
    return r.result()
  }

  /** Where a conversation is kept, by its id alone: a transcript file, or an OpenCode data folder. */
  async locate(agent: ChatAgent, roots: ChatRoot[], id: string): Promise<{ file: string; dir: string; db: boolean } | undefined> {
    const exists = (f: string): Promise<boolean> => fsp.stat(f).then((s) => s.isFile(), () => false)
    for (const root of roots.filter((r) => r.agent === agent)) {
      if (agent === 'opencode') {
        if ((await this.openCode(root)).some((c) => c.id === id)) return { file: path.join(root.dir, 'opencode.db'), dir: root.dir, db: true }
      } else if (agent === 'claude') {
        const hits = await pool(await dirs(path.join(root.dir, 'projects')), 24, async (d) => ((await exists(path.join(d, `${id}.jsonl`))) ? path.join(d, `${id}.jsonl`) : null))
        const file = hits.find(Boolean)
        if (file) return { file, dir: root.dir, db: false }
      } else {
        const file = (await transcripts(root)).find((f) => f.endsWith(`${id}.jsonl`))
        if (file) return { file, dir: root.dir, db: false }
      }
    }
    return undefined
  }

  /** Follows an OpenCode conversation: read again from a private copy whenever its database changed. */
  openCodeFeed(dir: string, id: string, fileId: FileId): { empty: boolean; all(): FeedUpdate; poll(): Promise<FeedUpdate | null>; earlier(): void } {
    const root: ChatRoot = { agent: 'opencode', where: 'local', dir }
    const copy = path.join(this.tmpDir, `opencode-live-${crypto.createHash('sha1').update(dir).digest('hex').slice(0, 8)}.db`)
    let sig = ''
    let sent: string[] = []
    let feed = new ChatFeed('opencode', fileId)
    const all = (): FeedUpdate => ({ reset: true, items: feed.items, more: false })
    return {
      get empty() {
        return feed.items.length === 0
      },
      all,
      earlier: () => void (sig = ''),
      poll: async () => {
        const now = await dbSig(root.dir)
        if (!now || now === sig) return null
        const db = await copyDb(path.join(dir, 'opencode.db'), copy)
        if (!db) return null
        const next = new ChatFeed('opencode', fileId)
        try {
          const rows = db
            .prepare(
              `SELECT p.data AS data, json_extract(m.data, '$.role') AS role, p.time_created AS at FROM part p JOIN message m ON m.id = p.message_id
               WHERE p.session_id = ? ORDER BY p.time_created, p.id`
            )
            .all(id) as { data: string; role: string; at: number }[]
          for (const r of rows) next.openCodePart(JSON.parse(r.data) as Record<string, unknown>, r.role, r.at)
        } finally {
          db.close()
        }
        const first = !sig
        sig = now
        feed = next
        const was = sent
        sent = feed.items.map((x) => JSON.stringify(x))
        // Fewer entries than before (undone, or compacted away): send the whole thing again.
        if (first || sent.length < was.length) return all()
        const items = feed.items.filter((_, i) => sent[i] !== was[i])
        return items.length ? { reset: false, items, more: false } : null
      }
    }
  }

  /** WSL's home folder as Windows sees it (`\\wsl.localhost\<distro>\home\<user>`), or null. */
  wslHomeFolder(): Promise<string | null> {
    return process.platform === 'win32' ? this.wslHomeDir() : Promise.resolve(null)
  }

  /**
   * Search inside transcripts, newest first, until `limit` hits or the time runs out. Only what
   * people and agents said is matched, not tool output.
   */
  async searchText(chats: ChatInfo[], q: string, o: { limit?: number; ms?: number } = {}): Promise<{ hits: Map<string, string>; done: boolean }> {
    const hits = new Map<string, string>()
    const needle = q.toLowerCase()
    const until = Date.now() + (o.ms ?? 6000)
    // OpenCode: one query per database copy instead of reading files.
    const byDb = new Map<string, ChatInfo[]>()
    for (const c of chats) {
      if (c.agent !== 'opencode') continue
      const f = this.known.get(`${c.agent}:${c.where}:${c.id}`)?.file
      if (f) (byDb.get(f) ?? byDb.set(f, []).get(f)!).push(c)
    }
    for (const [file, list] of byDb) {
      const db = await openDb(file)
      if (!db) continue
      try {
        const want = new Set(list.map((c) => c.id))
        const rows = db
          .prepare(`SELECT session_id AS sid, json_extract(data, '$.text') AS text FROM part WHERE json_extract(data, '$.type') = 'text' AND instr(lower(json_extract(data, '$.text')), ?) > 0 LIMIT 400`)
          .all(needle) as { sid: string; text: string }[]
        for (const r of rows) {
          const c = list.find((x) => x.id === r.sid)
          if (!c || !want.has(c.id) || hits.has(`opencode:${c.where}:${c.id}`)) continue
          const s = snippet(JSON.stringify({ type: 'user', message: { content: r.text } }), q)
          if (s) hits.set(`opencode:${c.where}:${c.id}`, s)
        }
      } catch {
        /* an older or newer OpenCode schema: skip */
      } finally {
        db.close()
      }
    }
    for (const c of chats) {
      if (c.agent === 'opencode') continue
      if (Date.now() > until) return { hits, done: false }
      if (hits.size >= (o.limit ?? 60)) return { hits, done: false }
      const file = this.known.get(`${c.agent}:${c.where}:${c.id}`)?.file
      if (!file || c.size > 200 * 1024 * 1024) continue
      try {
        const text = await fsp.readFile(file, 'utf8')
        if (!text.toLowerCase().includes(needle)) continue
        for (const line of text.split('\n')) {
          if (!line.toLowerCase().includes(needle)) continue
          const s = snippet(line, q)
          if (s) {
            hits.set(`${c.agent}:${c.where}:${c.id}`, s)
            break
          }
        }
      } catch {
        /* skip */
      }
    }
    return { hits, done: true }
  }
}
