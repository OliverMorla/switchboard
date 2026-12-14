import { Gamepad2, Gauge, Hammer } from 'lucide-react'
import type { PerfMode } from '@shared/protocol'
import { MODE_NAME, pickMode, useHasModes, useModes } from '@/lib/modes'
import { useStore } from '@/lib/store'

export const MODE_ICON = { normal: Gauge, work: Hammer, game: Gamepad2 }
const ALL: PerfMode[] = ['normal', 'work', 'game']

/** Standard, Work or Gaming, at the foot of the sidebar. */
export function ModeSwitch() {
  const mode = useStore((s) => s.hub?.mode ?? 'normal')
  const busy = useModes((s) => s.busy)
  if (!useHasModes()) return null
  return (
    <div className="@container mb-1">
      <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="group" aria-label="Computer mode" aria-busy={busy}>
        {ALL.map((m) => {
          const Icon = MODE_ICON[m]
          const on = mode === m
          return (
            <button
              key={m}
              aria-pressed={on}
              disabled={busy}
              title={m === 'normal' ? 'Your own settings' : m === 'work' ? 'Keeps the computer awake for agents' : 'Makes room for a game'}
              className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[7px] px-0.5 text-[12px] transition-colors disabled:cursor-progress ${on ? 'bg-raise-2 font-medium text-chalk' : 'text-fog enabled:hover:text-chalk'}`}
              onClick={() => pickMode(m)}
            >
              <Icon size={13} className={`flex-none @max-[230px]:hidden ${on && m !== 'normal' ? 'text-flame' : ''}`} aria-hidden />
              <span className="truncate">{MODE_NAME[m]}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
