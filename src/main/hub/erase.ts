import crypto from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import type { ChatInfo, ChatRef, DeleteChats, DeleteEntry, DeletePlan, DeleteResult } from '../../shared/protocol'
import type { Chats, ChatRoot } from './chats'
import { forgetPrompts, runningClaude } from './claude-traces'
import { folderKey, folderWithin } from './sides'
import { BUSY_MS, chatsOf, removeChats, sizeOf, type ChatFolder, type StoredChat } from './storage'

/**
 * Deleting chats for good, one or a whole project's, for the app and for `sb`. A client names a chat
 * by its id; the hub looks it up among the chats it finds for that person, shows what would go (a
 * plan), and then deletes that plan and nothing else. design.md 8.3 has the reasoning.
 */

export type EraseFolder = ChatFolder & { label: string; canDelete: boolean }

/** A line, as far as its chat matters: open, ended or removed. */
export interface EraseLine {
  id: string
  personId: string
  name: string
  title: string
  kind: string
  where: 'local' | 'wsl'
  /** Every chat it would open again. */
  chats: string[]
  alive: boolean
  removed?: boolean
  handedTo?: string
  /** The chat of the line that opened it. */
  parentChat?: string
}

export interface EraseDeps {
  folders(person: string): Promise<EraseFolder[]>
  roots(person: string): Promise<ChatRoot[]>
  chats: Chats
  /** Every profile's lines, the removed ones too. */
  lines(): EraseLine[]
  /** Codex's own command for one sign-in. */
  codexDelete(f: ChatFolder): Promise<(id: string) => Promise<boolean>>
  /** Forget these ended or removed lines: their place in the lists, last screens and saved output. */
  dropLines(person: string, ids: string[]): void
  /** A project's chats are gone: forget its folder too, if it's no longer there. */
  dropPlace?(person: string, where: 'local' | 'wsl', dir: string): Promise<void>
  /** Take these out of the activity log's text; false when it couldn't be changed. */
  redact?(person: string, what: { lines: string[]; titles: string[]; places: { where: 'local' | 'wsl'; dir: string }[] }): boolean
}

interface Doomed {
  f: EraseFolder
  c: StoredChat
  entry: DeleteEntry
}

interface Kept {
  person: string
  what: DeleteChats
  plan: DeletePlan
  files: Set<string>
  related: Set<string>
  at: number
}

export class EraseError extends Error {}
const no = (message: string): never => {
  throw new EraseError(message)
}

