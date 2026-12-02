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

const MAX = 16 * 1024 * 1024
/** Commands sent without waiting for an answer. */
const NO_REPLY = new Set(['usage'])
const NAME_RE = /^[a-z0-9]{1,40}-[a-z0-9]{4,40}\.json$/i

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
    for (const n of this.names()) {
      if (this.busy.has(n)) continue
      this.busy.add(n)
      void this.take(n).finally(() => this.busy.delete(n))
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
      if (quiet) fs.rmSync(file, { force: true })
      reply = req ? await this.handle(req) : { ok: false, message: "Switchboard couldn't read that request." }
    } catch (err) {
      reply = { ok: false, message: (err as Error).message }
    }
    if (quiet) return
    fs.rmSync(file, { force: true })
    const out = file.replace(/\.json$/, '.reply.json')
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(reply))
    fs.renameSync(`${out}.tmp`, out)
    // Nobody picked it up within a minute: clean up.
    setTimeout(() => fs.rmSync(out, { force: true }), 60_000).unref()
  }
}
