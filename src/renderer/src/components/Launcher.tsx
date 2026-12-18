import { motion } from 'motion/react'
import type { Profile } from '@shared/protocol'
import { contextName, isShell, kindLabel, openLine, remoteHint } from '@/lib/lines'
import { useProfiles, useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { Lamp } from './Lamp'
import { StartInPicker } from './StartIn'

/** Shown in an empty pane: pick where, then an agent; it starts right here. */
export function Launcher({ pane, compact }: { pane: number; compact?: boolean }) {
  const profiles = useProfiles()
  const defaultId = useStore((s) => s.defaultProfileId)
  const host = useStore((s) => s.hub?.hostname)
  useStore((s) => s.startIn)
  useStore((s) => s.projects)
  const here = contextName(pane)
  const schedules = useStore((s) => s.hub?.schedules?.filter((x) => !x.done && !x.paused).length ?? 0)

  const agents = profiles.filter((p) => !isShell(p))
  const shells = profiles.filter(isShell)
  const grid = `grid gap-2.5 ${compact ? 'mt-4 grid-cols-[repeat(auto-fill,minmax(150px,1fr))]' : 'mt-5 grid-cols-[repeat(auto-fill,minmax(200px,1fr))]'}`
  const jack = (p: Profile): React.ReactNode => {
    const i = profiles.indexOf(p)
    return (
      <motion.button
        key={p.id}
        className="jack"
        aria-label={`Open ${p.name}${here ? ` in ${here}` : ''}`}
        style={{ '--lamp': p.color } as React.CSSProperties}
        onClick={() => void openLine(p.id, { pane })}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.06 + i * 0.035, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="flex items-center justify-between">
          <Lamp color={p.color} size={compact ? 10 : 12} />
          {i < 9 && <Kbd s={{ a: 'profile', n: i + 1 }} />}
        </div>
        <div>
          <div className="flex items-center gap-2 text-[14.5px] font-medium text-chalk">
            {p.name}
            {p.id === defaultId && <span className="label !text-[11px] !text-flame">Default</span>}
          </div>
          <div className="mt-0.5 truncate font-[family-name:var(--font-term)] text-[11.5px] text-smoke">
            {remoteHint(p) || [p.command.replace(/\.exe$/i, ''), ...p.args].join(' ') || kindLabel(p.kind)}
          </div>
        </div>
      </motion.button>
    )
  }

  return (
    <div className="h-full overflow-auto">
      <div className={`mx-auto flex min-h-full max-w-[760px] flex-col justify-center ${compact ? 'px-5 py-6' : 'px-8 py-12'}`}>
        <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}>
          {!compact && host && (
            <div className="label mb-4">
              {profiles.length} lines on {host}
            </div>
          )}
          <h1
            className={`font-semibold tracking-[-0.028em] text-chalk ${compact ? 'text-[20px]' : 'text-[34px] leading-[1.05]'}`}
            style={{ fontStretch: '100%' }}
          >
            Open a line{here ? <span className="text-fog"> in {here}</span> : null}.
          </h1>
          {!compact && (
            <p className="mt-3 max-w-[440px] text-[14px] leading-relaxed text-fog">
              Each line is a live agent terminal. It keeps running when you close it, and you can pick it up from any device on your tailnet.
            </p>
          )}
        </motion.div>

        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.12, duration: 0.4 }} className={compact ? 'mt-4' : 'mt-7'}>
          <StartInPicker limit={compact ? 3 : 4} />
        </motion.div>

        <div className={grid}>{agents.map(jack)}</div>
        {shells.length > 0 && (
          <>
            <h2 className={`text-[13px] font-medium text-fog ${compact ? 'mt-5' : 'mt-8'}`}>Terminals</h2>
            <div className={`${grid} !mt-2.5`}>
              {shells.map(jack)}
            </div>
          </>
        )}

        {!compact && (
          <button className="mt-5 self-start text-[13px] text-fog underline-offset-4 hover:text-chalk hover:underline" onClick={() => useStore.setState({ settings: 'schedules' })}>
            {schedules ? `${schedules} scheduled line${schedules === 1 ? '' : 's'} · Schedule one…` : 'Schedule a line for later…'}
          </button>
        )}
      </div>
    </div>
  )
}