const MAX_SHOWN = 100
const LOG_NOTE = 'Switchboard’s activity log keeps the time of its entries about this, marked as redacted. Messages its lines sent to other lines before version 0.5.17 stay in it.'
const PLAN_MS = 45 * 60_000
const keyOf = (r: ChatRef): string => `${r.agent}:${r.where}:${r.id}`
const n = (count: number, what: string): string => `${count} ${what}${count === 1 ? '' : 's'}`
export const mb = (b: number): string => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`)

/** Only what a client may say: a chat's agent, side and id. */
export function cleanRef(v: unknown): ChatRef | null {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  if (o.agent !== 'claude' && o.agent !== 'codex' && o.agent !== 'opencode') return null
  if (o.where !== 'local' && o.where !== 'wsl') return null
  if (typeof o.id !== 'string' || !/^[\w-]{1,80}$/.test(o.id)) return null
  return { agent: o.agent, where: o.where, id: o.id }
}

export class Eraser {
  private plans = new Map<string, Kept>()

  constructor(private d: EraseDeps) {}

  /** What deleting this would take, and what would stay. Changes nothing. */
  async plan(person: string, v: unknown): Promise<DeletePlan> {
    const ref = cleanRef(v) ?? no('That isn’t a chat Switchboard knows.')
    const o = v as Partial<DeleteChats>
    const only = o.only === 'claude' || o.only === 'codex' || o.only === 'opencode' ? o.only : undefined
    const what: DeleteChats = { ...ref!, ...(o.project === true && { project: true, inside: o.inside === true, ...(only && { only }) }) }
    const { go, kept, inside, folder, all, oldest } = await this.look(person, what)
    const lines = this.linesOn(person, go)
    const related = this.relatedTo(person, [...go.map((x) => x.entry), ...kept], all)
    let bytes = 0
    for (const x of go) bytes += x.entry.size
    const notes = await this.notes(go, lines, !!what.project)
    const plan: DeletePlan = {
      id: crypto.randomUUID(),
      folder,
      count: go.length,
      bytes,
      ...(oldest && { oldest }),
      chats: go.slice(0, MAX_SHOWN).map((x) => x.entry),
      kept: kept.slice(0, MAX_SHOWN),
      lines: lines.map((l) => ({ id: l.id, name: l.name, title: l.title, ...(l.removed && { removed: true as const }) })),
      ...(what.project && inside.count && !what.inside ? { inside } : {}),
      related,
      notes
    }
    const now = Date.now()
    for (const [k, p] of this.plans) if (now - p.at > PLAN_MS) this.plans.delete(k)
    if (this.plans.size >= 50) this.plans.delete(this.plans.keys().next().value!)
    this.plans.set(plan.id, { person, what, plan, files: new Set(go.map((x) => x.c.file)), related: new Set(related.map(keyOf)), at: now })
    return plan
  }

  /** A plan this person was shown, for asking them about it. */
  shown(person: string, id: unknown): DeletePlan {
    return this.kept(person, id).plan
  }

  private kept(person: string, id: unknown): Kept {
    const p = typeof id === 'string' ? this.plans.get(id) : undefined
    return p && p.person === person && Date.now() - p.at <= PLAN_MS ? p : no('That was a while ago. Look at what would be deleted again first.')
  }

  /** The related chats of a plan that were picked too. */
  picked(person: string, id: unknown, also: unknown): DeleteEntry[] {
    const p = this.kept(person, id)
    const want = new Set((Array.isArray(also) ? also : []).map(cleanRef).filter((r): r is ChatRef => !!r).map(keyOf))
    return p.plan.related.filter((r) => want.has(keyOf(r)))
  }

  /** Delete what a plan showed, less anything that came into use since. */
  async run(person: string, id: unknown, also?: unknown): Promise<DeleteResult> {
    const p = this.kept(person, id)
    const extra = this.picked(person, id, also)
    const first = await this.look(person, p.what)
    const go = first.go.filter((x) => p.files.has(x.c.file))
    const kept = [...first.kept]
    for (const r of extra) {
      const more = await this.look(person, r).catch(() => null)
      for (const x of more?.go ?? []) if (!go.some((y) => y.c.file === x.c.file)) go.push(x)
      for (const k of more?.kept ?? []) if (!kept.some((y) => keyOf(y) === keyOf(k))) kept.push(k)
    }
    if (!go.length && (!p.what.project || kept.length)) no(kept[0]?.why ?? 'There’s nothing left to delete.')
    this.plans.delete(p.plan.id)

    const notes = await this.notes(go, this.linesOn(person, go), !!p.what.project)
    const done: Doomed[] = []
    const failed: DeleteEntry[] = []
    let bytes = 0
    const open = (x: Doomed): boolean => this.d.lines().some((l) => l.alive && this.isOn(l, x))
    for (const f of new Set(go.map((x) => x.f))) {
      const mine = new Map(go.filter((x) => x.f === f).map((x) => [x.c, x]))
      const r = await removeChats([...mine.keys()], { remove: f.agent === 'codex' ? await this.d.codexDelete(f) : undefined, spare: (c) => open(mine.get(c)!) })
      bytes += r.bytes
      for (const c of r.done) done.push(mine.get(c)!)
      for (const c of r.failed) failed.push({ ...mine.get(c)!.entry, why: f.agent === 'codex' ? 'Codex couldn’t delete it.' : 'Some of its files couldn’t be deleted. Close what’s using them, then try again.' })
      for (const c of r.spared) kept.push({ ...mine.get(c)!.entry, why: 'A line opened it just now.' })
      if (f.agent === 'claude')
        // Claude Code's folder for the project, once nothing (no memory, no other chat) is in it.
        for (const dir of new Set(r.done.map((c) => path.dirname(c.file)))) await fsp.rmdir(dir).catch(() => undefined)
    }

    const prompts = await this.prompts(p.what, first, done)
    if (prompts === null) notes.push('What you typed is still in Claude Code’s prompt recall (up-arrow): its file was busy. Delete the prompts with Claude Code closed: Settings → Privacy → All of them, or edit ~/.claude/history.jsonl.')
    const lines = this.linesOn(person, done)
    if (lines.length) this.d.dropLines(person, lines.map((l) => l.id))
    this.d.chats.forget(done.map((x) => x.c.file))
    const whole = !!p.what.project && !p.what.only && !kept.length && !failed.length
    if (p.what.project && !kept.length && !failed.length) await this.d.dropPlace?.(person, first.ref.where, first.ref.cwd).catch(() => undefined)
    if (done.length) {
      const dirs = whole ? new Map([[first.ref.cwd, first.ref.where], ...(p.what.inside ? done.filter((x) => p.files.has(x.c.file)).map((x) => [x.entry.folder, x.f.where] as const) : [])]) : new Map<string, 'local' | 'wsl'>()
      const ok = this.d.redact?.(person, { lines: lines.map((l) => l.id), titles: done.map((x) => x.entry.title), places: [...dirs].map(([dir, where]) => ({ dir, where })) })
      if (ok === false) notes.splice(0, notes.length, ...notes.filter((x) => x !== LOG_NOTE), 'Switchboard’s activity log couldn’t be changed, so its entries about this stay.')
    }

    const message =
      `Deleted ${n(done.length, 'chat')} (${mb(bytes)})` +
      (lines.length ? `, and ${n(lines.length, 'line')} that had ${done.length === 1 ? 'it' : 'them'} open` : '') +
      '.' +
      (kept.length ? ` Kept ${kept.length}: ${kept[0]!.why}` : '') +
      (failed.length ? ` ${failed.length} couldn’t be deleted.` : '')
    return { message, count: done.length, bytes, lines: lines.length, prompts: prompts ?? undefined, kept, failed, notes }
  }

  // ── Looking ───────────────────────────────────────────────────────────────

  private async look(person: string, what: DeleteChats) {
    const roots = await this.d.roots(person)
    const folders = await this.d.folders(person)
    const all = await this.d.chats.list(roots, true)
    const ref = all.find((c) => keyOf(c) === keyOf(what)) ?? no('That chat isn’t on this computer anymore.')
    const here = folderKey(ref!.where, ref!.cwd)

    const found: Doomed[] = []
    const kept: DeleteEntry[] = []
    const inside = { count: 0, bytes: 0 }
    const take = async (f: EraseFolder, c: StoredChat, cwd: string): Promise<void> => {
      const i = this.d.chats.at(c.file)
      const entry: DeleteEntry = { agent: f.agent, where: f.where, id: c.id, title: i?.title ?? 'Nothing said in it', folder: cwd, label: f.label, at: i?.at || c.mtime, size: await sizeOf(c) }
      found.push({ f, c, entry })
    }
    for (const f of folders) {
      if (what.project ? what.only && what.only !== f.agent : f.agent !== what.agent || f.where !== what.where) continue
      const stored = await chatsOf(f)
      if (!what.project) {
        const file = this.d.chats.fileOf(what.agent, what.where, what.id)
        for (const c of stored) if (c.id === what.id || c.file === file) await take(f, c, this.d.chats.at(c.file)?.cwd ?? ref!.cwd)
        continue
      }
      const places = await this.d.chats.places(f)
      for (const c of stored) {
        const cwd = places.get(c.file)
        if (!cwd) continue
        const key = folderKey(f.where, cwd)
        if (key === here || (what.inside && folderWithin(key, here))) await take(f, c, cwd)
        else if (folderWithin(key, here)) {
          inside.count++
          inside.bytes += await sizeOf(c)
        }
      }
    }
    // OpenCode keeps its chats in a database of its own.
    for (const c of all) {
      if (c.agent !== 'opencode' || (what.project ? what.only && what.only !== 'opencode' : keyOf(c) !== keyOf(what))) continue
      const key = folderKey(c.where, c.cwd)
      if (what.project && key !== here && !(what.inside && folderWithin(key, here))) continue
      kept.push({ agent: c.agent, where: c.where, id: c.id, title: c.title, folder: c.cwd, label: 'OpenCode', at: c.at, size: c.size, why: 'OpenCode leaves the text in its database when it deletes a chat, so Switchboard doesn’t offer it.' })
    }

    const running = new Map<EraseFolder, Set<string> | null>()
    for (const f of new Set(found.map((x) => x.f))) running.set(f, f.agent === 'claude' ? await runningClaude(f.dir) : null)
    const go: Doomed[] = []
    for (const x of found) {
      const why = this.whyNot(person, x, running.get(x.f) ?? null, !!this.d.chats.at(x.c.file)?.auto)
      if (why) kept.push({ ...x.entry, why })
      else go.push(x)
    }
    const newest = (a: { at: number }, b: { at: number }): number => b.at - a.at
    go.sort((a, b) => newest(a.entry, b.entry))
    kept.sort(newest)
    return { ref: ref!, here, folder: ref!.cwd, all, folders, go, kept, inside, running, oldest: go.at(-1)?.entry.at }
  }

  private isOn(l: EraseLine, x: Doomed): boolean {
    return l.kind === x.f.agent && l.where === x.f.where && l.chats.includes(x.c.id)
  }

  /** Why a chat must stay for now, with what to do about it. */
  private whyNot(person: string, x: Doomed, running: Set<string> | null, auto: boolean): string | undefined {
    if (!x.f.canDelete) return 'Codex isn’t installed on this computer, and its chats can only be deleted with it.'
    const on = this.d.lines().filter((l) => this.isOn(l, x))
    const other = on.find((l) => l.personId !== person)
    if (other) return 'It’s in a line of another profile.'
    const live = on.find((l) => l.alive)
    if (live) return `It’s open in @${live.name}. Pause or end that line first.`
    if (running?.has(x.c.id)) return 'It’s open in Claude Code outside Switchboard. Close it there first.'
    // Nothing has it open for certain: Claude Code's own list says so, or the line that had it ended.
    if ((running && !auto) || on.some((l) => !l.removed)) return undefined
    const left = BUSY_MS - (Date.now() - x.c.mtime)
    return left > 0 ? `It was written to in the last few minutes, so it may still be running. Try again in ${Math.max(1, Math.ceil(left / 60_000))} min.` : undefined
  }

  /** This person's ended and removed lines on these chats: they couldn't open them again. */
  private linesOn(person: string, go: Doomed[]): EraseLine[] {
    return this.d.lines().filter((l) => l.personId === person && !l.alive && go.some((x) => this.isOn(l, x)))
  }

  /** Other chats about the same work that Switchboard knows of: copies, handoffs, and helpers' chats. */
  private relatedTo(person: string, of: ChatRef[], all: ChatInfo[]): DeleteEntry[] {
    const have = new Set(of.map(keyOf))
    const out = new Map<string, DeleteEntry>()
    const byRef = new Map(all.map((c) => [keyOf(c), c]))
    const add = (r: ChatRef, why: string): void => {
      const c = byRef.get(keyOf(r))
      if (c && !have.has(keyOf(r)) && !out.has(keyOf(r))) out.set(keyOf(r), { agent: c.agent, where: c.where, id: c.id, title: c.title, folder: c.cwd, label: c.agent, at: c.at, size: c.size, why })
    }
    const ids = new Set(of.map((r) => r.id))
    for (const c of all) if (ids.has(c.id)) add(c, 'A copy of it, from when its line moved.')
    const lines = this.d.lines().filter((l) => l.personId === person)
    const mine = lines.filter((l) => of.some((r) => r.agent === l.kind && r.where === l.where && l.chats.includes(r.id)))
    const refs = (l: EraseLine): ChatRef[] => l.chats.map((id) => ({ agent: l.kind as ChatRef['agent'], where: l.where, id }))
    for (const l of mine) {
      for (const t of lines) {
        if (t.id === l.handedTo) for (const r of refs(t)) add(r, `@${l.name} handed its work to it.`)
        if (t.handedTo === l.id) for (const r of refs(t)) add(r, `@${t.name} handed this work over from it.`)
      }
    }
    for (const t of lines) if (t.parentChat && ids.has(t.parentChat)) for (const r of refs(t)) add(r, `From @${t.name}, a line it opened.`)
    return [...out.values()].slice(0, 20)
  }

  /** What stays whatever Switchboard does, said before and after. */
  private async notes(go: Doomed[], lines: EraseLine[], project: boolean): Promise<string[]> {
    const out: string[] = []
    const has = (a: string): boolean => go.some((x) => x.f.agent === a)
    if (has('claude')) {
      for (const x of go)
        if (await this.d.chats.wasRemote(x.c.file)) {
          out.push(`${go.length === 1 ? 'It was' : 'Some were'} open in Remote Control, so a copy may be on claude.ai/code. Delete it there too.`)
          break
        }
      out.push(`Claude’s memory${project ? ' of the project' : ''} and your files stay. Claude Code’s settings (.claude.json and its backups) may still list the chat’s id, not what was said.`)
    }
    if (has('codex')) out.push('What you typed stays in Codex’s own prompt recall (history.jsonl in its folder), and traces of the title and first message can stay in its database until Codex reuses the space.')
    if (lines.some((l) => l.handedTo)) out.push('A handoff brief in ~/.agents/handoffs may quote it.')
    if (go.length) out.push(LOG_NOTE)
    return out
  }

  /** The prompts you typed in what was deleted; for a project, also the ones whose chat was already gone. Null: couldn't. */
  private async prompts(what: DeleteChats, seen: { here: string; folders: EraseFolder[]; running: Map<EraseFolder, Set<string> | null> }, done: Doomed[]): Promise<number | null> {
    let total: number | null = 0
    for (const f of seen.folders) {
      if (f.agent !== 'claude') continue
      const gone = new Set(done.filter((x) => x.f === f).map((x) => x.c.id))
      const whole = !!what.project && (!what.only || what.only === 'claude')
      if (!gone.size && !whole) continue
      // Still there, or just started and not written yet.
      const still = new Set([...(await chatsOf(f)).map((c) => c.id), ...((whole && (seen.running.get(f) ?? (await runningClaude(f.dir)))) || []), ...this.d.lines().filter((l) => l.alive).flatMap((l) => l.chats)])
      const r = await forgetPrompts(f.dir, (id, project) => {
        if (gone.has(id)) return true
        if (!whole || !project || still.has(id)) return false
        const key = folderKey(f.where, project)
        return key === seen.here || (!!what.inside && folderWithin(key, seen.here))
      })
      total = r === null || total === null ? null : total + r
    }
    return total
  }
}
