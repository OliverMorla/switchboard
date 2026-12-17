import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Files between your own computers' hubs over the tailnet ("Send to <computer>"). The sender
 * checks the file's SHA-256, asks the other hub to start (or pick up) a transfer, and sends it in
 * pieces; after a dropped connection it asks how much arrived and goes on from there. The receiver
 * keeps the partial file for a day, checks the SHA-256 when it's all there, and hands it to the
 * Inbox. Nothing here knows about the hub: tests run where CI does.
 *
 * Who may send is the hub's call (tailnet-id.ts: one of the owner's own devices); this only moves
 * bytes into a folder of its own.
 */

/** Biggest file, the same as the Inbox takes. */
export const XFER_MAX = 4 * 1024 ** 3
/** One request's worth: how much a dropped connection can cost. */
export const XFER_CHUNK = 8 * 1024 ** 2
/** Longest one piece may take (8 MB at about 0.5 Mbit/s) before the connection counts as stalled. */
export const XFER_PIECE_MS = 150_000
/** How long a half-sent file waits to be picked up again. */
export const XFER_KEEP_MS = 24 * 3600_000
/** At most this many half-sent files, and this many bytes of them, at once. */
export const XFER_MAX_OPEN = 8
export const XFER_MAX_OPEN_BYTES = 8 * 1024 ** 3

export interface XferMeta {
  name: string
  size: number
  sha256: string
  type: string
  /** The sending computer's name, for the Inbox ("from laptop"). */
  from: string
  /** Who sent it (their Tailscale account), so one account can't pick up another's transfer. */
  login: string
  at: number
}

const ID = /^[0-9a-f]{24}$/
const SHA = /^[0-9a-f]{64}$/

/** What a transfer start must say; an error message when it doesn't. */
export function checkStart(b: unknown): { name: string; size: number; sha256: string; type: string; from: string } | string {
  const o = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 200) : ''
  const size = typeof o.size === 'number' && Number.isSafeInteger(o.size) ? o.size : -1
  const sha256 = typeof o.sha256 === 'string' ? o.sha256.toLowerCase() : ''
  if (!name) return 'The file has no name.'
  if (size < 0) return 'The file’s size is missing.'
  if (size > XFER_MAX) return 'Files up to 4 GB can be sent.'
  if (!SHA.test(sha256)) return 'The file’s checksum is missing.'
  const type = typeof o.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(o.type) ? o.type : 'application/octet-stream'
  const from = typeof o.from === 'string' && o.from.trim() ? o.from.trim().slice(0, 60) : 'another computer'
  return { name, size, sha256, type, from }
}

/** The same file from the same account resumes the same transfer. */
export const xferId = (m: { name: string; size: number; sha256: string; login: string }): string =>
  crypto.createHash('sha256').update(`${m.login.toLowerCase()}\n${m.name}\n${m.size}\n${m.sha256}`).digest('hex').slice(0, 24)

export async function sha256File(file: string, onBytes?: (n: number) => void, signal?: AbortSignal): Promise<string> {
  const h = crypto.createHash('sha256')
  let n = 0
  for await (const d of fs.createReadStream(file, { highWaterMark: 1024 * 1024 }) as AsyncIterable<Buffer>) {
    if (signal?.aborted) throw new Error('Cancelled.')
    h.update(d)
    n += d.length
    onBytes?.(n)
  }
  return h.digest('hex')
}

export class XferError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly have?: number
  ) {
    super(message)
  }
}

/** The receiving end: half-sent files in a folder of their own, `<id>.part` and `<id>.json`. */
export class XferReceiver {
  private busy = new Set<string>()

  constructor(
    private root: string,
    private now: () => number = Date.now
  ) {}

  private part = (id: string): string => path.join(this.root, `${id}.part`)
  private metaFile = (id: string): string => path.join(this.root, `${id}.json`)

  meta(id: string): XferMeta | undefined {
    if (!ID.test(id)) return undefined
    try {
      return JSON.parse(fs.readFileSync(this.metaFile(id), 'utf8')) as XferMeta
    } catch {
      return undefined
    }
  }

  /** Bytes that have arrived so far. */
  have(id: string): number {
    try {
      return fs.statSync(this.part(id)).size
    } catch {
      return 0
    }
  }

