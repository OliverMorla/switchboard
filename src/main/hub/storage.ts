import { promises as fsp } from 'node:fs'
import path from 'node:path'

/**
 * Chat transcripts and caches the agent CLIs keep on this computer. Deleting here frees space and
 * removes the local copies; it never touches what a provider keeps on its own servers.
 */

/** A folder of one agent's chats: its config folder (`~/.claude`, `~/.codex`…) on one side. */
export interface ChatFolder {
  agent: 'claude' | 'codex'
  where: 'local' | 'wsl'
  dir: string
  account?: string
}

export interface Tally {
  count: number
  bytes: number
}

const MINUTE = 60_000
/** Files written this recently may belong to a chat that's running right now: always kept. */
export const BUSY_MS = 10 * MINUTE

async function size(p: string): Promise<number> {
  const st = await fsp.lstat(p).catch(() => null)
  if (!st) return 0
  if (!st.isDirectory()) return st.size
  let n = 0
  for (const e of await fsp.readdir(p).catch(() => [] as string[])) n += await size(path.join(p, e))
  return n
}

/** One chat: its transcript, plus what belongs to it alone. */
export interface StoredChat {
  id: string
  file: string
  /** Counted in its size. */
  extra: string[]
  /** Deleted with it, but counted as caches (`CLAUDE_CACHES`). */
  also: string[]
  mtime: number
}

/** Claude Code's folders with one entry per chat, named by its id (code.claude.com/docs/en/claude-directory). */
const PER_CHAT = ['file-history', 'tasks', 'uploads', 'session-env', 'image-cache', 'dev-mods']
/** The same among its caches, as `<folder>/<id><ending>`. */
const PER_CHAT_CACHES = [
  ['debug', '.txt'],
  ['usage-data/session-meta', '.json'],
  ['usage-data/facets', '.json']
] as const

/** A name that can stand for a chat in a path. The project's `memory/` folder is never one. */
const plainId = (id: string): boolean => /^[\w-]+$/.test(id) && id !== 'memory'

/** The chat an old subagent transcript (`agent-….jsonl` beside the chats) belongs to. */
async function parentOf(file: string): Promise<string | undefined> {
  const h = await fsp.open(file, 'r').catch(() => null)
  if (!h) return undefined
  try {
    const { bytesRead, buffer } = await h.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0)
    return /"sessionId":"([\w-]+)"/.exec(buffer.toString('utf8', 0, bytesRead))?.[1]
  } catch {
    return undefined
  } finally {
    await h.close()
  }
}

async function claudeChats(dir: string): Promise<StoredChat[]> {
  const out: StoredChat[] = []
  const names = async (d: string): Promise<Set<string>> => new Set(await fsp.readdir(d).catch(() => [] as string[]))
  const perChat = await Promise.all(PER_CHAT.map(async (d) => [path.join(dir, d), await names(path.join(dir, d))] as const))
  const caches = await Promise.all(PER_CHAT_CACHES.map(async ([d, end]) => [path.join(dir, ...d.split('/')), end, await names(path.join(dir, ...d.split('/')))] as const))
  const todos = [...(await names(path.join(dir, 'todos')))]
  const projects = path.join(dir, 'projects')
  for (const p of await fsp.readdir(projects).catch(() => [] as string[])) {
    const pdir = path.join(projects, p)
    const here = await names(pdir)
    const ids = new Set([...here].filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -6)))
    // Copies Claude Code set aside (`<id>.orphaned-….jsonl`, `<id>.jsonl.superseded-…`) and old
    // subagent transcripts go with their chat.
    const mine = new Map<string, string[]>()
    const give = (id: string, n: string): void => void (mine.get(id) ?? mine.set(id, []).get(id)!).push(path.join(pdir, n))
    for (const n of here) {
      const aside = /^([\w-]+)(?:\.orphaned-.+\.jsonl|\.jsonl\.superseded-.+)$/.exec(n)?.[1]
      const parent = aside ?? (/^agent-[\w-]+\.jsonl$/.test(n) ? await parentOf(path.join(pdir, n)) : undefined)
      if (!parent || !ids.has(parent) || n === `${parent}.jsonl`) continue
      give(parent, n)
      ids.delete(n.slice(0, -6))
    }
    for (const id of ids) {
      const file = path.join(pdir, `${id}.jsonl`)
      const st = await fsp.stat(file).catch(() => null)
      if (!st) continue
      const own = plainId(id)
      out.push({
        id,
        file,
        extra: [
          ...(mine.get(id) ?? []),
          // `<project>/<id>/`: subagents, tool results.
          ...(own && here.has(id) ? [path.join(pdir, id)] : []),
          ...(own ? perChat.filter(([, has]) => has.has(id)).map(([d]) => path.join(d, id)) : [])
        ],
        also: own
          ? [...caches.filter(([, end, has]) => has.has(id + end)).map(([d, end]) => path.join(d, id + end)), ...todos.filter((n) => n.startsWith(`${id}-agent-`)).map((n) => path.join(dir, 'todos', n))]
          : [],
        mtime: st.mtimeMs
      })
    }
  }
  return out
}

