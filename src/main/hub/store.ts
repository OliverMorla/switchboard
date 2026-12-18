import fs from 'node:fs'
import path from 'node:path'
import { readSafe, writeSafe } from './safefile'
import type { LineRecord } from './session'

const ID_RE = /^[a-z0-9]{4,40}$/i

/** Lines and their last screens, kept so they survive the hub restarting. */
export class LineStore {
  private file: string
  private screens: string

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'lines.json')
    this.screens = path.join(dataDir, 'screens')
  }

  load(): LineRecord[] {
    const v = readSafe<LineRecord[]>(this.file, Array.isArray) ?? []
    return v.filter((r) => r && typeof r.id === 'string' && ID_RE.test(r.id) && r.base?.command)
  }

  save(records: LineRecord[]): void {
    // Saved often while agents work: the copy beside it is renewed every few minutes.
    writeSafe(this.file, JSON.stringify(records), 5 * 60_000)
  }

  /** Saved twice, so the copy beside it doesn't keep a line that was just deleted. */
  saveClean(records: LineRecord[]): void {
    const text = JSON.stringify(records)
    writeSafe(this.file, text)
    writeSafe(this.file, text)
  }

  saveScreen(id: string, data: string): void {
    if (!ID_RE.test(id)) return
    fs.mkdirSync(this.screens, { recursive: true })
    fs.writeFileSync(path.join(this.screens, `${id}.ans`), data, { mode: 0o600 })
  }

  loadScreen(id: string): string | null {
    if (!ID_RE.test(id)) return null
    try {
      return fs.readFileSync(path.join(this.screens, `${id}.ans`), 'utf8')
    } catch {
      return null
    }
  }

  drop(id: string): void {
    if (ID_RE.test(id)) fs.rmSync(path.join(this.screens, `${id}.ans`), { force: true })
  }
}

/** Image types an agent may attach, by their first bytes. */
export function imageType(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length < 12) return null
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return { ext: 'png', mime: 'image/png' }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' }
  if (buf.toString('ascii', 0, 4) === 'GIF8') return { ext: 'gif', mime: 'image/gif' }
  return null
}
