import { interpolate, Sequence, useCurrentFrame, useVideoConfig } from 'remotion'
import { Cord, Jack } from './Cord'
import { FRAME } from './Window'
import { C, clamp, GLIDE, SANS } from './theme'

/** One headline at a time; the next one rolls up into its place. */
export const Headline: React.FC<{ text: string; from: number; until: number; y?: number; size?: number }> = ({ text, from, until, y = 36, size = 76 }) => {
  const { fps } = useVideoConfig()
  return (
    <Sequence name={text} from={Math.round(from * fps)} durationInFrames={Math.max(1, Math.round((until - from) * fps))} layout="none">
      <Line text={text} len={until - from} y={y} size={size} />
    </Sequence>
  )
}
const Line: React.FC<{ text: string; len: number; y: number; size: number }> = ({ text, len, y, size }) => {
  const t = useCurrentFrame() / useVideoConfig().fps
  return (
    <div style={{ position: 'absolute', left: FRAME.x - 4, top: y, height: size * 1.28, overflow: 'hidden', paddingInline: 4 }}>
      <div style={{ fontFamily: SANS, fontSize: size, fontWeight: 600, letterSpacing: '-0.035em', lineHeight: 1.25, color: C.white, whiteSpace: 'nowrap', translate: `0 ${interpolate(t, [0, 0.55, len - 0.45, len], [110, 0, 0, -110], { ...clamp, easing: GLIDE })}%` }}>{text}</div>
    </div>
  )
}

/** Progress as a row of sockets: a cord reaches the next one as each scene starts. */
export const Patchbay: React.FC<{ at: number[]; from: number; until: number }> = ({ at, from, until }) => {
  const t = useCurrentFrame() / useVideoConfig().fps
  const gap = 54
  const x = (i: number): number => FRAME.x + FRAME.w - 14 - (at.length - 1 - i) * gap
  const y = 78
  if (t < from || t > until) return null
  return (
    <svg width={1920} height={180} style={{ position: 'absolute', left: 0, top: 0, opacity: interpolate(t, [from, from + 0.5, until - 0.4, until], [0, 1, 1, 0], clamp) }}>
      {at.map((s, i) => <Jack key={i} x={x(i)} y={y} r={10} on={interpolate(t, [s + 0.45, s + 0.65], [0, 1], clamp)} />)}
      {at.slice(1).map((s, i) => <Cord key={i} a={[x(i), y]} b={[x(i + 1), y]} p={interpolate(t, [s, s + 0.6], [0, 1], clamp)} after={t - s - 0.6} sag={17} width={4.5} />)}
    </svg>
  )
}
