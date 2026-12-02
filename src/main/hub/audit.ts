import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ActivityEntry } from '../../shared/protocol'

/** A stored audit record: an activity entry, whose it is, and its place in the hash chain. */
export interface AuditRecord extends ActivityEntry {
  /** Profile the entry belongs to; `system` for hub-wide events. */
  person: string
  prev: string
  hash: string
}

const MAX = 16 * 1024 * 1024
const GENESIS = '0'.repeat(64)

export const hashOf = (r: Omit<AuditRecord, 'hash'>): string => crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex')

/** Check a run of records: each must hash correctly and point at the one before. Returns the first bad index, or -1. */
export function verifyChain(records: AuditRecord[], prev = records[0]?.prev ?? GENESIS): number {
  for (let i = 0; i < records.length; i++) {
    const { hash, ...rest } = records[i]!
    if (rest.prev !== prev || hashOf(rest) !== hash) return i
    prev = hash
  }
  return -1
}

/**
 * Append-only audit log (JSON lines). Every record carries the hash of the one before,
 * so editing or deleting an earlier line breaks the chain from that point on.
 */
export class AuditLog {
  private last = GENESIS
  private recent: AuditRecord[] = []

  constructor(private file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const lines = this.readTail(file, 600)
    this.recent = lines
    this.last = lines.at(-1)?.hash ?? this.readTail(`${file}.1`, 1).at(-1)?.hash ?? GENESIS
  }

  private readTail(file: string, n: number): AuditRecord[] {
    try {
      const text = fs.readFileSync(file, 'utf8')
      const out: AuditRecord[] = []
      for (const l of text.split('\n').slice(-n - 1)) {
        try {
          if (l) out.push(JSON.parse(l))
        } catch {
          /* a torn last line after a crash */
        }
      }
      return out
    } catch {
      return []
    }
  }

  add(person: string, e: ActivityEntry): AuditRecord {
    const base = { ...e, person, prev: this.last }
    const r: AuditRecord = { ...base, hash: hashOf(base) }
    try {
      if (fs.existsSync(this.file) && fs.statSync(this.file).size > MAX) fs.renameSync(this.file, `${this.file}.1`)
      fs.appendFileSync(this.file, JSON.stringify(r) + '\n')
    } catch {
      /* the audit log must never take the hub down */
    }
    this.last = r.hash
    this.recent.push(r)
    if (this.recent.length > 800) this.recent.splice(0, 200)
    return r
  }

  /** Newest first, only what these profiles may see. */
  list(people: string[], limit = 200): ActivityEntry[] {
    const out: ActivityEntry[] = []
    for (let i = this.recent.length - 1; i >= 0 && out.length < limit; i--) {
      const { person, prev: _p, hash: _h, ...e } = this.recent[i]!
      if (people.includes(person)) out.push(e)
    }
    return out
  }

  /** Whole-file check: -1 when intact. */
  verify(): number {
    return verifyChain(this.readTail(this.file, Number.MAX_SAFE_INTEGER))
  }
}
