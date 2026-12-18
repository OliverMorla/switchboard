import fs from 'node:fs'
import type { ChildLine } from '../../shared/protocol'

/** A line another line opened. Kept after it leaves the sidebar, so its work can still be found. */
export interface ChildRecord extends Omit<ChildLine, 'state' | 'parent'> {
  person: string
  parent: string
  /** The parent's call sign, for when it has left the sidebar too. */
  parentName?: string
  /** The parent's conversation then: it finds its children again when reopened in a new line. */
  parentChat?: string
}

const MAX = 2000

export class Family {
  private list: ChildRecord[]
  private dirty = false

  constructor(private file: string) {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      this.list = Array.isArray(v) ? v.filter((r): r is ChildRecord => !!r && typeof r.id === 'string' && typeof r.parent === 'string' && typeof r.person === 'string') : []
    } catch {
      this.list = []
    }
  }

  /** Add a child, or update what's known about it. */
  note(r: ChildRecord): void {
    let i = this.list.findIndex((x) => x.id === r.id)
    // The same conversation, opened again in a new line.
    if (i < 0 && r.chat) i = this.list.findIndex((x) => x.person === r.person && x.kind === r.kind && x.chat === r.chat)
    const was = this.list[i]
    // The conversation it was opened from doesn't change when the parent moves on to another.
    const next = was ? { ...was, ...r, chat: r.chat ?? was.chat, parentChat: was.parentChat ?? r.parentChat } : r
    if (was && JSON.stringify(was) === JSON.stringify(next)) return
    if (was) this.list[i] = next
    else this.list.push(next)
    if (this.list.length > MAX) this.list = this.list.slice(-MAX)
    this.dirty = true
  }

  /** The lines a line opened, newest first. */
  of(person: string, parent: string, chat?: string): ChildRecord[] {
    return this.list.filter((r) => r.person === person && (r.parent === parent || (!!chat && r.parentChat === chat))).sort((a, b) => b.at - a.at)
  }

  /** Every line that another line opened, newest first. */
  all(person: string): ChildRecord[] {
    return this.list.filter((r) => r.person === person).sort((a, b) => b.at - a.at)
  }

  byId(person: string, id: string): ChildRecord | undefined {
    return this.list.find((r) => r.person === person && r.id === id)
  }

  /** Drop the ones that left the sidebar. */
  forget(person: string, open: (id: string) => boolean): void {
    this.list = this.list.filter((r) => r.person !== person || open(r.id))
    this.dirty = true
  }

  /** Forget these lines, and that others were opened from their conversations. */
  dropLines(person: string, ids: string[]): void {
    const want = new Set(ids)
    const chats = new Set(this.list.filter((r) => r.person === person && want.has(r.id) && r.chat).map((r) => r.chat))
    this.list = this.list.filter((r) => r.person !== person || !want.has(r.id)).map((r) => (r.person === person && (want.has(r.parent) || (r.parentChat && chats.has(r.parentChat))) ? { ...r, parentChat: undefined } : r))
    this.dirty = true
  }

  /** What's known about a conversation that a line opened. */
  byChat(person: string, kind: string, chat: string): ChildRecord | undefined {
    return this.list.findLast((r) => r.person === person && r.kind === kind && r.chat === chat)
  }

  save(): void {
    if (!this.dirty) return
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list), { mode: 0o600 })
    fs.renameSync(`${this.file}.tmp`, this.file)
    this.dirty = false
  }
}
