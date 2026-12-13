import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import { Jack } from './Cord'
import { C, clamp, GLIDE, SANS, SETTLE } from './theme'

// The logo's own cord, traced in its 1024-unit square.
const CORD = 'M318 312 C 372 378, 452 354, 560 358 C 660 362, 708 412, 706 472 C 704 560, 600 556, 500 576 C 396 596, 318 630, 316 690 C 314 756, 414 782, 520 780 C 590 779, 636 764, 676 744'

/** The cord draws the mark, the mark becomes the app's icon, and the words say how to get it. */
export const Close: React.FC = () => {
  const t = useCurrentFrame() / useVideoConfig().fps
  const draw = interpolate(t, [0.35, 1.25], [1, 0], { ...clamp, easing: GLIDE })
  const real = interpolate(t, [1.25, 1.7], [0, 1], clamp)
  const word = (at: number): React.CSSProperties => ({ opacity: interpolate(t, [at, at + 0.5], [0, 1], clamp), translate: `0 ${interpolate(t, [at, at + 0.7], [26, 0], { ...clamp, easing: SETTLE })}px` })
  return (
    <AbsoluteFill style={{ background: C.black, opacity: interpolate(t, [0, 0.3], [0, 1], clamp) }}>
      <div style={{ position: 'absolute', left: 250, top: 330, width: 420, height: 420 }}>
        <svg viewBox="0 0 1024 1024" width={420} height={420} style={{ position: 'absolute', inset: 0, opacity: 1 - real }}>
          <Jack x={313} y={304} r={74} on={interpolate(t, [0.3, 0.45], [0, 1], clamp)} />
          <Jack x={673} y={754} r={78} on={interpolate(t, [1.2, 1.3], [0, 1], clamp)} />
          <path d={CORD} pathLength={1} strokeDasharray="1 1" strokeDashoffset={draw} fill="none" stroke={C.white} strokeWidth={56} strokeLinecap="round" opacity={draw < 1 ? 1 : 0} />
        </svg>
        <Img src={staticFile('icon.png')} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: real }} />
      </div>
      <div style={{ position: 'absolute', left: 750, top: 388, fontFamily: SANS, color: C.white }}>
        <div style={{ fontSize: 148, fontWeight: 600, letterSpacing: '-0.045em', lineHeight: 1, ...word(1.15) }}>Switchboard</div>
        <div style={{ fontSize: 46, fontWeight: 450, letterSpacing: '-0.015em', lineHeight: 1.3, color: C.n200, marginTop: 34, ...word(1.4) }}>Free and open source, for Windows and macOS.</div>
        <div style={{ fontSize: 46, fontWeight: 450, letterSpacing: '-0.015em', lineHeight: 1.3, color: C.n400, marginTop: 6, ...word(1.6) }}>Get it from GitHub Releases.</div>
      </div>
    </AbsoluteFill>
  )
}
