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
const BUSY_MS = 10 * MINUTE

async function size(p: string): Promise<number> {
  const st = await fsp.lstat(p).catch(() => null)
  if (!st) return 0
  if (!st.isDirectory()) return st.size
  let n = 0
  for (const e of await fsp.readdir(p).catch(() => [] as string[])) n += await size(path.join(p, e))
  return n
}

/** One chat: its transcript, plus the folders that belong to it alone. */
interface Chat {
  id: string
  file: string
  extra: string[]
  mtime: number
}

async function claudeChats(dir: string): Promise<Chat[]> {
  const out: Chat[] = []
  const projects = path.join(dir, 'projects')
  for (const p of await fsp.readdir(projects).catch(() => [] as string[])) {
    const pdir = path.join(projects, p)
    for (const n of await fsp.readdir(pdir).catch(() => [] as string[])) {
      if (!n.endsWith('.jsonl')) continue
      const id = n.slice(0, -6)
      const st = await fsp.stat(path.join(pdir, n)).catch(() => null)
      if (!st) continue
      // `<project>/<id>/` (subagents, tool results) and `file-history/<id>/` belong to this chat.
      // The project's `memory/` folder is never touched.
      out.push({ id, file: path.join(pdir, n), extra: [path.join(pdir, id), path.join(dir, 'file-history', id)], mtime: st.mtimeMs })
    }
  }
  return out
}

async function codexChats(dir: string): Promise<Chat[]> {
  const out: Chat[] = []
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
      if (st) out.push({ id, file: p, extra: [], mtime: st.mtimeMs })
    }
  }
  await walk(path.join(dir, 'sessions'), 3) // sessions/YYYY/MM/DD/rollout-….jsonl
  await walk(path.join(dir, 'archived_sessions'), 0)
  return out
}

const chatsOf = (f: ChatFolder): Promise<Chat[]> => (f.agent === 'claude' ? claudeChats(f.dir) : codexChats(f.dir))

/** Prompt recall (up-arrow) across all chats: removed only with "delete all". */
const promptHistory = (f: ChatFolder): string => path.join(f.dir, 'history.jsonl')

export async function measureChats(f: ChatFolder): Promise<Tally & { oldest?: number }> {
  const chats = await chatsOf(f)
  let bytes = 0
  for (const c of chats) {
    bytes += await size(c.file)
    for (const e of c.extra) bytes += await size(e)
  }
  return { count: chats.length, bytes, oldest: chats.length ? Math.min(...chats.map((c) => c.mtime)) : undefined }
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
): Promise<Tally & { kept: number; failed: number }> {
  const now = o.now ?? Date.now()
  const cutoff = days > 0 ? now - days * 24 * 60 * MINUTE : now
  let count = 0
  let bytes = 0
  let kept = 0
  let failed = 0
  const todo: Chat[] = []
  for (const c of await chatsOf(f)) {
    if (c.mtime > cutoff) continue
    if (inUse.has(c.id) || now - c.mtime < BUSY_MS) kept++
    else todo.push(c)
  }
  const one = async (c: Chat): Promise<void> => {
    let b = 0
    for (const p of [c.file, ...c.extra]) b += await size(p)
    if (o.remove) {
      if (!(await o.remove(c.id))) return void failed++
    } else for (const p of [c.file, ...c.extra]) await fsp.rm(p, { recursive: true, force: true })
    bytes += b
    count++
  }
  // A few at a time: the agent's own command starts a process per chat.
  for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(one))
  if (days === 0) {
    bytes += await size(promptHistory(f))
    await fsp.rm(promptHistory(f), { force: true })
  }
  return { count, bytes, kept, failed }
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