  /** Half-sent files gone stale (a day), or left without their notes, go. */
  sweep(): void {
    let names: string[] = []
    try {
      names = fs.readdirSync(this.root)
    } catch {
      return
    }
    for (const n of names) {
      const id = n.replace(/\.(part|json)$/, '')
      if (!ID.test(id) || this.busy.has(id)) continue
      const m = this.meta(id)
      if (!m || this.now() - m.at > XFER_KEEP_MS) this.drop(id)
    }
  }

  private open(): { id: string; size: number }[] {
    try {
      return fs
        .readdirSync(this.root)
        .filter((n) => n.endsWith('.json'))
        .map((n) => n.slice(0, -5))
        .filter((id) => ID.test(id))
        .map((id) => ({ id, size: this.meta(id)?.size ?? 0 }))
    } catch {
      return []
    }
  }

  /** Start a transfer, or find the one already under way: says how much is there. */
  start(m: Omit<XferMeta, 'at'>): { id: string; have: number } {
    this.sweep()
    const id = xferId(m)
    const had = this.meta(id)
    if (had) return { id, have: this.have(id) }
    const open = this.open()
    if (open.length >= XFER_MAX_OPEN) throw new XferError('Too many files are on their way here already. Try again when they’ve arrived.', 429)
    if (open.reduce((n, o) => n + o.size, 0) + m.size > XFER_MAX_OPEN_BYTES) throw new XferError('Too much is on its way here already. Try again when it has arrived.', 507)
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
    fs.writeFileSync(this.part(id), '', { mode: 0o600 })
    fs.writeFileSync(this.metaFile(id), JSON.stringify({ ...m, at: this.now() }), { mode: 0o600 })
    return { id, have: 0 }
  }

  /**
   * Bytes from `offset` on. The offset must be exactly what has arrived (else 409 with the right
   * one), and it can't run past the size. When the last byte is in, the SHA-256 is checked: `done`
   * is the finished file, which the caller moves away (into the Inbox).
   */
  async append(id: string, offset: number, body: AsyncIterable<Buffer>, login: string): Promise<{ have: number; done?: { file: string; meta: XferMeta } }> {
    const m = this.meta(id)
    if (!m || m.login.toLowerCase() !== login.toLowerCase()) throw new XferError('That transfer isn’t here (it may have expired). Send the file again.', 404)
    if (this.busy.has(id)) throw new XferError('That transfer is already being sent.', 409, this.have(id))
    const have = this.have(id)
    if (!Number.isSafeInteger(offset) || offset !== have) throw new XferError('Out of step.', 409, have)
    this.busy.add(id)
    let got = have
    try {
      const out = fs.createWriteStream(this.part(id), { flags: 'a' })
      const closed = new Promise<void>((resolve, reject) => (out.on('close', resolve), out.on('error', reject)))
      try {
        for await (const d of body) {
          if (got + d.length > m.size) throw new XferError('More arrived than the file’s size.', 400, got)
          got += d.length
          if (!out.write(d)) await new Promise<void>((r) => out.once('drain', r))
        }
      } finally {
        out.end()
        await closed
      }
    } finally {
      this.busy.delete(id)
    }
    const now = this.have(id)
    if (now < m.size) return { have: now }
    const sum = await sha256File(this.part(id))
    if (sum !== m.sha256) {
      this.drop(id)
      throw new XferError('The file arrived damaged (its checksum doesn’t match). Send it again.', 422, 0)
    }
    fs.rmSync(this.metaFile(id), { force: true })
    return { have: now, done: { file: this.part(id), meta: m } }
  }

  drop(id: string): void {
    if (!ID.test(id)) return
    fs.rmSync(this.part(id), { force: true })
    fs.rmSync(this.metaFile(id), { force: true })
  }

  cancel(id: string, login: string): boolean {
    const m = this.meta(id)
    if (!m || m.login.toLowerCase() !== login.toLowerCase() || this.busy.has(id)) return false
    this.drop(id)
    return true
  }
}

export interface PushProgress {
  phase: 'checking' | 'sending' | 'retrying'
  done: number
  total: number
  /** While retrying: why, in plain words. */
  why?: string
}

export interface PushOptions {
  name: string
  type?: string
  from: string
  signal?: AbortSignal
  onProgress?: (p: PushProgress) => void
  /** The SHA-256 when it's already known (a resume). */
  sha256?: string
  chunk?: number
  /** Tries in a row without progress before giving up. */
  tries?: number
  fetch?: typeof fetch
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Cancelled.'))), { once: true })
  })

