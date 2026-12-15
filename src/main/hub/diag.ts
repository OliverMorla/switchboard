import fs from 'node:fs'
import path from 'node:path'

/**
 * The log for finding bugs: what Switchboard did, what failed and how it was doing at the time. One
 * line per event: "time LEVEL area message {details}". (The activity log, audit.ts, is for people:
 * who did what.)
 *
 * It stays on this computer. What you and your agents write never goes in: callers pass kinds, ids,
 * sizes and error texts, and anything that looks like a key is blanked on the way.
 */
export type Level = 'ERROR' | 'WARN' | 'INFO'

const MAX = 2 * 1024 * 1024
/** Older files kept beside the current one: .1 is the newest. */
const KEEP = 4
/** The same line again within this time is counted, not written. */
const REPEAT_MS = 30_000
const RING = 400

const SECRETS: [RegExp, string][] = [
  [/([?&](?:t|k|token|ticket|key)=|\b(?:pair|invite)=)[^&\s"']+/gi, '$1…'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 …'],
  [/("?(?:token|ticket|api_?key|key|secret|password|pin|authorization)"?\s*[:=]\s*"?)(?!…)[^"\s,}]{4,}/gi, '$1…'],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abps]|AIza|tskey)[-_][\w-]{8,}/g, '…'],
  [/\b\d{8,10}:[\w-]{30,}\b/g, '…'] // Telegram bots
]
export const redact = (s: string): string => SECRETS.reduce((t, [re, to]) => t.replace(re, to), s)

/** Terminal codes: a log read in a terminal must not be able to drive it. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g

/**
 * Sort what the last hub wrote to stderr. node-pty's console-list helper (forked on each Windows
 * line's kill, with the hub's stderr) dies with "AttachConsole failed" when the console is gone;
 * node-pty then waits 5 s and ends just the line's own program. Harmless, but it read like the
 * hub's dying words. Each uncaught error Node prints ends with its "Node.js vX" line.
 */
export function lastWords(text: string): { said: string; helper: number } {
  const blocks = text.split(/(?<=^Node\.js v[\d.]+[ \t]*)$/m)
  const helper = blocks.filter((b) => b.includes('conpty_console_list_agent')).length
  return { said: blocks.filter((b) => !b.includes('conpty_console_list_agent')).join('').trim(), helper }
}

export const errorText = (e: unknown): string => (e instanceof Error ? (e.stack ?? `${e.name}: ${e.message}`) : typeof e === 'string' ? e : JSON.stringify(e) ?? String(e))

export class Diag {
  private file?: string
  private size = 0
  private ring: string[] = []
  private last?: { key: string; at: number; more: number }

