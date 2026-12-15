import { execFile } from 'node:child_process'
import type { WslDistro, WslStatus } from '../../shared/protocol'

/**
 * The WSL menu (Settings → Projects, the palette): is WSL answering, which Linux runs, and restarting
 * or shutting it down when its service breaks (wsl.exe then fails at once with
 * `Wsl/Service/E_UNEXPECTED` until `wsl --shutdown` or a reboot). Apart from the hub, with the
 * command runner passed in, so tests run where CI does and never stop a real WSL.
 */

/** What one wsl.exe call gave back. `code` is the exit code, or `ENOENT` when there is no wsl.exe. */
export interface WslAnswer {
  ok: boolean
  out: string
  code?: number | string | null
  timedOut?: boolean
}
export type WslRun = (args: string[], timeoutMs: number) => Promise<WslAnswer>

/** wsl.exe writes its own messages in UTF-16 (even with WSL_UTF8 set, when its service is broken), Linux programs in UTF-8. */
export function decode(b: Buffer | string | undefined): string {
  if (!b) return ''
  if (typeof b === 'string') return b.replace(/\0/g, '').replace(/^\uFEFF/, '')
  let zeros = 0
  for (let i = 1; i < Math.min(b.length, 400); i += 2) if (b[i] === 0) zeros++
  const text = zeros > Math.min(b.length, 400) / 8 ? b.toString('utf16le') : b.toString('utf8')
  return text.replace(/\0/g, '').replace(/^\uFEFF/, '')
}

export const wslExe: WslRun = (args, timeout) =>
  new Promise((resolve) => {
    execFile('wsl.exe', args, { timeout, windowsHide: true, encoding: 'buffer', maxBuffer: 1 << 20, env: { ...process.env, WSL_UTF8: '1' } }, (err, stdout, stderr) => {
      const out = [decode(stdout), decode(stderr)].map((x) => x.trim()).filter(Boolean).join('\n')
      const e = err as (Error & { code?: number | string | null; killed?: boolean }) | null
      resolve({ ok: !e, out, ...(e ? { code: e.code, timedOut: !!e.killed } : {}) })
    })
  })

/** What it said, in one short line, for a person to read. */
export function said(a: WslAnswer): string {
  const text = a.out.replace(/\s+/g, ' ').trim()
  if (text) return text.length > 300 ? `${text.slice(0, 299)}…` : text
  if (a.timedOut) return 'It took too long to answer.'
  if (a.code === 'ENOENT') return 'wsl.exe isn’t on this computer.'
  return `It stopped with code ${String(a.code ?? 'unknown')}.`
}

/** `wsl --list --verbose`: a header, then `* Ubuntu  Running  2` rows (the star marks the default). */
export function parseDistros(text: string): WslDistro[] {
  const out: WslDistro[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\*)?\s*(\S.*?)\s+(\S+)\s+([12])\s*$/.exec(line)
    if (m) out.push({ name: m[2]!, state: m[3]!, version: Number(m[4]), ...(m[1] ? { default: true } : {}) })
  }
  return out
}

/** `wsl --version`: `WSL version: 2.7.3.0`, the kernel's and Windows' versions, one per line (the words are in Windows' language). */
export function parseVersion(text: string): { version?: string; details: string[] } {
  const details = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[^:]{2,40}:\s*\S/.test(l))
    .slice(0, 12)
  const first = details.find((l) => /^wsl\b/i.test(l)) ?? details[0]
  return { version: first?.split(/:\s*/)[1]?.trim(), details }
}

/** A Switchboard line, as far as the WSL menu cares. */
export interface WslLine {
  id: string
  name: string
  personId: string
  /** Its program runs in WSL now. */
  inWsl: boolean
  /** Its agent can pick the conversation up again. */
  resumable: boolean
  pause(): void
}

export interface WslDeps {
  run: WslRun
  /** wsl.exe is there at all (a Windows hub). */
  available: () => boolean
  lines: () => WslLine[]
  /** Write it in the activity log (who did what). */
  log: (personId: string, kind: string, text: string, sessionId?: string) => void
  /** Note it in the log for finding bugs. */
  note: (text: string) => void
  /** Scan projects again, once WSL is back. */
  rescan: () => void
  /** The last lines of the log for finding bugs. */
  logTail: () => string[]
  wait?: (ms: number) => Promise<void>
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Whether every distro in the list says it's stopped (English only; elsewhere WSL is asked). */
const allStopped = (d: WslDistro[]): boolean => d.length > 0 && d.every((x) => /^stopped$/i.test(x.state))

export class WslTools {
  private busy: 'restart' | 'shutdown' | null = null

  constructor(private d: WslDeps) {}

  /** Switchboard lines running in WSL now, and how many of them can pause and come back. */
  counts(): { lines: number; resumable: number } {
    const live = this.d.lines().filter((l) => l.inWsl)
    return { lines: live.length, resumable: live.filter((l) => l.resumable).length }
  }

  /**
   * Ask WSL how it is. `check` runs wsl.exe (a list, its version, and `-e true` to see that a new
   * call works); without it only the line counts come back, at once. A WSL that's stopped isn't
   * started just to be asked: it starts when something needs it.
   */
  async status(o: { check?: boolean; report?: boolean } = {}): Promise<WslStatus> {
    const st = await this.look(!!(o.check || o.report))
    return o.report ? { ...st, report: report(st, this.d.logTail()) } : st
  }

