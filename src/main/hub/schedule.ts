import crypto from 'node:crypto'
import type { ScheduleInfo, ScheduleRepeat } from '../../shared/protocol'

/**
 * Scheduled lines: a prompt that opens a line by itself at a set time, in a project, with a chosen
 * agent. Times are the hub computer's local time. A run missed while the computer was off (or the
 * hub wasn't running) happens once at the next start, and the line says it ran late.
 */

/** What the hub keeps for each schedule (in that person's space). */
export interface StoredSchedule {
  id: string
  prompt: string
  profileId: string
  projectId?: string
  repeat: ScheduleRepeat
  time: string
  date?: string
  paused: boolean
  createdAt: number
  /** Runs before this don't count: set when it's made, changed or unpaused. */
  since: number
  lastRunAt?: number
  lastLineId?: string
  done?: boolean
}

export const MAX_SCHEDULES = 50
/** Later than this past its time, a run says it's late. */
export const LATE_MS = 3 * 60_000

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const REPEATS: ScheduleRepeat[] = ['once', 'daily', 'weekdays']

/** When `s` runs next after `after` (ms), or undefined when it won't (paused, done, or a past `once`). */
export function nextRun(s: Pick<StoredSchedule, 'repeat' | 'time' | 'date' | 'paused' | 'done'>, after: number): number | undefined {
  if (s.paused || s.done) return undefined
  const t = TIME_RE.exec(s.time)
  if (!t) return undefined
  const [h, m] = [Number(t[1]), Number(t[2])]
  if (s.repeat === 'once') {
    const d = s.date ? DATE_RE.exec(s.date) : null
    if (!d) return undefined
    const at = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), h, m, 0, 0).getTime()
    return at > after ? at : undefined
  }
  const c = new Date(after)
  c.setSeconds(0, 0)
  c.setHours(h, m)
  // Eight days covers every weekday case, including across a weekend and a DST change.
  for (let i = 0; i < 9; i++) {
    const day = c.getDay()
    if (c.getTime() > after && (s.repeat === 'daily' || (day >= 1 && day <= 5))) return c.getTime()
    c.setDate(c.getDate() + 1)
    c.setHours(h, m, 0, 0)
  }
  return undefined
}

/** The run that's due now, if any: its planned time. Several missed runs count as one. */
export function dueAt(s: StoredSchedule, now: number): number | undefined {
  if (s.paused || s.done) return undefined
  const from = Math.max(s.since, s.lastRunAt ?? 0)
  if (s.repeat === 'once') {
    // A one-off whose time passed while the computer was off still runs, once.
    const at = nextRun({ ...s, paused: false }, from - 1)
    return at !== undefined && at <= now ? at : undefined
  }
  const at = nextRun(s, from)
  return at !== undefined && at <= now ? at : undefined
}

/** What the person sees about a schedule. */
export function scheduleInfo(s: StoredSchedule, projectName?: string): ScheduleInfo {
  const from = Math.max(Date.now(), s.lastRunAt ?? 0)
  return {
    id: s.id,
    prompt: s.prompt,
    profileId: s.profileId,
    projectId: s.projectId,
    projectName,
    repeat: s.repeat,
    time: s.time,
    date: s.date,
    paused: s.paused,
    createdAt: s.createdAt,
    nextAt: s.repeat === 'once' && !s.done && !s.paused ? nextRun({ ...s }, Math.max(s.since, s.lastRunAt ?? 0) - 1) : nextRun(s, from),
    lastRunAt: s.lastRunAt,
    lastLineId: s.lastLineId,
    done: s.done
  }
}

/** A schedule from a client, checked; throws a message the person can act on. */
export function cleanSchedule(input: unknown, now: number, old?: StoredSchedule): StoredSchedule {
  const o = (input ?? {}) as Partial<StoredSchedule>
  const prompt = typeof o.prompt === 'string' ? o.prompt.trim().slice(0, 20_000) : ''
  if (!prompt) throw new Error('Write the prompt the line should start with.')
  const repeat = REPEATS.includes(o.repeat as ScheduleRepeat) ? (o.repeat as ScheduleRepeat) : null
  if (!repeat) throw new Error('Pick once, every day or weekdays.')
  const time = typeof o.time === 'string' ? o.time.trim() : ''
  if (!TIME_RE.test(time)) throw new Error('Pick a time, like 09:00.')
  const profileId = typeof o.profileId === 'string' ? o.profileId.slice(0, 80) : ''
  if (!profileId) throw new Error('Pick which line runs it.')
  let date: string | undefined
  if (repeat === 'once') {
    date = typeof o.date === 'string' ? o.date.trim() : ''
    const d = DATE_RE.exec(date)
    const at = d ? new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(time.slice(0, 2)), Number(time.slice(3))).getTime() : NaN
    if (!d || !Number.isFinite(at) || new Date(at).getDate() !== Number(d[3])) throw new Error('Pick a date.')
    if (at <= now) throw new Error('That time has already passed. Pick a later one.')
  }
  const projectId = typeof o.projectId === 'string' && o.projectId ? o.projectId.slice(0, 2000) : undefined
  const changed = !old || old.repeat !== repeat || old.time !== time || old.date !== date
  return {
    id: old?.id ?? crypto.randomBytes(5).toString('hex'),
    prompt,
    profileId,
    projectId,
    repeat,
    time,
    date,
    paused: o.paused === true,
    createdAt: old?.createdAt ?? now,
    // A new time counts from now: changing 9:00 to 8:00 at 8:30 doesn't run it right away.
    since: changed ? now : old!.since,
    lastRunAt: old?.lastRunAt,
    lastLineId: old?.lastLineId,
    done: changed ? undefined : old?.done
  }
}

/** "every day at 09:00", "weekdays at 18:30", "once on 2026-12-24 at 07:00". */
export function describeSchedule(s: Pick<StoredSchedule, 'repeat' | 'time' | 'date'>): string {
  return s.repeat === 'daily' ? `every day at ${s.time}` : s.repeat === 'weekdays' ? `weekdays at ${s.time}` : `once on ${s.date} at ${s.time}`
}

/** HH:MM of a moment, local time. */
export const clock = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
