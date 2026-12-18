import fs from 'node:fs'
import path from 'node:path'
import type { HistoryHit, HistoryPage } from '../../shared/protocol'

export interface HistoryMeta {
  sessionId: string
  personId: string
  title: string
  name: string
  kind: string
  project?: string
  createdAt: number
  updatedAt: number
}

const MAX_FILE = 8 * 1024 * 1024
const MAX_PERSON = 400 * 1024 * 1024
const ID_RE = /^[a-z0-9-]{1,40}$/i

/** Search terms: words, or "quoted phrases". */
export function terms(q: string): string[] {
  return [...q.toLowerCase().matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] ?? m[2])!).filter(Boolean).slice(0, 8)
}

/** Every term must appear in the line; returns the ranges to highlight, or null. */
export function matchLine(line: string, ts: string[]): [number, number][] | null {
  if (!ts.length) return null
  const low = line.toLowerCase()
  const marks: [number, number][] = []
  for (const t of ts) {
    let i = low.indexOf(t)
    if (i < 0) return null
    while (i >= 0 && marks.length < 20) {
      marks.push([i, i + t.length])
      i = low.indexOf(t, i + t.length)
    }
  }
  return marks.sort((a, b) => a[0] - b[0])
}

/** Trim a long line to a window around its first match, shifting the marks to fit. */
export function snippet(text: string, marks: [number, number][], width = 160): { text: string; marks: [number, number][] } {
  const t = text.replace(/\s+$/, '')
  if (t.length <= width) return { text: t, marks }
  const first = marks[0]?.[0] ?? 0
  const start = Math.max(0, Math.min(first - 40, t.length - width))
  const pre = start > 0 ? '…' : ''
  const cut = t.slice(start, start + width)
  const shift = start - pre.length
  return {
    text: pre + cut + (start + width < t.length ? '…' : ''),
    marks: marks.map(([a, b]) => [a - shift, b - shift] as [number, number]).filter(([a, b]) => a >= pre.length && b <= pre.length + cut.length)
  }
}

