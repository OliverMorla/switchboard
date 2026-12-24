import { Gamepad2, Gauge, Hammer, Moon, Zap } from 'lucide-react'
import type { PerfMode } from '@shared/protocol'
import { MODE_NAME, pickMode, useHasModes, useModes, useModesOn } from '@/lib/modes'
import { useStore } from '@/lib/store'
import { Tip } from './ui/tooltip'

export const MODE_ICON = { normal: Gauge, work: Hammer, game: Gamepad2, focus: Zap, night: Moon }
const TITLE: Record<PerfMode, string> = { normal: 'Your own settings', work: 'Keeps the computer awake for agents', game: 'Makes room for a game', focus: 'Coding and gaming at once: agents keep working, the rest gets out of the way', night: 'Cooler and quieter overnight: agents keep working, a little slower' }

/** Standard, Work, Gaming, Focus or Night, at the foot of the sidebar. */
export function ModeSwitch() {
  const mode = useStore((s) => s.hub?.mode ?? 'normal')
  const busy = useModes((s) => s.busy)
  const offered = useModesOn()
  const all: PerfMode[] = ['normal', 'work', ...offered.filter((m) => m !== 'work')]
  if (!useHasModes()) return null
  return (
    <div className="@container mb-1">
      <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="group" aria-label="Computer mode" aria-busy={busy}>
        {all.map((m) => {
          const Icon = MODE_ICON[m]
          const on = mode === m
          // Four or more don't fit with their names: the others show only their icon (named for screen readers and on hover).
          const small = all.length > 3 && !on
          return (
            <Tip key={m} label={TITLE[m]}>
              <button
                aria-pressed={on}
                disabled={busy}
                className={`flex min-w-0 items-center justify-center gap-1.5 rounded-[7px] px-0.5 text-meta transition-colors disabled:cursor-progress ${small ? 'w-8 flex-none' : 'flex-1'} ${on ? 'bg-raise-2 font-medium text-chalk' : 'text-fog enabled:hover:text-chalk'}`}
                onClick={() => pickMode(m)}
              >
                <Icon size={13} className={`flex-none ${small ? '' : '@max-[230px]:hidden'} ${on && m !== 'normal' ? 'text-flame' : ''}`} aria-hidden />
                <span className={small ? 'sr-only' : 'truncate'}>{MODE_NAME[m]}</span>
              </button>
            </Tip>
          )
        })}
      </div>
    </div>
  )
}
