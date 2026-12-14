import { useEffect } from 'react'
import { create } from 'zustand'
import type { ChatItem } from '@shared/protocol'
import { hub } from './client'
import { useStore } from './store'

/** A message you just sent, shown until the agent's own record of it arrives. */
export interface Pending {
  key: number
  text: string
  at: number
  /** How many times the conversation says these words once this one is in it. */
  nth: number
  voice?: boolean
  files: { name: string; image: boolean; url?: string }[]
  /** The agent is asking something first (folder trust); it goes in once that's answered. */
  held?: boolean
}

export interface Chat {
  status: 'loading' | 'ok' | 'empty' | 'unsupported'
  items: ChatItem[]
  more: boolean
  /** Goes up whenever the whole conversation was sent again (ids start over). */
  epoch: number
  pending: Pending[]
}

export const NO_CHAT: Chat = { status: 'loading', items: [], more: false, epoch: 0, pending: [] }

const useChats = create<Record<string, Chat>>(() => ({}))
export const chatOf = (id: string): Chat => useChats.getState()[id] ?? NO_CHAT
const put = (id: string, p: Partial<Chat>): void => useChats.setState((s) => ({ [id]: { ...(s[id] ?? NO_CHAT), ...p } }))

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()

const matches = (text: string, items: ChatItem[]): number => items.filter((x) => (x.k === 'you' || x.k === 'note') && squash(x.text) === squash(text || 'Sent an image')).length

/** Messages you sent that the conversation doesn't show yet: each waits for its own record, even of the same words. */
export function stillPending(pending: Pending[], items: ChatItem[]): Pending[] {
  const left = pending.filter((p) => matches(p.text, items) < p.nth)
  return left.length === pending.length ? pending : left
}

/** New and changed entries into the list; both are in id order. */
export function mergeItems(items: ChatItem[], next: ChatItem[]): ChatItem[] {
  const first = items[0]?.id ?? 0
  const out = [...items]
  for (const n of next) {
    const i = n.id - first
    if (i >= 0 && i <= out.length) out[i] = n
  }
  return out
}

/** Agents don't keep every message (`/model`, `/help`): one that never turns up stops waiting. */
const COMMAND_MS = 5000
const LOST_MS = 120_000
export const notLost = (p: Pending, working: boolean, now = Date.now()): boolean => p.held || now - p.at < (p.text.startsWith('/') ? COMMAND_MS : working ? Infinity : LOST_MS)

hub.onFeed = (m) => {
  const cur = chatOf(m.id)
  const items = m.reset ? m.items : mergeItems(cur.items, m.items)
  put(m.id, { status: m.status, items, more: m.more, epoch: m.reset ? cur.epoch + 1 : cur.epoch, pending: stillPending(cur.pending, items) })
}

/** The conversations worth keeping: those of lines still in the list, and any on screen. */
export function keepChats(chats: Record<string, Chat>, has: (id: string) => boolean): Record<string, Chat> {
  const kept = Object.entries(chats).filter(([id]) => has(id))
  return kept.length === Object.keys(chats).length ? chats : Object.fromEntries(kept)
}

setInterval(() => {
  // While reconnecting the list is empty for a moment; that's no reason to forget them.
  const { conn, sessions } = useStore.getState()
  if (conn === 'open') useChats.setState((s) => keepChats(s, (id) => !!sessions[id] || watching.has(id)), true)
  for (const [id, c] of Object.entries(useChats.getState())) {
    const working = useStore.getState().sessions[id]?.state === 'working'
    const left = c.pending.filter((p) => notLost(p, working))
    if (left.length !== c.pending.length) put(id, { pending: left })
  }
}, 2000)

const watching = new Map<string, number>()