  private async look(check: boolean): Promise<WslStatus> {
    const base = { ...this.counts(), checkedAt: Date.now(), ...(this.busy ? { busy: this.busy } : {}) }
    if (!this.d.available()) return { state: 'missing', distros: [], details: [], ...base }
    if (!check) return { state: 'unknown', distros: [], details: [], ...base }
    const t0 = Date.now()
    const [list, ver] = await Promise.all([this.d.run(['--list', '--verbose'], 8000), this.d.run(['--version'], 8000)])
    if (list.code === 'ENOENT') return { state: 'missing', distros: [], details: [], ...base }
    const distros = list.ok ? parseDistros(list.out) : []
    const v = ver.ok ? parseVersion(ver.out) : { details: [] }
    let st: WslStatus
    if (list.ok && !distros.length) st = { state: 'missing', said: said(list), distros, details: v.details, ...base }
    else if (list.ok && allStopped(distros)) st = { state: 'stopped', distros, version: v.version, details: v.details, ...base }
    else {
      const probe = await this.d.run(['-e', 'true'], 15_000)
      st = { state: probe.ok ? 'ok' : 'broken', ...(probe.ok ? {} : { said: said(probe) }), distros, version: v.version, details: v.details, ms: Date.now() - t0, ...base }
    }
    if (!list.ok && st.state !== 'broken') st.said = said(list)
    return st
  }

  /**
   * `wsl --shutdown`, then with `start` a cheap `wsl -e true` to have it up again. Lines whose agent
   * can resume are paused first, so they keep their conversation and wait, paused, instead of ending.
   * Returns what happened, in a sentence; throws when WSL didn't shut down.
   */
  async restart(start: boolean, by: { personId: string }): Promise<string> {
    if (this.busy) throw new Error(this.busy === 'restart' ? 'WSL is restarting already.' : 'WSL is shutting down already.')
    if (!this.d.available()) throw new Error('This computer doesn’t have WSL.')
    this.busy = start ? 'restart' : 'shutdown'
    const wait = this.d.wait ?? sleep
    try {
      const live = this.d.lines().filter((l) => l.inWsl)
      const paused = live.filter((l) => l.resumable)
      for (const l of paused) {
        this.d.log(l.personId, 'line.pause', `Paused @${l.name} to ${start ? 'restart' : 'shut down'} WSL`, l.id)
        l.pause()
      }
      // Give the paused ones a moment to close, so they end as paused, not as cut off.
      const ids = new Set(paused.map((l) => l.id))
      for (let i = 0; i < 16 && this.d.lines().some((l) => ids.has(l.id) && l.inWsl); i++) await wait(500)
      this.d.log(by.personId, 'wsl', start ? 'Restarted WSL' : 'Shut down WSL')
      this.d.note(`${start ? 'restart' : 'shutdown'}: ${live.length} line(s) in WSL, ${paused.length} paused`)
      const down = await this.d.run(['--shutdown'], 60_000)
      if (!down.ok) {
        this.d.note(`shutdown failed: ${said(down)}`)
        throw new Error(`WSL didn’t shut down. It said: ${said(down)} Restart the computer to fix it.`)
      }
      const left = live.length - paused.length
      const after = [
        paused.length ? `${paused.length} line${paused.length === 1 ? ' is' : 's are'} paused with ${paused.length === 1 ? 'its' : 'their'} conversation; resume ${paused.length === 1 ? 'it' : 'them'} when you’re ready.` : '',
        left ? `${left} other line${left === 1 ? '' : 's'} ended.` : ''
      ]
        .filter(Boolean)
        .join(' ')
      if (!start) return `WSL is shut down. It starts again when a line needs it.${after ? ` ${after}` : ''}`
      const up = await this.d.run(['-e', 'true'], 30_000)
      this.d.rescan()
      if (!up.ok) {
        this.d.note(`didn't start again: ${said(up)}`)
        throw new Error(`WSL shut down but didn’t start again. It said: ${said(up)} Restart the computer to fix it.`)
      }
      return `WSL restarted and is answering.${after ? ` ${after}` : ''}`
    } finally {
      this.busy = null
    }
  }
}

const STATE_TEXT: Record<WslStatus['state'], string> = {
  ok: 'answering',
  stopped: 'not running (it starts when something needs it)',
  broken: 'not answering',
  missing: 'not installed',
  unknown: 'not checked'
}

/** Everything the menu found, as plain text for a bug report. The log lines are already free of keys. */
export function report(s: WslStatus, logTail: string[]): string {
  const at = new Date(s.checkedAt).toISOString().replace('T', ' ').slice(0, 19)
  const out = [`WSL check from Switchboard, ${at} UTC`, `State: ${STATE_TEXT[s.state]}${s.ms !== undefined ? ` (${s.ms} ms)` : ''}`]
  if (s.said) out.push(`WSL said: ${s.said}`)
  for (const d of s.distros) out.push(`${d.default ? 'Default' : 'Also'}: ${d.name}, ${d.state}, WSL ${d.version}`)
  out.push(`Switchboard lines in WSL: ${s.lines} (${s.resumable} can pause and resume)`)
  if (s.details.length) out.push('', ...s.details)
  const wsl = logTail.filter((l) => /\bwsl\b/i.test(l)).slice(-25)
  if (wsl.length) out.push('', 'Recent WSL lines in Switchboard’s log:', ...wsl.map((l) => l.slice(0, 400)))
  return out.join('\n')
}
