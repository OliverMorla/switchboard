import type { SessionInfo } from '@shared/protocol'

/** "640 MB", "1.2 GB", "12 GB". */
export function memText(mb: number): string {
  if (mb < 1000) return `${Math.round(mb)} MB`
  const gb = mb / 1024
  return `${gb >= 9.95 ? Math.round(gb) : Math.max(1, gb).toFixed(1)} GB`
}

/** Busy on something: pausing it would cut the work off. */
const working = (s: SessionInfo): boolean => s.state === 'working' || s.state === 'starting'

export interface GroupUse {
  live: SessionInfo[]
  /** What the running lines take together, MB; undefined until it's known. */
  mb?: number
  /** Running lines that can be paused and aren't in the middle of something, and what that frees. */
  idle: SessionInfo[]
  idleMb: number
  /** Every running line that can be paused, busy ones too. */
  pausable: SessionInfo[]
  busy: number
  /** Running lines without a conversation to come back to (terminals). */
  terminals: number
  /** Those lines: the only ones that end rather than pause. */
  shells: SessionInfo[]
  paused: SessionInfo[]
  ended: SessionInfo[]
}

const sum = (list: SessionInfo[], mem: Record<string, number>): number => list.reduce((n, s) => n + (mem[s.id] ?? 0), 0)

/** A sidebar group's memory, and which of its lines can be paused, resumed, ended or cleared away. */
export function groupUse(items: SessionInfo[], mem?: Record<string, number>): GroupUse {
  const live = items.filter((s) => s.state !== 'exited')
  const off = items.filter((s) => s.state === 'exited')
  const pausable = live.filter((s) => s.resumable)
  const idle = pausable.filter((s) => !working(s))
  return {
    live,
    ...(mem && live.some((s) => mem[s.id] !== undefined) ? { mb: sum(live, mem) } : {}),
    idle,
    idleMb: sum(idle, mem ?? {}),
    pausable,
    busy: live.filter(working).length,
    terminals: live.length - pausable.length,
    shells: live.filter((s) => !s.resumable),
    paused: off.filter((s) => s.paused),
    ended: off.filter((s) => !s.paused)
  }
}