/**
 * Send `file` to the hub at `base` (its tailnet URL). Resumes from what arrived, retries with
 * back-off while the connection is down, and resolves with the Inbox item's id there.
 */
export async function pushFile(base: string, file: string, o: PushOptions): Promise<{ id: string; sha256: string; inboxId?: string }> {
  const f = o.fetch ?? fetch
  const wait = o.wait ?? sleep
  const chunk = o.chunk ?? XFER_CHUNK
  const tries = o.tries ?? 8
  const size = (await fs.promises.stat(file)).size
  if (size > XFER_MAX) throw new XferError('Files up to 4 GB can be sent.', 413)
  const sha256 = o.sha256 ?? (await sha256File(file, (n) => o.onProgress?.({ phase: 'checking', done: n, total: size }), o.signal))
  const url = (p: string): string => new URL(p, base.endsWith('/') ? base : `${base}/`).toString()
  const asJson = async (r: Response): Promise<Record<string, unknown>> => (await r.json().catch(() => ({}))) as Record<string, unknown>
  /** A stalled connection counts as a dropped one: each call has a time limit. */
  const within = (ms: number): AbortSignal => (o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
  const say = (r: Response, j: Record<string, unknown>): string => (typeof j.error === 'string' ? j.error.slice(0, 300) : `It said no (${r.status}).`)

  let failures = 0
  /** A failed call: back off and try again, or give up after `tries` in a row. */
  const retry = async (why: string, done: number): Promise<void> => {
    if (o.signal?.aborted) throw new Error('Cancelled.')
    if (++failures >= tries) throw new XferError(`${why} Gave up after ${tries} tries; Resume picks up where it stopped.`, 0, done)
    o.onProgress?.({ phase: 'retrying', done, total: size, why })
    await wait(Math.min(30_000, 1000 * 2 ** (failures - 1)), o.signal)
  }

  let id = ''
  let have = 0
  for (;;) {
    try {
      const r = await f(url('xfer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: o.name, size, sha256, type: o.type, from: o.from }),
        redirect: 'error',
        signal: within(20_000)
      })
      const j = await asJson(r)
      if (!r.ok) {
        if (r.status >= 500 && r.status !== 507) {
          await retry(say(r, j), 0)
          continue
        }
        throw new XferError(r.status === 404 ? 'That Switchboard is too old to receive files. Update it first.' : say(r, j), r.status)
      }
      id = String(j.id ?? '')
      have = Number(j.have) || 0
      break
    } catch (e) {
      if (e instanceof XferError || o.signal?.aborted) throw e
      await retry('Couldn’t reach it.', 0)
    }
  }
  failures = 0
  const fd = await fs.promises.open(file, 'r')
  try {
    for (;;) {
      o.onProgress?.({ phase: 'sending', done: have, total: size })
      const n = Math.min(chunk, size - have)
      const buf = Buffer.alloc(n)
      if (n) await fd.read(buf, 0, n, have)
      try {
        const r = await f(url(`xfer/${id}?offset=${have}`), { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: buf, redirect: 'error', signal: within(XFER_PIECE_MS) })
        const j = await asJson(r)
        if (r.ok) {
          have = Number(j.have) || have + n
          failures = 0
          if (j.done) {
            o.onProgress?.({ phase: 'sending', done: size, total: size })
            return { id, sha256, inboxId: typeof j.inboxId === 'string' ? j.inboxId : undefined }
          }
          continue
        }
        // Out of step (another try got there first, or a piece was lost): go on from what's there.
        if (r.status === 409 && typeof j.have === 'number') {
          have = j.have
          await retry('Picking up where it stopped.', have)
          continue
        }
        if (r.status >= 500 && r.status !== 507) {
          await retry(say(r, j), have)
          continue
        }
        throw new XferError(say(r, j), r.status, typeof j.have === 'number' ? j.have : have)
      } catch (e) {
        if (e instanceof XferError || o.signal?.aborted) throw e
        await retry('The connection dropped.', have)
        // Ask how much arrived before sending more.
        try {
          const r = await f(url(`xfer/${id}`), { redirect: 'error', signal: within(20_000) })
          const j = await asJson(r)
          if (r.ok && typeof j.have === 'number') have = j.have
          else if (r.status === 404) throw new XferError('The other computer forgot this transfer. Send the file again.', 404)
        } catch (e2) {
          if (e2 instanceof XferError || o.signal?.aborted) throw e2
        }
      }
    }
  } finally {
    await fd.close()
  }
}
