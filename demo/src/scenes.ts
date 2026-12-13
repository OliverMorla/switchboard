import type { Track, Tracks } from './tracks'

/** A camera position: at `t` (seconds into the clip) be centred on x, y (app pixels) at this zoom. */
export type Shot = [t: number, x: number, y: number, zoom: number]
export interface Scene {
  id: string
  clip: string
  headline: string
  /** Seconds of the clip to use. */
  from: number
  to: number
  /** Playback speed. */
  rate: number
  shots: Shot[]
  phone?: boolean
}
type Plan = Omit<Scene, 'from' | 'to' | 'shots'> & { cut: (m: Record<string, number>, t: Track) => Pick<Scene, 'from' | 'to' | 'shots'> }

const WIDE: [number, number, number] = [640, 360, 1]
/** The line alone, without the sidebar, from the top. */
const LINES_TOP: [number, number, number] = [772, 280, 1.26]

const PLANS: Plan[] = [
  { id: 'lines', clip: 'lines', headline: 'Every agent, on one board.', rate: 1, cut: (m) => ({ from: 0.35, to: m.memory! + 0.3, shots: [[0, ...WIDE]] }) },
  { id: 'memory', clip: 'lines', headline: 'Pause idle lines to free memory.', rate: 1, cut: (m, c) => ({ from: m.memory! - 0.4, to: Math.min(c.end, m.pause! + 2.9), shots: [[0, 320, 480, 2]] }) },
  { id: 'mention', clip: 'mention', headline: 'Type @codex, and Codex takes it.', rate: 1.1, cut: (m, c) => ({ from: m.type! - 0.75, to: Math.min(c.end, m.done! + 1.6), shots: [[0, 377, 520, 1.7], [m.send! - 0.2, 377, 520, 1.7], [m.send! + 0.8, ...WIDE]] }) },
  { id: 'start', clip: 'start', headline: 'Start any agent in any project.', rate: 1.1, cut: (m, c) => ({ from: 0.1, to: Math.min(c.end, m.type! + 5), shots: [[0, ...LINES_TOP]] }) },
  { id: 'browser', clip: 'browser', headline: 'See the page beside the work.', rate: 1.1, cut: (m, c) => ({ from: 0.5, to: Math.min(c.end, m.page! + 3), shots: [[0, ...WIDE], [m.page! - 1, ...WIDE], [m.page!, 829, 400, 1.42]] }) },
  { id: 'editor', clip: 'editor', headline: 'Edit any file, .env too.', rate: 1.1, cut: (m, c) => ({ from: 0.2, to: Math.min(c.end, m.save! + 4.1), shots: [[0, ...WIDE], [m.file! - 0.9, ...WIDE], [m.file! + 0.1, 823, 270, 1.4], [m.save! + 1.2, 823, 270, 1.4], [m.save! + 2, ...WIDE]] }) },
  { id: 'quota', clip: 'quota', headline: 'Out of quota? Keep going.', rate: 1.1, cut: (m, c) => ({ from: m.limit! - 1.9, to: Math.min(c.end, m.follow! + 6.9), shots: [[0, ...LINES_TOP]] }) },
  { id: 'phone', clip: 'desk', headline: 'Answer from your phone.', rate: 1, phone: true, cut: (_m, c) => ({ from: 0.1, to: c.end - 0.1, shots: [[0, 760, 420, 1.3]] }) }
]
export const scenesFrom = (tracks: Tracks): Scene[] => PLANS.map(({ cut, ...p }) => ({ ...p, ...cut(tracks[p.clip]!.marks, tracks[p.clip]!) }))

/** Seconds a scene lasts on screen, and how long two scenes overlap while one pushes the other out. */
export const lasts = (s: Scene): number => (s.to - s.from) / s.rate
export const PUSH = 0.7
export const HOOK = 4.6
export const CLOSE = 5.2
export const starts = (scenes: Scene[], first = 0): number[] => scenes.reduce<number[]>((at, _, i) => [...at, i ? at[i - 1]! + lasts(scenes[i - 1]!) - PUSH : first], [])
