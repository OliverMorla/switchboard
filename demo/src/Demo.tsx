import { AbsoluteFill, interpolate, Sequence, useCurrentFrame, useVideoConfig } from 'remotion'
import { Close } from './Close'
import { Hook } from './Hook'
import { CLOSE, HOOK, lasts, PUSH, type Scene, scenesFrom, starts } from './scenes'
import { Headline, Patchbay } from './Titles'
import { C, clamp, GLIDE } from './theme'
import type { Tracks } from './tracks'
import { Footage, FRAME, Phone } from './Window'

export interface DemoProps extends Record<string, unknown> {
  tracks: Tracks
}
const OPEN = HOOK - 0.55
export const demoSeconds = (tracks: Tracks): number => {
  const s = scenesFrom(tracks)
  return starts(s, OPEN).at(-1)! + lasts(s.at(-1)!) + CLOSE - 0.3
}

export const Demo: React.FC<DemoProps> = ({ tracks }) => {
  const { fps } = useVideoConfig()
  const scenes = scenesFrom(tracks)
  const at = starts(scenes, OPEN)
  const end = at.at(-1)! + lasts(scenes.at(-1)!)
  return (
    <AbsoluteFill style={{ background: C.black }}>
      <Sequence name="Hook" durationInFrames={Math.round(HOOK * fps)}><Hook /></Sequence>
      <Board scenes={scenes} at={at} tracks={tracks} end={end} />
      {scenes.map((s, i) => <Headline key={s.id} text={s.headline} from={at[i]! + (i ? 0.2 : 0.35)} until={i < scenes.length - 1 ? at[i + 1]! + 0.4 : end} />)}
      <Patchbay at={at} from={OPEN + 0.3} until={end} />
      <Sequence name="Close" from={Math.round((end - 0.3) * fps)}><Close /></Sequence>
    </AbsoluteFill>
  )
}

const Board: React.FC<{ scenes: Scene[]; at: number[]; tracks: Tracks; end: number }> = ({ scenes, at, tracks, end }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const t = frame / fps
  if (t < at[0]! || t > end) return null
  const open = interpolate(t, [at[0]!, at[0]! + 0.85], [0, 1], { ...clamp, easing: GLIDE })
  return (
    <AbsoluteFill style={{ opacity: Math.min(open * 1.6, 1) * interpolate(t, [end - 0.35, end], [1, 0], clamp), scale: 0.86 + 0.14 * open, transformOrigin: '50% 56%' }}>
      <div style={{ position: 'absolute', left: FRAME.x, top: FRAME.y, width: FRAME.w, height: FRAME.h, borderRadius: 20, overflow: 'hidden', background: C.n950 }}>
        {scenes.map((s, i) => (
          <Sequence key={s.id} name={s.id} from={Math.round(at[i]! * fps)} durationInFrames={Math.round(lasts(s) * fps)} premountFor={fps}>
            <Footage scene={s} tracks={tracks} first={i === 0} last={i === scenes.length - 1} />
          </Sequence>
        ))}
        <div style={{ position: 'absolute', inset: 0, borderRadius: 20, border: `2px solid ${C.n700}` }} />
      </div>
      {scenes.map((s, i) => s.phone && (
        <Sequence key={s.id} name={`${s.id} in hand`} from={Math.round((at[i]! + PUSH * 0.3) * fps)} durationInFrames={Math.round((lasts(s) - PUSH * 0.3) * fps)} premountFor={fps}>
          <Phone scene={{ ...s, from: s.from + PUSH * 0.3 * s.rate }} tracks={tracks} />
        </Sequence>
      ))}
    </AbsoluteFill>
  )
}
