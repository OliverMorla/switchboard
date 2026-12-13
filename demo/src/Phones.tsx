import { AbsoluteFill, Img, staticFile } from 'remotion'
import { C, SANS } from './theme'

/** Three phone screens on one 1920×1080 picture, in light or dark. */
export const Phones: React.FC<{ theme: 'dark' | 'light' }> = ({ theme }) => {
  const dark = theme === 'dark'
  const w = 402
  return (
    <AbsoluteFill style={{ background: dark ? C.n900 : '#f5f5f5', fontFamily: SANS }}>
      {([['home', 'See what needs you'], ['chat', 'Read it as a chat'], ['ask', 'Answer with a tap']] as const).map(([id, label], i) => (
        <div key={id} style={{ position: 'absolute', left: 177 + i * 571, top: 54, width: w + 22 }}>
          <div style={{ padding: 10, borderRadius: 60, background: dark ? C.black : C.white, border: `1px solid ${dark ? C.n700 : '#d4d4d4'}`, boxShadow: dark ? '0 30px 60px rgba(0,0,0,.45)' : '0 30px 60px rgba(0,0,0,.10)' }}>
            <Img src={staticFile(`captures/phone-${id}-${theme}.png`)} style={{ display: 'block', width: w, height: (844 / 390) * w, borderRadius: 50 }} />
          </div>
          <div style={{ marginTop: 22, textAlign: 'center', fontSize: 36, fontWeight: 550, letterSpacing: '-0.02em', lineHeight: 1.3, color: dark ? C.n50 : C.n900 }}>{label}</div>
        </div>
      ))}
    </AbsoluteFill>
  )
}
