import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from './ui/motion'
import {
  ArrowRightLeft,
  AtSign,
  FileKey,
  FilePenLine,
  FolderTree,
  EyeOff,
  Gauge,
  GitBranch,
  KeyRound,
  Lock,
  MessageCircleQuestion,
  OctagonX,
  Pause,
  Play,
  Radio,
  Reply,
  ScreenShare,
  ShieldAlert,
  Square,
  Trash2,
  UserRound,
  X
} from 'lucide-react'
import type { ActivityEntry } from '@shared/protocol'
import { hub } from '@/lib/client'
import { lineSubtitle } from '@/lib/lines'
import { showSession, sortedSessions, useStore } from '@/lib/store'
import { SessionLamp } from './Lamp'
import { UsageSection } from './Usage'

const ease = [0.23, 1, 0.32, 1] as const

const ICON: Record<string, typeof Play> = {
  'line.start': Play,
  'line.end': Square,
  'line.pause': Pause,
  mode: Gauge,
  'line.remove': Trash2,
  handoff: ArrowRightLeft,
  message: AtSign,
  ask: MessageCircleQuestion,
  answer: Reply,
  limit: Gauge,
  'git.switch': GitBranch,
  'git.worktree': FolderTree,
  'file.save': FilePenLine,
  'file.read': FileKey,
  'stop.all': OctagonX,
  'screen.start': ScreenShare,
  'screen.stop': ScreenShare,
  'screen.host': ShieldAlert,
  'signin.failed': ShieldAlert,
  'pair.denied': ShieldAlert,
  'person.add': UserRound,
  'person.remove': UserRound,
  pin: Lock,
  remote: Radio,
  'pairing.reset': KeyRound,
  approval: ShieldAlert,
  budget: Gauge,
  storage: Trash2,
  redact: EyeOff,
  redacted: EyeOff
}
/** Things worth a second look get the flame. */
const LOUD = new Set(['limit', 'budget', 'approval', 'stop.all', 'signin.failed', 'pair.denied', 'screen.start', 'screen.host', 'handoff'])

export const openActivity = (): void => {
  useStore.setState({ activity: [] })
  void hub.activity().then((e) => useStore.getState().activity && useStore.setState({ activity: e ?? [] }))
}

const dayOf = (t: number): string => {
  const d = new Date(t)
  const today = new Date()
  const y = new Date(Date.now() - 86_400_000)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}
const timeOf = (t: number): string => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** Who's working now, what happened, and the kill switch. */
export function Activity() {
  const entries = useStore((s) => s.activity)
  const close = (): void => useStore.setState({ activity: null })
  useEffect(() => {
    if (!entries) return
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [!!entries])

  return (
    <AnimatePresence>
      {entries && (
        <>
          <m.div className="fixed inset-0 z-40 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close} />
          <m.aside
            role="dialog"
            aria-modal="true"
            aria-label="Activity"
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[440px] flex-col bg-panel pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] sm:inset-y-2 sm:right-2 sm:rounded-[14px]"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%', transition: { duration: 0.2, ease } }}
            transition={{ type: 'spring', duration: 0.38, bounce: 0 }}
          >
            <Body entries={entries} close={close} />
          </m.aside>
        </>
      )}
    </AnimatePresence>
  )
}

