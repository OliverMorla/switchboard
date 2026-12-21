import fs from 'node:fs'
import path from 'node:path'

/** A request from the `sb` command inside a line. */
export interface InboxRequest {
  session: string
  key: string
  cmd: string
  args: string[]
  /** Base64 file contents (`sb shot file.png`). */
  file?: { name: string; data: string }
}

export type InboxReply = { ok: true; message: string } | { ok: false; message: string }

// An upload of files for a page (switchboard_browser_upload, 30 MB at most) is the biggest request, as base64.
const MAX = 48 * 1024 * 1024
/** Commands sent without waiting for an answer. */
const NO_REPLY = new Set(['usage'])
const NAME_RE = /^[a-z0-9]{1,40}-[a-z0-9]{4,40}\.json$/i
/** After an answered request, the folder is looked at every BRISK_EVERY ms for this long. */
export const BRISK_MS = 8000
const BRISK_EVERY = 40

export function parseRequest(text: string): InboxRequest | null {
  try {
    const r = JSON.parse(text)
    if (typeof r?.session !== 'string' || typeof r.key !== 'string' || typeof r.cmd !== 'string') return null
    const args = Array.isArray(r.args) ? r.args.filter((a: unknown) => typeof a === 'string').slice(0, 20) : []
    const file = r.file && typeof r.file.name === 'string' && typeof r.file.data === 'string' ? { name: r.file.name, data: r.file.data } : undefined
    return { session: r.session, key: r.key, cmd: r.cmd, args, file }
  } catch {
    return null
  }
}

/**
 * Agents talk to the hub by dropping JSON files in a folder: it works the same from
 * Windows, WSL and macOS, needs no open port, and each file proves itself with its line's key.
 */
export class Inbox {
  private timer?: NodeJS.Timeout
  private watcher?: fs.FSWatcher
  private busy = new Set<string>()
  /** Handled but still on disk: something (antivirus, a backup) held the file when it was to go. */
  private stuck = new Set<string>()
  private brisk?: NodeJS.Timeout
  private briskUntil = 0

  constructor(
    readonly dir: string,
    private handle: (r: InboxRequest) => Promise<InboxReply>
  ) {}

  start(): void {
    fs.mkdirSync(this.dir, { recursive: true })
    // Leftovers from before a restart can't be answered any more.
    for (const n of this.names()) fs.rmSync(path.join(this.dir, n), { force: true })
    try {
      this.watcher = fs.watch(this.dir, () => this.sweep())
    } catch {
      /* polling below still works */
    }
    // Writes from WSL don't always raise a change event on the Windows side.
    this.timer = setInterval(() => this.sweep(), 600)
  }

  stop(): void {
    clearInterval(this.timer)
    clearInterval(this.brisk)
    this.brisk = undefined
    this.watcher?.close()
  }

  private names(): string[] {
    try {
      return fs.readdirSync(this.dir).filter((n) => NAME_RE.test(n) && !n.endsWith('.reply.json'))
    } catch {
      return []
    }
  }

  private sweep(): void {
    const names = this.names()
    for (const n of this.stuck) if (!names.includes(n) || this.drop(path.join(this.dir, n))) this.stuck.delete(n)
    for (const n of names) {
      if (this.busy.has(n) || this.stuck.has(n)) continue
      this.busy.add(n)
      void this.take(n)
        .catch(() => {
          /* the reply couldn't be written: `sb` says nobody answered */
        })
        .finally(() => this.busy.delete(n))
    }
  }

  /**
   * Agents ask in bursts (an app driven step by step, a line waiting on another), and a request
   * written from WSL raises no change event on Windows: until then it waited for the 600 ms sweep.
   * So for a few seconds after each answered request, look every 40 ms.
   */
  private quicken(): void {
    this.briskUntil = Date.now() + BRISK_MS
    if (this.brisk) return
    this.brisk = setInterval(() => {
      if (Date.now() <= this.briskUntil) return this.sweep()
      clearInterval(this.brisk)
      this.brisk = undefined
    }, BRISK_EVERY)
  }

  /** Remove a request. False when the file is held; it must never be run twice for that. */
  private drop(file: string): boolean {
    try {
      fs.rmSync(file, { force: true })
      return true
    } catch {
      return false
    }
  }

  private async take(name: string): Promise<void> {
    const file = path.join(this.dir, name)
    let reply: InboxReply
    let quiet = false
    try {
      const st = fs.statSync(file)
      if (st.size > MAX) throw new Error('That request is too large.')
      const req = parseRequest(fs.readFileSync(file, 'utf8'))
      // Reports nobody waits for (the status line's usage): handled, never answered.
      quiet = !!req && NO_REPLY.has(req.cmd)
      if (!this.drop(file)) this.stuck.add(name)
      if (!quiet) this.quicken()
      reply = req ? await this.handle(req) : { ok: false, message: "Switchboard couldn't read that request." }
    } catch (err) {
      if (!this.drop(file)) this.stuck.add(name)
      reply = { ok: false, message: (err as Error).message }
    }
    if (quiet) return
    const out = file.replace(/\.json$/, '.reply.json')
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(reply))
    fs.renameSync(`${out}.tmp`, out)
    // Nobody picked it up within a minute: clean up.
    setTimeout(() => this.drop(out), 60_000).unref()
  }
}
