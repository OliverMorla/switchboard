import fs from 'node:fs'
import { diag } from './diag'
import type { LineRecord } from './session'

/** A line taken off the list, as it was: enough to put it back there, ended, under the same id. */
export interface RemovedRecord extends LineRecord {
  removedAt: number
}

/** The newest ones kept. A record is about 1 KB and its last screen 20, so this stays a few MB. */
export const MAX_REMOVED = 300

/**
 * Lines removed from the sidebar, so a cleared list can come back without starting anything. Their
 * conversations were never deleted; this remembers which lines there were, whose, and where.
 */
export class Removed {
  private list: RemovedRecord[]

  constructor(
    private file: string,
    /** Called for each one that's forgotten, so its saved screen goes too. */
    private forgotten: (id: string) => void
  ) {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      this.list = Array.isArray(v) ? v.filter((r): r is RemovedRecord => !!r && typeof r.id === 'string' && typeof r.personId === 'string' && typeof r.removedAt === 'number' && !!r.base?.command) : []
    } catch {
      this.list = []
    }
  }

  add(r: LineRecord, at = Date.now()): void {
    this.list = [...this.list.filter((x) => x.id !== r.id), { ...r, paused: undefined, running: undefined, shots: [], removedAt: at }]
    const drop = this.list.slice(0, -MAX_REMOVED)
    this.list = this.list.slice(-MAX_REMOVED)
    for (const d of drop) this.forgotten(d.id)
    this.save()
  }

  get size(): number {
    return this.list.length
  }

  /** Newest first. */
  of(personId: string): RemovedRecord[] {
    return this.list.filter((r) => r.personId === personId).reverse()
  }

  /** Take one out, to put it back in the sidebar. Its screen stays. */
  take(personId: string, id: string): RemovedRecord | undefined {
    const r = this.list.find((x) => x.id === id && x.personId === personId)
    if (!r) return undefined
    this.list = this.list.filter((x) => x !== r)
    this.save()
    return r
  }

  forget(personId: string): void {
    const gone = this.list.filter((r) => r.personId === personId)
    this.list = this.list.filter((r) => r.personId !== personId)
    for (const r of gone) this.forgotten(r.id)
    this.save()
  }

  /** Forget these for good. */
  drop(personId: string, ids: string[]): void {
    const want = new Set(ids)
    const gone = this.list.filter((r) => r.personId === personId && want.has(r.id))
    if (!gone.length) return
    this.list = this.list.filter((r) => !gone.includes(r))
    for (const r of gone) this.forgotten(r.id)
    this.save()
  }

  /** Everyone's. */
  all(): readonly RemovedRecord[] {
    return this.list
  }

  private save(): void {
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list), { mode: 0o600 })
      fs.renameSync(`${this.file}.tmp`, this.file)
    } catch (e) {
      // The next change tries again.
      diag.warn('storage', e, { file: 'removed lines' })
    }
  }
}
