import { Video } from '@remotion/media'
import { interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import { PUSH, type Scene, lasts } from './scenes'
import { C, clamp, GLIDE } from './theme'
import { pointerAt, type Track, type Tracks } from './tracks'

/** The one window every scene plays in. */
export const FRAME = { x: 160, y: 158, w: 1600, h: 900 }

/** A recorded scene: the camera moves over the footage, and the pointer is drawn on top of it. */
export const Footage: React.FC<{ scene: Scene; tracks: Tracks; first?: boolean; last?: boolean }> = ({ scene, tracks, first, last }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const track = tracks[scene.clip]!
  const t = scene.from + (frame / fps) * scene.rate
  const shot = (i: 1 | 2 | 3): number => (scene.shots.length === 1 ? scene.shots[0]![i] : interpolate(t, scene.shots.map((s) => s[0]), scene.shots.map((s) => s[i]), { ...clamp, easing: GLIDE }))
  const zoom = shot(3)
  const k = (FRAME.w / track.w) * zoom
  // Never show past the app's edges.
  const left = Math.min(0, Math.max(FRAME.w - track.w * k, FRAME.w / 2 - shot(1) * k))
  const top = Math.min(0, Math.max(FRAME.h - track.h * k, FRAME.h / 2 - shot(2) * k))
  const enter = first ? 0 : interpolate(frame, [0, PUSH * fps], [100, 0], { ...clamp, easing: GLIDE })
  const len = lasts(scene) * fps
  const leave = last ? 0 : interpolate(frame, [len - PUSH * fps, len], [0, -100], { ...clamp, easing: GLIDE })
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', translate: `${enter + leave}% 0` }}>
      <div style={{ position: 'absolute', left, top, width: track.w * k, height: track.h * k }}>
        <Video src={staticFile(`captures/${scene.clip}.mp4`)} trimBefore={Math.round(scene.from * fps)} playbackRate={scene.rate} muted style={{ width: '100%', height: '100%' }} />
        <Pointer track={track} t={t} k={k} />
      </div>
    </div>
  )
}

const Pointer: React.FC<{ track: Track; t: number; k: number }> = ({ track, t, k }) => {
  const p = pointerAt(track.track, t)
  const click = track.track.findLast((x) => x.down && x.t <= t)
  const since = click ? t - click.t : 9
  const press = interpolate(since, [0, 0.07, 0.26], [1, 0.84, 1], clamp)
  return (
    <>
      {click && since < 0.5 && (
        <div style={{ position: 'absolute', left: click.x * k, top: click.y * k, width: 76, height: 76, marginLeft: -38, marginTop: -38, borderRadius: '50%', border: `3px solid ${C.white}`, scale: interpolate(since, [0, 0.5], [0.25, 1], clamp), opacity: interpolate(since, [0, 0.5], [0.9, 0], clamp) }} />
      )}
      <svg width={40} height={48} viewBox="0 0 20 24" style={{ position: 'absolute', left: p.x * k - 5, top: p.y * k - 4, scale: press, transformOrigin: '5px 4px', filter: 'drop-shadow(0 3px 6px rgba(0,0,0,.55))' }}>
        <path d="M2.5 2v16.2l4.3-3.9 2.8 6.5 3.1-1.3-2.8-6.4h5.9z" fill={C.white} stroke={C.black} strokeWidth={1.5} strokeLinejoin="round" />
      </svg>
    </>
  )
}

/** The same line on a phone, recorded at the same moment as the desktop behind it. */
export const Phone: React.FC<{ scene: Scene; tracks: Tracks; leaves?: number }> = ({ scene, tracks, leaves }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const t = scene.from + (frame / fps) * scene.rate
  const w = 394
  const k = w / 390
  const tap = tracks.phone!.taps!.findLast((x) => x.t <= t + 0.25)
  const since = tap ? t - tap.t : 9
  return (
    <div style={{ position: 'absolute', right: 112, top: 158, padding: 11, borderRadius: 62, background: C.black, border: `2px solid ${C.n700}`, boxShadow: '0 40px 90px rgba(0,0,0,.75)', translate: `0 ${interpolate(frame, [0.25 * fps, 1.05 * fps], [1000, 0], { ...clamp, easing: GLIDE }) + (leaves ? interpolate(frame, [(leaves - 0.75) * fps, (leaves - 0.05) * fps], [0, 1000], { ...clamp, easing: GLIDE }) : 0)}px` }}>
      <div style={{ position: 'relative', width: w, height: 844 * k, borderRadius: 50, overflow: 'hidden' }}>
        <Video src={staticFile('captures/phone.mp4')} trimBefore={Math.round(scene.from * fps)} playbackRate={scene.rate} muted style={{ width: '100%', height: '100%' }} />
        {tap && since < 0.45 && (
          <div style={{ position: 'absolute', left: tap.x * k - 32, top: tap.y * k - 32, width: 64, height: 64, borderRadius: '50%', background: 'rgba(163,163,163,.55)', border: `2px solid ${C.white}`, scale: interpolate(since, [-0.25, 0, 0.45], [1.5, 0.85, 1.2], clamp), opacity: interpolate(since, [-0.25, 0, 0.15, 0.45], [0, 1, 1, 0], clamp) }} />
        )}
      </div>
    </div>
  )
}