function Body({ entries, close }: { entries: ActivityEntry[]; close: () => void }) {
  const sessions = useStore((s) => s.sessions)
  const me = useStore((s) => s.me)
  const many = useStore((s) => s.people.length > 1)
  const live = useMemo(() => sortedSessions(sessions).filter((s) => s.state !== 'exited'), [sessions])
  const [arm, setArm] = useState(false)

  const groups = useMemo(() => {
    const out: { day: string; items: ActivityEntry[] }[] = []
    for (const e of entries) {
      const day = dayOf(e.at)
      if (out.at(-1)?.day !== day) out.push({ day, items: [] })
      out.at(-1)!.items.push(e)
    }
    return out
  }, [entries])

  const stop = (everyone: boolean): void => {
    hub.stopAll(everyone)
    setArm(false)
  }

  return (
    <>
      <header className="flex items-center gap-2 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold tracking-[-0.015em]">Activity</h2>
          <p className="text-meta text-smoke">Kept on this computer, in a log that shows if it’s edited.</p>
        </div>
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
      </header>

      <section className="px-5 pb-4">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-meta font-medium text-fog">Running now</span>
          {live.length > 0 && !arm && (
            <button className="btn btn-danger !h-7 !text-meta" onClick={() => setArm(true)}>
              <OctagonX size={13} /> Stop all
            </button>
          )}
        </div>
        <AnimatePresence initial={false}>
          {arm && (
            <m.div
              className="mb-2 overflow-hidden rounded-[10px] bg-danger-soft"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.18, ease }}
            >
              <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                <span className="min-w-0 flex-1 text-ui text-chalk">
                  End {live.length === 1 ? 'this line' : `all ${live.length} lines`}? Agents that support it can resume later.
                </span>
                <button className="btn btn-ghost !h-7" onClick={() => setArm(false)}>
                  Cancel
                </button>
                {me?.admin && many && (
                  <button className="btn !h-7 btn-danger" onClick={() => stop(true)}>
                    Everyone’s
                  </button>
                )}
                <button className="btn !h-7 btn-danger" autoFocus onClick={() => stop(false)}>
                  Stop {me?.admin && many ? 'mine' : 'all'}
                </button>
              </div>
            </m.div>
          )}
        </AnimatePresence>
        {live.length === 0 ? (
          <p className="text-ui text-smoke">Nothing is running.</p>
        ) : (
          <div className="space-y-0.5">
            {live.map((s) => (
              <button key={s.id} className="line-row w-full text-left" onClick={() => (showSession(s.id, useStore.getState().focused), close())}>
                <SessionLamp id={s.id} size={8} />
                <span className="min-w-0">
                  <span className="block truncate text-ui text-chalk">
                    @{s.name} <span className="text-fog">· {s.title}</span>
                  </span>
                  <span className={`block truncate text-meta ${s.state === 'waiting' || s.limit ? 'text-flame' : 'text-smoke'}`}>{lineSubtitle(s)}</span>
                </span>
                {s.git?.branch && (
                  <span className="flex max-w-[110px] items-center gap-1 truncate font-[family-name:var(--font-term)] text-tag text-smoke">
                    <GitBranch size={11} className="flex-none" />
                    <span className="truncate">{s.git.branch}</span>
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </section>

      <UsageSection />

      <div className="mx-5 h-px bg-rail" />

      <section className="min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-5" aria-live="polite">
        {entries.length === 0 ? (
          <p className="pt-2 text-ui text-smoke">Nothing yet. Starting lines, hand-overs, messages and branch switches show up here.</p>
        ) : (
          groups.map((g) => (
            <div key={g.day} className="mb-4">
              <div className="sticky top-0 z-10 bg-panel py-1.5 text-meta font-medium text-fog">{g.day}</div>
              <ol className="relative ml-[7px] border-l border-rail" data-mg="lists">
                <MotionGroup group="lists">
                  {g.items.map((e, i) => {
                    const Icon = ICON[e.kind] ?? Play
                    const loud = LOUD.has(e.kind)
                    return (
                      <m.li
                        key={`${e.at}-${i}`}
                        layout="position"
                        initial={i === 0 ? { opacity: 0, y: -4 } : false}
                        animate={{ opacity: 1, y: 0 }}
                        className="relative flex gap-3 py-1.5 pl-5"
                      >
                        <span className={`absolute top-[9px] -left-[8px] grid h-[15px] w-[15px] place-items-center rounded-full bg-panel ${loud ? 'text-flame' : 'text-smoke'}`}>
                          <Icon size={11} />
                        </span>
                        <span className="min-w-0 flex-1">
                          {e.sessionId && sessions[e.sessionId] ? (
                            <button className="text-left text-ui text-chalk hover:underline" onClick={() => (showSession(e.sessionId!, useStore.getState().focused), close())}>
                              {e.text}
                            </button>
                          ) : (
                            <span className={`text-ui ${e.kind === 'redacted' ? 'text-fog' : 'text-chalk'}`}>{e.text}</span>
                          )}
                          {e.by && <span className="block text-tag text-smoke">by {e.by}</span>}
                        </span>
                        <time className="flex-none pt-px text-tag tabular-nums text-smoke" dateTime={new Date(e.at).toISOString()}>
                          {timeOf(e.at)}
                        </time>
                      </m.li>
                    )
                  })}
                </MotionGroup>
              </ol>
            </div>
          ))
        )}
      </section>
    </>
  )
}
