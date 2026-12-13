import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Files between the remote-screen viewer and the computer it's watching: files sent from the
 * viewer land in Downloads\Switchboard; files copied in Explorer are offered back as short-lived links.
 */

/** Biggest file a viewer may send. */
export const MAX_UPLOAD = 4 * 1024 ** 3
/** Biggest file that can go with a message from the chat view. */
export const MAX_ATTACHMENT = 100 * 1024 ** 2
/** How long a copied file stays downloadable. */
export const CLIP_TTL_MS = 10 * 60_000

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** A name that is safe to create on Windows, macOS and Linux, or null when nothing usable is left. */
export function cleanFileName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  // Only the last path part, without control characters or the ones Windows forbids.
  let n = raw.split(/[\\/]/).pop() ?? ''
  n = n.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '')
  if (!n) return null
  if (RESERVED.test(n)) n = `_${n}`
  if (n.length > 180) {
    const ext = path.extname(n).slice(0, 20)
    n = n.slice(0, 180 - ext.length) + ext
  }
  return n
}

/** `report.pdf`, or `report (2).pdf` when that's taken, and so on. */
export async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let i = 1; i < 1000; i++) {
    const p = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`)
    if (!(await fs.promises.stat(p).catch(() => null))) return p
  }
  return path.join(dir, `${stem} (${crypto.randomBytes(3).toString('hex')})${ext}`)
}

export interface ClipEntry {
  path: string
  name: string
  size: number
  until: number
}

/** Files copied on the computer, by an unguessable id, each for a few minutes. */
export class ClipFiles {
  private items = new Map<string, ClipEntry>()

  /** Offers these paths (regular files only, up to 20); returns them with their download ids. */
  offer(paths: string[], now = Date.now()): (ClipEntry & { id: string })[] {
    this.prune(now)
    const out: (ClipEntry & { id: string })[] = []
    for (const p of paths.slice(0, 20)) {
      if (typeof p !== 'string' || !path.isAbsolute(p)) continue
      const st = fs.statSync(p, { throwIfNoEntry: false })
      if (!st?.isFile()) continue
      const id = crypto.randomBytes(8).toString('hex')
      const e = { path: p, name: path.basename(p), size: st.size, until: now + CLIP_TTL_MS }
      this.items.set(id, e)
      out.push({ ...e, id })
    }
    return out
  }

  get(id: string, now = Date.now()): ClipEntry | undefined {
    const e = this.items.get(id)
    if (e && e.until < now) this.items.delete(id)
    return e && e.until >= now ? e : undefined
  }

  clear(): void {
    this.items.clear()
  }

  private prune(now: number): void {
    for (const [id, e] of this.items) if (e.until < now) this.items.delete(id)
  }
}
