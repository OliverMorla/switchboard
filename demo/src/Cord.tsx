import { interpolate } from 'remotion'
import { C, clamp, GLIDE } from './theme'

/** A socket on the board. `on` (0–1) lights its ring when a cord is in it. */
export const Jack: React.FC<{ x: number; y: number; r: number; on: number }> = ({ x, y, r, on }) => (
  <>
    <circle cx={x} cy={y} r={r} fill={C.black} stroke={C.n700} strokeWidth={r * 0.34} />
    <circle cx={x} cy={y} r={r} fill="none" stroke={C.white} strokeWidth={r * 0.34} opacity={on} />
  </>
)

/**
 * A patch cord from one socket to another. `p` carries its plug across; once it lands, the slack
 * swings and settles (`after`, in seconds).
 */
export const Cord: React.FC<{ a: [number, number]; b: [number, number]; p: number; after: number; sag: number; width: number }> = ({ a, b, p, after, sag, width }) => {
  if (p <= 0) return null
  const e = GLIDE(Math.min(1, p))
  const end: [number, number] = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e - Math.sin(Math.PI * e) * sag * 0.45]
  const swing = after > 0 ? 1 + Math.exp(-after * 3.4) * Math.sin(after * 11) * 0.32 : interpolate(p, [0, 1], [0.25, 1], clamp)
  const drop = sag * swing * (0.35 + 0.65 * e)
  return (
    <>
      <path d={`M${a[0]} ${a[1]} C ${a[0] + (end[0] - a[0]) * 0.12} ${a[1] + drop * 1.33}, ${a[0] + (end[0] - a[0]) * 0.88} ${end[1] + drop * 1.33}, ${end[0]} ${end[1]}`} fill="none" stroke={C.white} strokeWidth={width} strokeLinecap="round" />
      <circle cx={a[0]} cy={a[1]} r={width * 0.5} fill={C.white} />
    </>
  )
}