async function codexChats(dir: string): Promise<StoredChat[]> {
  const out: StoredChat[] = []
  const walk = async (d: string, depth: number): Promise<void> => {
    for (const n of await fsp.readdir(d).catch(() => [] as string[])) {
      const p = path.join(d, n)
      if (depth > 0) {
        await walk(p, depth - 1)
        continue
      }
      if (!n.endsWith('.jsonl')) continue
      const st = await fsp.stat(p).catch(() => null)
      const id = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(n)?.[1] ?? n
      if (st) out.push({ id, file: p, extra: [], also: [], mtime: st.mtimeMs })
    }
  }
  await walk(path.join(dir, 'sessions'), 3) // sessions/YYYY/MM/DD/rollout-….jsonl
  await walk(path.join(dir, 'archived_sessions'), 0)
  return out
}

/** Every chat in a folder, with what goes when it's deleted. */
export const chatsOf = (f: ChatFolder): Promise<StoredChat[]> => (f.agent === 'claude' ? claudeChats(f.dir) : codexChats(f.dir))

/** Prompt recall (up-arrow) across all chats: removed only with "delete all". */
const promptHistory = (f: ChatFolder): string => path.join(f.dir, 'history.jsonl')

/** What a chat takes: its transcript and the folders that are its own. */
export async function sizeOf(c: StoredChat): Promise<number> {
  let n = 0
  for (const p of [c.file, ...c.extra]) n += await size(p)
  return n
}

export async function measureChats(f: ChatFolder): Promise<Tally & { oldest?: number }> {
  const chats = await chatsOf(f)
  let bytes = 0
  for (const c of chats) bytes += await sizeOf(c)
  return { count: chats.length, bytes, oldest: chats.length ? Math.min(...chats.map((c) => c.mtime)) : undefined }
}

/**
 * Delete these chats. `remove` deletes one through the agent's own command (Codex keeps indexes of
 * its sessions); without it the files are removed, the transcript last, so a chat that couldn't be
 * deleted whole is still in the list. `spare` is asked right before each one.
 */
export async function removeChats(todo: StoredChat[], o: { remove?: (id: string) => Promise<boolean>; spare?: (c: StoredChat) => boolean } = {}): Promise<{ done: StoredChat[]; failed: StoredChat[]; spared: StoredChat[]; bytes: number }> {
  const r = { done: [] as StoredChat[], failed: [] as StoredChat[], spared: [] as StoredChat[], bytes: 0 }
  const one = async (c: StoredChat): Promise<void> => {
    const b = await sizeOf(c)
    if (o.spare?.(c)) return void r.spared.push(c)
    try {
      if (o.remove) {
        if (!(await o.remove(c.id))) return void r.failed.push(c)
      } else for (const p of [...c.extra, ...c.also, c.file]) await fsp.rm(p, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      return void r.failed.push(c)
    }
    r.bytes += b
    r.done.push(c)
  }
  // A few at a time: the agent's own command starts a process per chat.
  for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(one))
  return r
}

/**
 * Delete chats last written more than `days` ago (0: all of them). Chats open in a line, and any
 * written in the last few minutes, are kept. `remove` deletes one chat through the agent's own
 * command (Codex keeps indexes of its sessions); without it the files are removed.
 */
export async function deleteChats(
  f: ChatFolder,
  days: number,
  inUse: Set<string>,
  o: { now?: number; remove?: (id: string) => Promise<boolean> } = {}
): Promise<Tally & { kept: number; failed: number; done: StoredChat[] }> {
  const now = o.now ?? Date.now()
  const cutoff = days > 0 ? now - days * 24 * 60 * MINUTE : now
  let kept = 0
  const todo: StoredChat[] = []
  for (const c of await chatsOf(f)) {
    if (c.mtime > cutoff) continue
    if (inUse.has(c.id) || now - c.mtime < BUSY_MS) kept++
    else todo.push(c)
  }
  const gone = await removeChats(todo, { remove: o.remove })
  let bytes = gone.bytes
  if (days === 0) {
    bytes += await size(promptHistory(f))
    await fsp.rm(promptHistory(f), { force: true })
  }
  return { count: gone.done.length, bytes, kept, failed: gone.failed.length, done: gone.done }
}

/**
 * Claude Code's folders its docs list as safe to delete (code.claude.com/docs/en/claude-directory):
 * caches, debug logs, paste cache, usage data, feedback bundles and the legacy folders.
 */
export const CLAUDE_CACHES = ['cache', 'debug', 'paste-cache', 'usage-data', 'feedback-bundles', 'stats-cache.json', 'remote-settings.json', 'policy-limits.json', 'todos', 'statsig', 'logs']

/** Only Claude Code documents which of its folders are safe to delete; Codex's are left alone. */
export function cachePaths(f: ChatFolder): string[] {
  return f.agent === 'claude' ? CLAUDE_CACHES.map((n) => path.join(f.dir, n)) : []
}

export async function measure(paths: string[]): Promise<number> {
  let n = 0
  for (const p of paths) n += await size(p)
  return n
}

export async function clear(paths: string[]): Promise<number> {
  let n = 0
  for (const p of paths) {
    n += await size(p)
    await fsp.rm(p, { recursive: true, force: true })
  }
  return n
}
