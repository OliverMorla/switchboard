import type { SessionInfo } from '@shared/protocol'
import { usePulse } from '@/lib/pulse'
import { needsYou } from '@/lib/railGroups'
import { useStore } from '@/lib/store'

/** What a line is doing, as a shape: bars move while it works, a ringing dot waits for you, a ring is idle, a dash has ended. */
export function Mark({ s }: { s: SessionInfo }) {
  const level = useStore((st) => (s.state === 'working' ? (st.levels[s.id] ?? 0) : 0))
  const calling = needsYou(s)
  const pulse = usePulse(s.id, s.lastActiveAt)
  return (
    <span className="mark" aria-hidden>
      {calling ? (
        <span className="mark-dot" onAnimationStart={pulse} />
      ) : s.state === 'working' || s.state === 'starting' ? (
        <Bars level={level} />
      ) : (
        <span className={s.state === 'exited' ? 'mark-off' : 'mark-ring'} />
      )}
    </span>
  )
}

export const Bars = ({ level = 0.4 }: { level?: number }) => (
  <span className="mark-bars" style={{ '--l': level } as React.CSSProperties} aria-hidden>
    <i />
    <i />
    <i />
  </span>
)
