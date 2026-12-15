import type { AnimationEventHandler, CSSProperties } from 'react'
import { Pause } from 'lucide-react'
import type { SessionState } from '@shared/protocol'
import { lampStep, workingGlow } from '@/lib/lamp'
import { usePulse } from '@/lib/pulse'
import { useStore } from '@/lib/store'

interface Props {
  color: string
  state?: SessionState
  /** 0..1 output level; overrides the state's resting brightness. */
  level?: number
  size?: number
  className?: string
  /** Puts a waiting lamp's calls back where they were when it's drawn again (`usePulse`). */
  onPulse?: AnimationEventHandler<HTMLElement>
}

const REST: Record<SessionState, number> = { starting: 0.6, working: 0.55, idle: 0.32, waiting: 0.85, exited: 0 }

export function Lamp({ color, state = 'idle', level, size = 10, className, onPulse }: Props) {
  const i = state === 'working' ? workingGlow(level ?? 0) : REST[state]
  const style = { '--lamp': color, '--size': `${size}px`, ...(state !== 'waiting' && { '--i': i }) } as CSSProperties
  return <span className={`lamp ${className ?? ''}`} data-state={state} style={style} onAnimationStart={onPulse} aria-hidden />
}

/** A lamp wired to a live session's state and output level. */
export function SessionLamp({ id, size }: { id: string; size?: number }) {
  const s = useStore((st) => st.sessions[id])
  const level = useStore((st) => (st.ui.lampMotion ? lampStep(st.levels[id] ?? 0) : 0))
  const pulse = usePulse(id, s?.lastActiveAt ?? 0)
  if (!s) return null
  if (s.paused) return <Pause size={(size ?? 10) + 2} strokeWidth={2.5} className="text-smoke" aria-hidden />
  return <Lamp color={s.color} state={s.state} level={level} size={size} onPulse={pulse} />
}

export const STATE_TEXT: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  idle: 'Idle',
  waiting: 'Needs you',
  exited: 'Ended'
}
