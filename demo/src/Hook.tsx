import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion'
import { Cord, Jack } from './Cord'
import { HOOK } from './scenes'
import { Headline } from './Titles'
import { C, clamp, GLIDE, MONO } from './theme'

const NAMES = ['@claude', '@codex', '@opencode', '@gemini']
const X = [228, 716, 1204, 1692]
const Y = 600
const PLUGS: [number, number, number][] = [[0, 1, 1.6], [1, 2, 2.1], [2, 3, 2.6]]
const REACH = 0.5

/** Four agents, nothing between them, until the cords go in. Then the camera goes through a socket. */
export const Hook: React.FC = () => {
  const t = useCurrentFrame() / useVideoConfig().fps
  const dive = interpolate(t, [HOOK - 0.95, HOOK], [0, 1], { ...clamp, easing: GLIDE })
  return (
    <AbsoluteFill style={{ background: C.black }}>
      <AbsoluteFill style={{ scale: 1 + dive * 0.22, opacity: 1 - dive }}>
        <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>
          {X.map((x, i) => {
            const plugged = Math.min(...PLUGS.filter(([a, b]) => a === i || b === i).map(([a, , s]) => (a === i ? s : s + REACH)))
            return <g key={x}><Jack x={x} y={Y} r={58} on={interpolate(t, [plugged, plugged + 0.2], [0, 1], clamp)} /></g>
          })}
          {PLUGS.map(([a, b, s]) => <Cord key={s} a={[X[a]!, Y]} b={[X[b]!, Y]} p={interpolate(t, [s, s + REACH], [0, 1], clamp)} after={t - s - REACH} sag={170} width={26} />)}
        </svg>
        {NAMES.map((n, i) => (
          <div key={n} style={{ position: 'absolute', left: X[i]! - 200, top: Y - 168, width: 400, textAlign: 'center', fontFamily: MONO, fontSize: 40, fontWeight: 500, color: C.n200 }}>{n}</div>
        ))}
        <Headline text="Your agents work in separate windows." from={-1} until={1.75} y={170} size={92} />
        <Headline text="Put them on one board." from={1.55} until={HOOK + 1} y={170} size={92} />
      </AbsoluteFill>
    </AbsoluteFill>
  )
}
