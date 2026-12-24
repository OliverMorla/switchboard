import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SendJob } from '../../shared/protocol'
import { pushFile, type PushOptions } from './xfer'

/**
 * Files on their way to your other devices, as a short list the app shows with progress, Cancel,
 * Resume and Dismiss. A copy made for sending (an upload from the app or `sb`) lives in a folder of
 * its own and goes when the job is done or dismissed, or after a day. Inbox items are sent from
 * where they are. No hub in here: tests run where CI does.
 */

export interface SendTarget {
  /** The device's name in Machines. */
  name: string
  via: 'switchboard' | 'taildrop'
  /** Its Switchboard's tailnet URL (`switchboard`), or its tailnet address (`taildrop`). */
  address: string
}

interface Job extends SendJob {
  file: string
  /** A copy made for sending, removed with the job. */
  staged?: string
  target: SendTarget
  sha256?: string
  ac?: AbortController
  /** Where it landed in the other Switchboard's Inbox, once sent there. */
  inboxId?: string
}

/** How a job ended, for whoever waits on it (a line opened on that computer with the files). */
export interface SendOutcome {
  state: 'sent' | 'failed' | 'cancelled' | 'gone'
  to?: string
  via?: SendTarget['via']
  inboxId?: string
  error?: string
}

export interface SendsDeps {
  /** This computer's name, for the other Inbox ("from desktop"). */
  from: () => string
  push?: typeof pushFile
  taildrop: (files: string[], target: string, o: { signal?: AbortSignal; onPercent?: (p: number) => void }) => Promise<{ ok: boolean; error?: string }>
  changed: (jobs: SendJob[]) => void
  now?: () => number
  /** Extra options for the push (tests: no waiting). */
  pushOptions?: Partial<PushOptions>
}

const KEEP = 30
const STAGE_DAYS = 1

