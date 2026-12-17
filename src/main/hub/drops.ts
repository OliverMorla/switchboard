import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DropItem, DropKeyInfo } from '../../shared/protocol'

/**
 * Each person's drops (the Inbox in the app; not the agents' request inbox in inbox.ts): text,
 * links, pictures and files sent from one device (a phone's share sheet, an iPhone Shortcut, the app
 * itself) for another to pick up. Kept on the hub under the data folder (`drops/`), one folder per
 * person: `index.json` and the files, named `<id>-<name>`. Items go after
 * 30 days, and the oldest when there are more than 300 or 10 GB.
 *
 * Drop keys let something that can't sign in (an iPhone Shortcut) add to one person's inbox and do
 * nothing else. Only their SHA-256 is kept; the key itself is shown once.
 */

export const INBOX_DAYS = 30
export const MAX_ITEMS = 300
export const MAX_TEXT = 200_000
export const MAX_FILE = 4 * 1024 ** 3
export const MAX_TOTAL = 10 * 1024 ** 3
const DAY = 86_400_000

const devicePart = (d?: string | null): { device?: string } => (d && /^[A-Za-z0-9-]{8,64}$/.test(d) ? { device: d } : {})
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex')
const okPerson = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id)
const okId = (id: string): boolean => /^[0-9a-f]{12}$/.test(id)

/** A name that's safe as the last part of a path, on Windows too; null when nothing usable is left. */
export function safeName(raw: string | null | undefined): string | null {
  const n = String(raw ?? '')
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-')
    .replace(/^[.\s-]+|[.\s]+$/g, '')
    .slice(0, 120)
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) return null
  return n
}

