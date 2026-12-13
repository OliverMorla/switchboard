import { staticFile } from 'remotion'

/** What the recorder wrote beside each clip: the pointer, and named moments. Seconds and app pixels. */
export interface Track {
  w: number
  h: number
  end: number
  marks: Record<string, number>
  track: { t: number; x: number; y: number; down?: boolean; up?: boolean }[]
  taps?: { t: number; x: number; y: number }[]
}
export type Tracks = Record<string, Track>

export const loadTracks = async (): Promise<Tracks> => (await fetch(staticFile('captures/tracks.json'))).json()

/** Where the pointer is at `t`, between the recorded points. */
export function pointerAt(track: Track['track'], t: number): { x: number; y: number } {
  let lo = 0
  let hi = track.length - 1
  if (t >= track[hi]!.t) return track[hi]!
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (track[mid]!.t <= t) lo = mid
    else hi = mid
  }
  const a = track[lo]!
  const b = track[hi]!
  // A long gap is a pause: hold still, then move.
  const k = b.t - a.t > 0.1 ? 0 : Math.max(0, Math.min(1, (t - a.t) / Math.max(0.001, b.t - a.t)))
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
}