export class Sends {
  private jobs: Job[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private now: () => number
  private waiters = new Map<string, ((o: SendOutcome) => void)[]>()

  constructor(
    private stageRoot: string,
    private d: SendsDeps
  ) {
    this.now = d.now ?? Date.now
  }

  list(): SendJob[] {
    return this.jobs.map(({ file: _f, staged: _s, target: _t, sha256: _h, ac: _a, inboxId: _i, ...j }) => j)
  }

  /** A folder for one upload's copy: `<root>/<id>/<name>` keeps the file's own name for Taildrop. */
  stagePath(name: string): { id: string; file: string } {
    const id = crypto.randomBytes(6).toString('hex')
    const dir = path.join(this.stageRoot, id)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    return { id, file: path.join(dir, name) }
  }

  /** Copies left by a crash, a day old: away. */
  sweep(): void {
    let names: string[] = []
    try {
      names = fs.readdirSync(this.stageRoot)
    } catch {
      return
    }
    const live = new Set(this.jobs.map((j) => j.staged && path.basename(path.dirname(j.staged))))
    for (const n of names) {
      if (live.has(n)) continue
      const p = path.join(this.stageRoot, n)
      try {
        if (this.now() - fs.statSync(p).mtimeMs > STAGE_DAYS * 86_400_000) fs.rmSync(p, { recursive: true, force: true })
      } catch {
        /* gone already */
      }
    }
  }

  start(o: { file: string; name: string; size: number; target: SendTarget; staged?: boolean; by?: string; id?: string }): SendJob {
    const job: Job = {
      id: o.id ?? crypto.randomBytes(6).toString('hex'),
      to: o.target.name,
      via: o.target.via,
      name: o.name,
      size: o.size,
      done: 0,
      state: o.target.via === 'switchboard' ? 'checking' : 'sending',
      at: this.now(),
      ...(o.by ? { by: o.by } : {}),
      file: o.file,
      target: o.target,
      ...(o.staged ? { staged: o.file } : {})
    }
    this.jobs.unshift(job)
    // The oldest finished ones go first.
    while (this.jobs.length > KEEP) {
      const old = [...this.jobs].reverse().find((j) => !j.ac)
      if (!old) break
      this.dismiss(old.id)
    }
    this.run(job)
    this.emit(true)
    return this.list().find((j) => j.id === job.id)!
  }

  private run(job: Job): void {
    const ac = new AbortController()
    job.ac = ac
    job.error = undefined
    job.why = undefined
    const finish = (state: SendJob['state'], error?: string): void => {
      if (job.ac !== ac) return
      job.ac = undefined
      job.state = state
      if (error) job.error = error
      job.why = undefined
      if (state === 'sent') {
        job.done = job.size
        this.unstage(job)
      }
      this.emit(true)
      this.settle(job)
    }
    if (job.target.via === 'taildrop') {
      job.state = 'sending'
      void this.d.taildrop([job.file], job.target.address, { signal: ac.signal, onPercent: (p) => ((job.done = Math.round((job.size * p) / 100)), this.emit()) }).then(
        (r) => finish(r.ok ? 'sent' : ac.signal.aborted ? 'cancelled' : 'failed', r.ok || ac.signal.aborted ? undefined : r.error),
        (e) => finish('failed', (e as Error).message)
      )
      return
    }
    const push = this.d.push ?? pushFile
    void push(job.target.address, job.file, {
      ...this.d.pushOptions,
      name: job.name,
      from: this.d.from(),
      sha256: job.sha256,
      signal: ac.signal,
      onProgress: (p) => {
        if (job.ac !== ac) return
        job.state = p.phase
        job.done = p.done
        job.why = p.why
        this.emit()
      }
    }).then(
      (r) => {
        job.sha256 = r.sha256
        job.inboxId = r.inboxId
        finish('sent')
      },
      (e) => finish(ac.signal.aborted ? 'cancelled' : 'failed', ac.signal.aborted ? undefined : (e as Error).message)
    )
  }

  /**
   * How the job ended (sent, failed or cancelled), once it has; at once when it already has. A
   * failed job is final here even though Resume could pick it up: the waiter decides what to do.
   */
  outcome(id: string, ms: number): Promise<SendOutcome> {
    const j = this.jobs.find((x) => x.id === id)
    if (!j) return Promise.resolve({ state: 'gone', error: 'That send isn’t in the list anymore.' })
    if (!j.ac) return Promise.resolve(outcomeOf(j))
    return new Promise((resolve) => {
      const done = (o: SendOutcome): void => (clearTimeout(t), resolve(o))
      const t = setTimeout(() => {
        this.waiters.set(id, (this.waiters.get(id) ?? []).filter((w) => w !== done))
        resolve({ state: 'failed', to: j.to, via: j.via, error: `Still sending ${j.name} after ${Math.round(ms / 1000)} s.` })
      }, ms)
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), done])
    })
  }

  private settle(j: Job): void {
    const list = this.waiters.get(j.id)
    if (!list) return
    this.waiters.delete(j.id)
    for (const w of list) w(outcomeOf(j))
  }

  cancel(id: string): boolean {
    const j = this.jobs.find((x) => x.id === id)
    if (!j?.ac) return false
    j.ac.abort()
    return true
  }

  /** Try again: a Switchboard picks up where it stopped; Taildrop starts over (or resumes by itself). */
  resume(id: string): boolean {
    const j = this.jobs.find((x) => x.id === id)
    if (!j || j.ac || (j.state !== 'failed' && j.state !== 'cancelled')) return false
    if (!fs.existsSync(j.file)) {
      j.error = 'The file isn’t there anymore.'
      this.emit(true)
      return false
    }
    j.state = j.via === 'switchboard' ? 'checking' : 'sending'
    this.run(j)
    this.emit(true)
    return true
  }

  dismiss(id: string): boolean {
    const i = this.jobs.findIndex((x) => x.id === id)
    if (i < 0) return false
    const [j] = this.jobs.splice(i, 1)
    j!.ac?.abort()
    const waiting = this.waiters.get(id)
    this.waiters.delete(id)
    for (const w of waiting ?? []) w({ state: 'gone', to: j!.to, error: 'The send was dismissed.' })
    this.unstage(j!)
    this.emit(true)
    return true
  }

  private unstage(j: Job): void {
    if (j.staged) fs.rmSync(path.dirname(j.staged), { recursive: true, force: true })
    j.staged = undefined
  }

  /** Progress goes out four times a second at most; a change of state at once. */
  private emit(now = false): void {
    if (now) {
      clearTimeout(this.timer)
      this.timer = undefined
      return this.d.changed(this.list())
    }
    this.timer ??= setTimeout(() => ((this.timer = undefined), this.d.changed(this.list())), 250)
  }
}

function outcomeOf(j: Job): SendOutcome {
  const state = j.state === 'sent' || j.state === 'cancelled' ? j.state : 'failed'
  return { state, to: j.to, via: j.via, ...(j.inboxId ? { inboxId: j.inboxId } : {}), ...(state === 'failed' ? { error: j.error ?? 'It didn’t arrive.' } : {}) }
}
