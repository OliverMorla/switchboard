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
  /** The other lines it's about: who sent a message, say. */
  with?: string[]
  /** Random, and gone once the entry is redacted: its hash can't be used to guess what it said. */
  salt?: string
  /** Its text was taken out. It keeps the hash it had, so the chain still runs through it. */
  redacted?: true
  /** The hashes of the entries this one says were redacted. */
  redacts?: string[]
}

const MAX = 16 * 1024 * 1024
const GENESIS = '0'.repeat(64)
const REDACTED = 'Redacted: what this was about was deleted'
const isBlank = (r: AuditRecord): boolean => r.kind === 'redacted' && r.text === REDACTED && Object.keys(r).every((k) => ['at', 'kind', 'text', 'person', 'redacted', 'prev', 'hash'].includes(k))

export const hashOf = (r: Omit<AuditRecord, 'hash'>): string => crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex')

/**
 * Check a run of records: each must hash correctly and point at the one before. Returns the first bad
 * index, or -1. A redacted one can't be hashed again, so a later entry has to name it.
 */
export function verifyChain(records: AuditRecord[], prev = records[0]?.prev ?? GENESIS): number {
  const named = new Map<string, number>()
  records.forEach((r, i) => r.redacts?.forEach((h) => named.set(h, i)))
  for (let i = 0; i < records.length; i++) {
    const { hash, ...rest } = records[i]!
    if (rest.prev !== prev || (rest.redacted ? !isBlank(records[i]!) || !((named.get(hash) ?? -1) > i) : hashOf(rest) !== hash)) return i
    prev = hash
  }
  return -1
}

/**
 * Append-only audit log (JSON lines). Every record carries the hash of the one before,
 * so editing or deleting an earlier line breaks the chain from that point on. The one change made to
 * earlier lines is `redact`, which says so in the log itself.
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

  add(person: string, e: ActivityEntry & Pick<AuditRecord, 'with' | 'redacts'>): AuditRecord {
    const base = { ...e, person, salt: crypto.randomBytes(16).toString('hex'), prev: this.last }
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

  /**
   * Take the text out of a person's entries, in the older file too. They stay in place, marked as
   * redacted, and one new entry names them. `pick` gets every entry of theirs first, then chooses.
   * Returns how many; throws when a file couldn't be rewritten.
   */
  redact(person: string, pick: (all: AuditRecord[]) => (r: AuditRecord) => boolean): number {
    const files = [`${this.file}.1`, this.file].filter((f) => fs.existsSync(f)).map((f) => ({ f, lines: fs.readFileSync(f, 'utf8').split('\n').map((raw) => ({ raw, r: parse(raw) })) }))
    const mine = (r: AuditRecord | null): r is AuditRecord => !!r && r.person === person && !r.redacted && !r.redacts
    const wanted = pick(files.flatMap((x) => x.lines.map((l) => l.r).filter(mine)))
    const gone = new Map<string, AuditRecord>()
    try {
      for (const { f, lines } of files) {
        const here = new Map<string, AuditRecord>()
        const out = lines.map(({ raw, r }) => {
          if (!mine(r) || !wanted(r)) return raw
          const blank: AuditRecord = { at: r.at, kind: 'redacted', text: REDACTED, person, redacted: true, prev: r.prev, hash: r.hash }
          here.set(r.hash, blank)
          return JSON.stringify(blank)
        })
        if (!here.size) continue
        fs.writeFileSync(`${f}.tmp`, out.join('\n'), { mode: fs.statSync(f).mode })
        fs.renameSync(`${f}.tmp`, f)
        for (const [h, b] of here) gone.set(h, b)
      }
    } finally {
      for (const { f } of files) fs.rmSync(`${f}.tmp`, { force: true })
      this.recent = this.recent.map((r) => gone.get(r.hash) ?? r)
      if (gone.size) this.add(person, { at: Date.now(), kind: 'redact', text: `Redacted ${gone.size} ${gone.size === 1 ? 'entry' : 'entries'} about what was deleted`, redacts: [...gone.keys()] })
    }
    return gone.size
  }

  /** Newest first, only what these profiles may see. */
  list(people: string[], limit = 200): ActivityEntry[] {
    const out: ActivityEntry[] = []
    for (let i = this.recent.length - 1; i >= 0 && out.length < limit; i--) {
      const { person, at, kind, text, sessionId, by } = this.recent[i]!
      if (people.includes(person)) out.push({ at, kind, text, ...(sessionId && { sessionId }), ...(by && { by }) })
    }
    return out
  }

  /** Check everything kept, the older file first: -1 when intact. */
  verify(): number {
    return verifyChain([`${this.file}.1`, this.file].flatMap((f) => this.readTail(f, Number.MAX_SAFE_INTEGER)))
  }
}

function parse(raw: string): AuditRecord | null {
  try {
    return raw ? (JSON.parse(raw) as AuditRecord) : null
  } catch {
    return null
  }
}