/** A name for a file that came without one, from its type: `photo-2026-12-17-1830.jpg`. */
export function nameFor(type: string, at = new Date()): string {
  const ext: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/gif': 'gif', 'image/webp': 'webp', 'video/quicktime': 'mov', 'video/mp4': 'mp4', 'application/pdf': 'pdf', 'text/plain': 'txt', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' }
  const base = type.startsWith('image/') ? 'photo' : type.startsWith('video/') ? 'video' : 'file'
  const p = (n: number): string => String(n).padStart(2, '0')
  const when = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}`
  const e = ext[type.split(';')[0]!.trim().toLowerCase()]
  return `${base}-${when}${e ? `.${e}` : ''}`
}

interface Store {
  items: DropItem[]
  keys: (DropKeyInfo & { hash: string })[]
}

export class Drops {
  private cache = new Map<string, Store>()

  constructor(
    private root: string,
    private now: () => number = Date.now
  ) {}

  private dir(personId: string): string {
    if (!okPerson(personId)) throw new Error('Not a profile.')
    return path.join(this.root, personId)
  }

  private load(personId: string): Store {
    const had = this.cache.get(personId)
    if (had) return had
    let s: Store = { items: [], keys: [] }
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dir(personId), 'index.json'), 'utf8')) as Partial<Store>
      s = { items: Array.isArray(raw.items) ? raw.items : [], keys: Array.isArray(raw.keys) ? raw.keys : [] }
    } catch {
      // Nothing yet, or unreadable: start empty.
    }
    this.cache.set(personId, s)
    if (this.prune(personId, s)) this.save(personId)
    return s
  }

  private save(personId: string): void {
    const dir = this.dir(personId)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path.join(dir, `index.json.${process.pid}.tmp`)
    fs.writeFileSync(tmp, JSON.stringify(this.cache.get(personId) ?? { items: [], keys: [] }), { mode: 0o600 })
    fs.renameSync(tmp, path.join(dir, 'index.json'))
  }

  private fileOf(personId: string, it: DropItem): string | undefined {
    return it.kind === 'file' && it.name ? path.join(this.dir(personId), `${it.id}-${it.name}`) : undefined
  }

  private drop(personId: string, it: DropItem): void {
    const f = this.fileOf(personId, it)
    if (f) fs.rmSync(f, { force: true })
  }

  /** Old, missing and too many: away. True when something went. */
  private prune(personId: string, s: Store): boolean {
    const before = s.items.length
    const cutoff = this.now() - INBOX_DAYS * DAY
    const keep: DropItem[] = []
    for (const it of s.items) {
      const f = this.fileOf(personId, it)
      if (it.at < cutoff || (f && !fs.existsSync(f))) this.drop(personId, it)
      else keep.push(it)
    }
    // Newest first; the oldest go past the limits.
    keep.sort((a, b) => b.at - a.at)
    let total = 0
    s.items = keep.filter((it, i) => {
      total += it.size ?? 0
      const fits = i < MAX_ITEMS && total <= MAX_TOTAL
      if (!fits) this.drop(personId, it)
      return fits
    })
    return s.items.length !== before
  }

  list(personId: string): DropItem[] {
    return this.load(personId).items
  }

  addText(personId: string, text: string, from: string, device?: string): DropItem {
    const t = text.replace(/\r\n/g, '\n').trim()
    if (!t) throw new Error('There’s nothing to send.')
    if (t.length > MAX_TEXT) throw new Error('That text is too long: send it as a file.')
    const s = this.load(personId)
    const it: DropItem = { id: crypto.randomBytes(6).toString('hex'), kind: 'text', text: t, from: from.slice(0, 60), ...devicePart(device), at: this.now() }
    s.items.unshift(it)
    this.prune(personId, s)
    this.save(personId)
    return it
  }

  /** Room for a file this big, and where to write it; then `addFile` once it's all there. */
  reserve(personId: string, rawName: string | null, type: string, size: number): { id: string; name: string; dest: string } {
    if (!Number.isFinite(size) || size < 0) throw new Error('The upload didn’t say how big the file is.')
    if (size > MAX_FILE) throw new Error('Files up to 4 GB can be sent.')
    const used = this.load(personId).items.reduce((n, it) => n + (it.size ?? 0), 0)
    if (used + size > MAX_TOTAL + MAX_FILE) throw new Error('The inbox is full: remove a few things first.')
    const name = safeName(rawName) ?? nameFor(type, new Date(this.now()))
    const id = crypto.randomBytes(6).toString('hex')
    const dir = this.dir(personId)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    return { id, name, dest: path.join(dir, `${id}-${name}`) }
  }

  addFile(personId: string, r: { id: string; name: string }, type: string, size: number, from: string, device?: string): DropItem {
    const s = this.load(personId)
    const it: DropItem = { id: r.id, kind: 'file', name: r.name, size, type: type.split(';')[0]!.trim().slice(0, 100) || 'application/octet-stream', from: from.slice(0, 60), ...devicePart(device), at: this.now() }
    s.items.unshift(it)
    this.prune(personId, s)
    this.save(personId)
    return it
  }

  /** The file behind an item, or undefined. */
  path(personId: string, id: string): string | undefined {
    if (!okId(id)) return undefined
    const it = this.load(personId).items.find((x) => x.id === id)
    return it && this.fileOf(personId, it)
  }

  remove(personId: string, ids: string[]): boolean {
    const s = this.load(personId)
    const gone = new Set(ids)
    const before = s.items.length
    s.items = s.items.filter((it) => (gone.has(it.id) ? (this.drop(personId, it), false) : true))
    if (s.items.length === before) return false
    this.save(personId)
    return true
  }

  keys(personId: string): DropKeyInfo[] {
    return this.load(personId).keys.map(({ hash: _h, ...k }) => k)
  }

  /** A new drop key: the key itself is returned this once. */
  createKey(personId: string, label: string): { info: DropKeyInfo; key: string } {
    const s = this.load(personId)
    if (s.keys.length >= 10) throw new Error('Remove an old key first (10 at most).')
    const key = `sbd_${crypto.randomBytes(24).toString('base64url')}`
    const info: DropKeyInfo = { id: crypto.randomBytes(6).toString('hex'), label: label.trim().slice(0, 40) || 'Shortcut', createdAt: this.now() }
    s.keys.push({ ...info, hash: sha(key) })
    this.save(personId)
    return { info, key }
  }

  removeKey(personId: string, id: string): boolean {
    const s = this.load(personId)
    const before = s.keys.length
    s.keys = s.keys.filter((k) => k.id !== id)
    if (s.keys.length === before) return false
    this.save(personId)
    return true
  }

  /** Whose inbox a drop key fills, among `people`; marks it used. */
  keyOwner(key: string, people: string[]): { personId: string; label: string } | undefined {
    if (!/^sbd_[A-Za-z0-9_-]{32}$/.test(key)) return undefined
    const h = Buffer.from(sha(key), 'hex')
    for (const personId of people) {
      if (!okPerson(personId)) continue
      const s = this.load(personId)
      const k = s.keys.find((x) => crypto.timingSafeEqual(Buffer.from(x.hash, 'hex'), h))
      if (k) {
        k.usedAt = this.now()
        this.save(personId)
        return { personId, label: k.label }
      }
    }
    return undefined
  }
}
