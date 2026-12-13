import { AbsoluteFill, Sequence, useVideoConfig } from 'remotion'
import { lasts, PUSH, type Scene, scenesFrom, starts } from './scenes'
import { Headline } from './Titles'
import { C } from './theme'
import type { DemoProps } from './Demo'
import { Footage, FRAME, Phone } from './Window'

/** Three scenes cut short for the top of the README. The first one returns at the end, so it repeats without a jump. */
export const loopScenes = ({ tracks }: DemoProps): Scene[] => {
  const all = Object.fromEntries(scenesFrom(tracks).map((s) => [s.id, s]))
  const m = tracks.mention!.marks
  const b = tracks.browser!.marks
  const d = tracks.desk!.marks
  const mention: Scene = { ...all.mention!, from: m.type! - 0.7, to: m.send! + 4.6, rate: 1.45 }
  return [
    mention,
    { ...all.browser!, from: b.type! - 0.1, to: b.page! + 1.5, rate: 1.3 },
    { ...all.phone!, from: d.tap! - 1.5, to: d.tap! + 2.3 },
    { ...mention, id: 'again', to: mention.from + PUSH * mention.rate }
  ]
}
export const loopSeconds = (p: DemoProps): number => starts(loopScenes(p)).at(-1)!

export const Loop: React.FC<DemoProps> = (p) => {
  const { fps } = useVideoConfig()
  const scenes = loopScenes(p)
  // The last push runs past the end: start it one push in, so the final frame meets the first.
  const at = starts(scenes).map((x) => x - PUSH)
  const total = loopSeconds(p)
  return (
    <AbsoluteFill style={{ background: C.black }}>
      <div style={{ position: 'absolute', left: FRAME.x, top: FRAME.y, width: FRAME.w, height: FRAME.h, borderRadius: 20, overflow: 'hidden', background: C.n950 }}>
        {scenes.map((s, i) => i < 3 && (
          <Sequence key={s.id} name={s.id} from={Math.round(at[i]! * fps)} durationInFrames={Math.round(lasts(s) * fps)} premountFor={fps}>
            <Footage scene={s} tracks={p.tracks} />
          </Sequence>
        ))}
        <Sequence name="again" from={Math.round((total - PUSH) * fps)} durationInFrames={Math.round(PUSH * fps)}>
          <Footage scene={scenes[3]!} tracks={p.tracks} last />
        </Sequence>
        <div style={{ position: 'absolute', inset: 0, borderRadius: 20, border: `2px solid ${C.n700}` }} />
      </div>
      <Sequence name="In hand" from={Math.round((at[2]! + PUSH * 0.3) * fps)} durationInFrames={Math.round((lasts(scenes[2]!) - PUSH * 0.3) * fps)} premountFor={fps}>
        <Phone scene={{ ...scenes[2]!, from: scenes[2]!.from + PUSH * 0.3 }} tracks={p.tracks} leaves={lasts(scenes[2]!) - PUSH * 0.3} />
      </Sequence>
      {scenes.slice(0, 3).map((s, i) => <Headline key={s.id} text={s.headline} from={i ? at[i]! + 0.1 : 0} until={i < 2 ? at[i + 1]! + 0.35 : total - 0.05} />)}
    </AbsoluteFill>
  )
}