  /** Write to `file` from now on. Until then (and in tests) lines are only kept in memory. */
  open(file: string): void {
    this.file = file
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      this.size = fs.existsSync(file) ? fs.statSync(file).size : 0
    } catch {
      /* write() tries again */
    }
  }

  get dir(): string | undefined {
    return this.file && path.dirname(this.file)
  }

  info(area: string, text: string, more?: object): void {
    this.add('INFO', area, text, more)
  }
  /** Something went wrong that was expected to now and then: an error's message, without its stack. */
  warn(area: string, e: unknown, more?: object): void {
    this.add('WARN', area, e instanceof Error ? e.message : errorText(e), more)
  }
  error(area: string, e: unknown, more?: object): void {
    this.add('ERROR', area, errorText(e), more)
  }

  private add(level: Level, area: string, text: string, more?: object): void {
    const body = redact(`${level.padEnd(5)} ${area} ${text.trim().slice(0, 6000).replace(CONTROL, '').replace(/\r?\n/g, '\n    ')}${more && Object.keys(more).length ? ` ${JSON.stringify(more)}` : ''}`)
    const now = Date.now()
    const l = this.last
    if (l && l.key === body && now - l.at < REPEAT_MS) return void l.more++
    if (l?.more) this.write(`${new Date(l.at).toISOString()} ${l.key.slice(0, 5)} log the line above came ${l.more} more time${l.more === 1 ? '' : 's'}`)
    this.last = { key: body, at: now, more: 0 }
    this.write(`${new Date(now).toISOString()} ${body}`)
  }

  private write(line: string): void {
    this.ring.push(line)
    if (this.ring.length > RING) this.ring.splice(0, this.ring.length - RING)
    if (!this.file) return
    try {
      if (this.size > MAX) this.roll()
      fs.appendFileSync(this.file, `${line}\n`)
      this.size += Buffer.byteLength(line) + 1
    } catch {
      /* a full disk: nowhere left to report it */
    }
  }

  private roll(): void {
    const at = (n: number): string => (n ? `${this.file}.${n}` : this.file!)
    for (let n = KEEP - 1; n >= 0; n--)
      try {
        fs.renameSync(at(n), at(n + 1))
      } catch {
        /* not there yet */
      }
    this.size = 0
  }

  /** The newest `n` entries of every log in the folder (the hub's, the app's), in order of time. */
  tail(n = 200, problems = false): string[] {
    const files = this.dir ? fs.readdirSync(this.dir).filter((f) => /\.log(\.1)?$/.test(f)) : []
    const lines = files.length ? files.flatMap((f) => entries(fs.readFileSync(path.join(this.dir!, f), 'utf8'), f.replace(/\.log.*$/, ''))) : entries(this.ring.join('\n'))
    const want = problems ? lines.filter((l) => /^\S+ (?:\w+: )?(ERROR|WARN)/.test(l)) : lines
    return want.sort((a, b) => (a.slice(0, 24) < b.slice(0, 24) ? -1 : 1)).slice(-n)
  }
}

/** Entries of a log, each with the lines under it (a stack). `from` names the log it's in. */
function entries(text: string, from?: string): string[] {
  const out: string[] = []
  for (const l of text.split('\n')) {
    if (/^\d{4}-\d\d-\d\dT/.test(l)) out.push(from ? l.replace(' ', ` ${from}: `) : l)
    else if (l.trim() && out.length) out[out.length - 1] += `\n${l}`
  }
  return out
}

/** This process's log. */
export const diag = new Diag()

/**
 * How this process is doing, written every `every` ms: a leak shows as a number that only goes up,
 * and a freeze as the longest time it didn't answer. Also says at once when it froze for seconds.
 */
export function watchSelf(area: string, extra: () => object, every = 10 * 60_000): () => void {
  let cpu = process.cpuUsage()
  let at = performance.now()
  let beat = at
  let worst = 0
  const mb = (n: number): number => Math.round(n / 1048576)
  const look = setInterval(() => {
    const now = performance.now()
    const late = now - beat - 1000
    beat = now
    worst = Math.max(worst, late)
    // Minutes late means the computer slept.
    if (late > 2000 && late < 120_000) diag.warn(area, `didn't answer for ${(late / 1000).toFixed(1)} s`)
    else if (late >= 120_000) (diag.info(area, `back after ${Math.round(late / 60_000)} min (the computer slept)`), (worst = 0))
  }, 1000)
  const say = setInterval(() => {
    const now = performance.now()
    const used = process.cpuUsage(cpu)
    const m = process.memoryUsage()
    diag.info(area, 'health', {
      rssMb: mb(m.rss),
      heapMb: mb(m.heapUsed),
      outsideMb: mb(m.external),
      cpuPct: Math.round(((used.user + used.system) / 10 / (now - at)) * 10) / 10,
      slowestMs: Math.max(0, Math.round(worst)),
      open: process.getActiveResourcesInfo().length,
      upMin: Math.round(process.uptime() / 60),
      ...extra()
    })
    cpu = process.cpuUsage()
    at = now
    worst = 0
  }, every)
  look.unref()
  say.unref()
  return () => (clearInterval(look), clearInterval(say))
}