/** Keep the newest half of a log, from a whole line on: what a line did last is what people look for. */
function halve(file: string): void {
  const buf = fs.readFileSync(file)
  const at = buf.indexOf(10, buf.length >> 1)
  fs.writeFileSync(`${file}.tmp`, at < 0 ? Buffer.alloc(0) : buf.subarray(at + 1), { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
}

export class History {
  constructor(
    private root: string,
    private maxFile = MAX_FILE
  ) {}

  private dir(personId: string): string {
    if (!ID_RE.test(personId)) throw new Error('Bad profile id.')
    return path.join(this.root, personId)
  }

  private files(personId: string, sessionId: string): { log: string; meta: string } {
    if (!ID_RE.test(sessionId)) throw new Error('Bad line id.')
    const d = this.dir(personId)
    return { log: path.join(d, `${sessionId}.log`), meta: path.join(d, `${sessionId}.json`) }
  }

  /** Lines already stored for a line (to continue numbering after a restart). */
  count(personId: string, sessionId: string): number {
    try {
      const buf = fs.readFileSync(this.files(personId, sessionId).log)
      let n = 0
      for (const b of buf) if (b === 10) n++
      return n
    } catch {
      return 0
    }
  }

  append(meta: HistoryMeta, lines: string[]): void {
    if (!lines.length) return
    const f = this.files(meta.personId, meta.sessionId)
    fs.mkdirSync(path.dirname(f.log), { recursive: true })
    let size = 0
    try {
      size = fs.statSync(f.log).size
    } catch {
      /* new */
    }
    if (size >= this.maxFile) halve(f.log)
    fs.appendFileSync(f.log, lines.map((l) => l.replace(/[\r\n]+/g, ' ')).join('\n') + '\n')
    this.writeMeta(meta)
  }

  writeMeta(meta: HistoryMeta): void {
    const f = this.files(meta.personId, meta.sessionId)
    fs.mkdirSync(path.dirname(f.meta), { recursive: true })
    fs.writeFileSync(f.meta, JSON.stringify(meta))
  }

  private metas(personId: string): HistoryMeta[] {
    let names: string[] = []
    try {
      names = fs.readdirSync(this.dir(personId)).filter((n) => n.endsWith('.json'))
    } catch {
      return []
    }
    const out: HistoryMeta[] = []
    for (const n of names) {
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(this.dir(personId), n), 'utf8')))
      } catch {
        /* skip a damaged entry */
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Newest lines first, newest matches within a line first. */
  search(personIds: string[], q: string, limit = 80): { hits: HistoryHit[]; more: boolean } {
    const ts = terms(q)
    const hits: HistoryHit[] = []
    if (!ts.length) return { hits, more: false }
    const metas = personIds.flatMap((p) => this.metas(p)).sort((a, b) => b.updatedAt - a.updatedAt)
    for (const m of metas) {
      let text: string
      try {
        text = fs.readFileSync(this.files(m.personId, m.sessionId).log, 'utf8')
      } catch {
        continue
      }
      const lines = text.split('\n')
      for (let i = lines.length - 1; i >= 0; i--) {
        const marks = matchLine(lines[i]!, ts)
        if (!marks) continue
        if (hits.length >= limit) return { hits, more: true }
        const s = snippet(lines[i]!, marks)
        hits.push({ sessionId: m.sessionId, personId: m.personId, title: m.title, name: m.name, kind: m.kind, project: m.project, at: m.updatedAt, line: i, ...s })
      }
    }
    return { hits, more: false }
  }

  /** A window of a line's history around `line`. `live` adds what's on its screen right now. */
  read(personIds: string[], sessionId: string, line: number, span = 40, live?: { personId: string; title: string; lines: string[] }): HistoryPage | null {
    const page = (title: string, lines: string[]): HistoryPage => {
      const from = Math.max(0, Math.min(line - span, lines.length - span * 2))
      return { sessionId, title, from, lines: lines.slice(from, from + span * 2), total: lines.length }
    }
    for (const p of personIds) {
      let stored: string[] = []
      let title = live?.personId === p ? live.title : ''
      try {
        const f = this.files(p, sessionId)
        title = (JSON.parse(fs.readFileSync(f.meta, 'utf8')) as HistoryMeta).title
        stored = fs.readFileSync(f.log, 'utf8').split('\n')
        if (stored.at(-1) === '') stored.pop()
      } catch {
        if (live?.personId !== p) continue
      }
      return page(title, live?.personId === p ? [...stored, ...live.lines] : stored)
    }
    return null
  }

  /** Matches in lines that are on screen but not stored yet, numbered after the stored ones. */
  searchLive(q: string, live: { meta: Omit<HistoryMeta, 'updatedAt'>; lines: string[] }[]): HistoryHit[] {
    const ts = terms(q)
    const hits: HistoryHit[] = []
    if (!ts.length) return hits
    for (const { meta, lines } of live) {
      const base = this.count(meta.personId, meta.sessionId)
      for (let i = lines.length - 1; i >= 0; i--) {
        const marks = matchLine(lines[i]!, ts)
        if (!marks) continue
        const s = snippet(lines[i]!, marks)
        hits.push({ sessionId: meta.sessionId, personId: meta.personId, title: meta.title, name: meta.name, kind: meta.kind, project: meta.project, at: Date.now(), line: base + i, ...s })
      }
    }
    return hits
  }

  /** Keep each person's history under the cap, dropping the oldest lines' logs first. */
  prune(personId: string, max = MAX_PERSON): void {
    let total = 0
    for (const m of this.metas(personId)) {
      const f = this.files(personId, m.sessionId)
      let size = 0
      try {
        size = fs.statSync(f.log).size
      } catch {
        continue
      }
      total += size
      if (total > max) {
        fs.rmSync(f.log, { force: true })
        fs.rmSync(f.meta, { force: true })
      }
    }
  }

  /** Everything one line printed. */
  removeLine(personId: string, sessionId: string): void {
    const f = this.files(personId, sessionId)
    for (const x of [f.log, f.meta, `${f.log}.tmp`]) fs.rmSync(x, { force: true })
  }

  removePerson(personId: string): void {
    fs.rmSync(this.dir(personId), { recursive: true, force: true })
  }
}
