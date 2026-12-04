import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { SessionInfo, UsageInfo, UsageWindow } from '../../shared/protocol'

type Windows = Pick<UsageInfo, 'fiveHour' | 'week'>

const pct = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : undefined)
const ms = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? (v < 1e12 ? v * 1000 : v) : undefined)

function win(used: unknown, resets: unknown): UsageWindow | undefined {
  const p = pct(used)
  if (p === undefined) return undefined
  const at = ms(resets)
  // A window whose reset has passed says nothing about now.
  if (at && at < Date.now()) return undefined
  return { usedPct: p, ...(at ? { resetsAt: at } : {}) }
}

/**
 * What Claude Code passes its status line (code.claude.com/docs/en/statusline): `rate_limits`
 * (claude.ai plans, after the first reply) and `cost.total_cost_usd` (a list-price estimate).
 */
export function fromStatusLine(j: unknown): { windows: Windows | null; cost?: number; model?: string } {
  const o = (j ?? {}) as {
    rate_limits?: Record<string, { used_percentage?: unknown; resets_at?: unknown }>
    cost?: { total_cost_usd?: unknown }
    model?: { id?: unknown }
  }
  const r = o.rate_limits
  const windows = r && typeof r === 'object' ? { fiveHour: win(r.five_hour?.used_percentage, r.five_hour?.resets_at), week: win(r.seven_day?.used_percentage, r.seven_day?.resets_at) } : null
  const cost = typeof o.cost?.total_cost_usd === 'number' && Number.isFinite(o.cost.total_cost_usd) ? o.cost.total_cost_usd : undefined
  const model = typeof o.model?.id === 'string' && /^[\w.:/@+=,[\]-]{1,80}$/.test(o.model.id) ? o.model.id : undefined
  return { windows: windows && (windows.fiveHour || windows.week) ? windows : null, cost, model }
}

/** Codex's `rate_limits` (in its session logs): `primary` / `secondary`, each with `window_minutes`. */
export function fromCodex(r: unknown): Windows | null {
  const o = (r ?? {}) as Record<string, { used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown } | null>
  const out: Windows = {}
  for (const k of ['primary', 'secondary']) {
    const w = o[k]
    if (!w) continue
    const v = win(w.used_percent, w.resets_at)
    if (!v) continue
    const minutes = typeof w.window_minutes === 'number' ? w.window_minutes : k === 'primary' ? 300 : 10080
    if (minutes <= 24 * 60) out.fiveHour = v
    else out.week = v
  }
  return out.fiveHour || out.week ? out : null
}

/** The last `rate_limits` in the tail of a Codex session log. */
export function lastCodexLimits(text: string): Windows | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!
    if (!l.includes('"rate_limits"')) continue
    try {
      const found = findKey(JSON.parse(l), 'rate_limits', 4)
      const w = fromCodex(found)
      if (w) return w
    } catch {
      /* a line cut by the tail read */
    }
  }
  return null
}

function findKey(o: unknown, key: string, depth: number): unknown {
  if (!o || typeof o !== 'object' || depth < 0) return undefined
  const r = o as Record<string, unknown>
  if (key in r) return r[key]
  for (const v of Object.values(r)) {
    const f = findKey(v, key, depth - 1)
    if (f !== undefined) return f
  }
  return undefined
}

/** Newest Codex session log under `home` (sessions/YYYY/MM/DD), looking back a few days. */
export async function newestCodexLog(home: string, days = 3): Promise<string | null> {
  let best: { file: string; at: number } | null = null
  const now = new Date()
  for (let d = 0; d < days; d++) {
    const t = new Date(now.getTime() - d * 86_400_000)
    const dir = path.join(home, 'sessions', String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'))
    const names = await fsp.readdir(dir).catch(() => [] as string[])
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue
      const st = await fsp.stat(path.join(dir, n)).catch(() => null)
      if (st && (!best || st.mtimeMs > best.at)) best = { file: path.join(dir, n), at: st.mtimeMs }
    }
    if (best) break
  }
  return best?.file ?? null
}

/** Read the last `bytes` of a file. */
export async function tail(file: string, bytes = 256 * 1024): Promise<string> {
  const fh = await fsp.open(file, 'r')
  try {
    const { size } = await fh.stat()
    const start = Math.max(0, size - bytes)
    const buf = Buffer.alloc(size - start)
    await fh.read(buf, 0, buf.length, start)
    return buf.toString('utf8')
  } finally {
    await fh.close()
  }
}

/** The fuller of a sign-in's windows, for a line's meter. */
export function worst(w: Windows): SessionInfo['usage'] {
  const a = w.fiveHour
  const b = w.week
  if (!a && !b) return undefined
  const pick = !b || (a && a.usedPct >= b.usedPct) ? { w: a!, window: '5h' as const } : { w: b, window: 'week' as const }
  return { pct: Math.round(pick.w.usedPct), window: pick.window, ...(pick.w.resetsAt ? { resetsAt: pick.w.resetsAt } : {}) }
}

/** Local calendar day, for the daily budget. */
export const today = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Paid spend today, kept across restarts. */
export class Spend {
  day = today()
  /** Claude Code lines on an API key, from their status line. */
  claude = 0
  /** OpenCode's own recorded cost today (all its sessions on this computer). */
  opencode = 0
  private timer?: NodeJS.Timeout

  constructor(private file: string) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (j.day === this.day) {
        this.claude = Number(j.claude) || 0
        this.opencode = Number(j.opencode) || 0
      }
    } catch {
      /* first run */
    }
  }

  get total(): number {
    this.roll()
    return this.claude + this.opencode
  }

  /** A new day starts from zero. */
  roll(): boolean {
    const d = today()
    if (d === this.day) return false
    this.day = d
    this.claude = 0
    this.opencode = 0
    return true
  }

  addClaude(usd: number): void {
    this.roll()
    this.claude += usd
    this.save()
  }

  setOpenCode(usd: number): void {
    this.roll()
    if (Math.abs(usd - this.opencode) < 1e-9) return
    this.opencode = usd
    this.save()
  }

  private save(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      try {
        fs.writeFileSync(this.file, JSON.stringify({ day: this.day, claude: this.claude, opencode: this.opencode }))
      } catch {
        /* best effort */
      }
    }, 1000)
  }
}