/** Follow a line's conversation while the component is on screen. */
export function useChat(id: string): Chat {
  const conn = useStore((s) => s.conn)
  useEffect(() => {
    if (conn !== 'open') return
    const n = watching.get(id) ?? 0
    watching.set(id, n + 1)
    if (!n) hub.send({ t: 'chatWatch', id })
    return () => {
      const left = (watching.get(id) ?? 1) - 1
      if (left > 0) return void watching.set(id, left)
      watching.delete(id)
      hub.send({ t: 'chatUnwatch', id })
    }
  }, [id, conn])
  return useChats((s) => s[id] ?? NO_CHAT)
}

export const loadEarlier = (id: string): void => hub.send({ t: 'chatWatch', id, earlier: true })

let key = 0
/** Send a message to a line's agent; it shows at once. Resolves false when the hub turned it down. */
export async function say(id: string, text: string, files: { id: string; name: string; image: boolean; url?: string }[] = [], o: { voice?: boolean; brief?: boolean } = {}): Promise<boolean> {
  const cur = chatOf(id)
  const t = text.trim()
  const nth = matches(t, cur.items) + cur.pending.filter((x) => squash(x.text) === squash(t)).length + 1
  const p: Pending = { key: ++key, text: t, at: Date.now(), nth, voice: o.voice, files: files.map(({ name, image, url }) => ({ name, image, url })) }
  put(id, { pending: [...chatOf(id).pending, p] })
  const r = await hub.say(id, p.text, files.map((f) => f.id), o)
  const mine = (x: Pending): boolean => x.key === p.key
  if (!r) put(id, { pending: chatOf(id).pending.filter((x) => !mine(x)) })
  else if (r.held) put(id, { pending: chatOf(id).pending.map((x) => (mine(x) ? { ...x, held: true } : x)) })
  return !!r
}

/** A run of things the agent did, folded into one line of the conversation. */
export type Row = { kind: 'said'; item: ChatItem } | { kind: 'did'; key: string; items: ChatItem[] }

export function rowsOf(items: ChatItem[]): Row[] {
  const rows: Row[] = []
  for (const it of items) {
    const last = rows.at(-1)
    if (it.k !== 'tool' || it.tool === 'ask') rows.push({ kind: 'said', item: it })
    else if (last?.kind === 'did') last.items.push(it)
    else rows.push({ kind: 'did', key: `did-${it.id}`, items: [it] })
  }
  return rows
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** "Ran 2 commands, edited 3 files", for a folded run. One step says what it was. */
export function summarize(items: ChatItem[]): string {
  if (items.length === 1) {
    const t = items[0]!
    const verb: Record<string, string> = t.state === 'running' ? { edit: 'Editing', read: 'Reading', search: 'Searching for', web: 'Looking up' } : { edit: 'Edited', read: 'Read', search: 'Searched for', web: 'Looked up' }
    return verb[t.tool ?? ''] ? `${verb[t.tool!]} ${t.text}` : t.text
  }
  const n = (k: string): ChatItem[] => items.filter((x) => x.tool === k)
  const files = (k: string): number => new Set(n(k).flatMap((x) => (x.detail ?? x.text).split('\n'))).size
  const parts = [
    n('edit').length && `edited ${count(files('edit'), 'file')}`,
    n('run').length && `ran ${count(n('run').length, 'command')}`,
    n('read').length && `read ${count(files('read'), 'file')}`,
    n('search').length && `searched ${n('search').length > 1 ? `${n('search').length} times` : 'once'}`,
    n('web').length && 'looked online',
    n('agent').length && `started ${count(n('agent').length, 'helper')}`,
    n('plan').length && 'updated the plan'
  ].filter((x): x is string => !!x)
  const named = items.filter((x) => ['run', 'edit', 'read', 'search', 'web', 'agent', 'plan'].includes(x.tool ?? '')).length
  if (items.length > named) parts.push(`used ${count(items.length - named, 'tool')}`)
  const shown = parts.slice(0, 3).join(', ')
  return shown.charAt(0).toUpperCase() + shown.slice(1)
}
