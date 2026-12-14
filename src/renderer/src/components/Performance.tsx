import { useEffect, useState } from 'react'
import { Copy, Gamepad2, Gauge, Hammer, ShieldCheck } from 'lucide-react'
import type { PerfItem, PerfMode, PerfState, SystemSpecs } from '@shared/protocol'
import { hub } from '@/lib/client'
import { memText } from '@/lib/groupMemory'
import { changeMode, loadModes, MODE_NAME, pickMode, useHasModes, useModes } from '@/lib/modes'
import { toast, useStore } from '@/lib/store'
import { PauseIdleRow } from './SettingsMore'
import { Row, Section, Switch } from './ui'

const ICON = { normal: Gauge, work: Hammer, game: Gamepad2 }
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
          const Icon = ICON[m]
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

const ABOUT = {
  game: 'Clears the way for a game. It helps most when the processor or memory is what holds a game back, and does little when the graphics card already runs flat out.',
  work: 'For agents that run while you’re away. Lines that gaming mode paused carry on.'
}

function Item({ item, which, busy }: { item: PerfItem; which: 'work' | 'game'; busy: boolean }) {
  return (
    <li className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-[13px] text-chalk">
          {item.label}
          {item.admin && (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-fog">
              <ShieldCheck size={12} aria-hidden /> asks for permission
            </span>
          )}
        </div>
        <p className="mt-0.5 max-w-[460px] text-[12px] leading-relaxed text-fog">{item.hint}</p>
        {item.on && item.note && <p className={`mt-1 text-[12px] ${item.failed ? 'text-danger' : 'text-success'}`}>{item.note}</p>}
      </div>
      <Switch label={item.label} on={item.on} disabled={busy} onChange={(v) => void changeMode({ which, items: { [item.id]: v } })} />
    </li>
  )
}

/** Programs that are open now; the ticked ones close when gaming starts. */
function Apps({ state, busy }: { state: PerfState; busy: boolean }) {
  const [all, setAll] = useState(false)
  if (!state.apps.length) return null
  const shown = all ? state.apps : state.apps.filter((a, i) => i < 6 || a.on)
  const toggle = (id: string, on: boolean): void => void changeMode({ which: 'game', apps: [...state.apps.filter((a) => (a.id === id ? on : a.on)).map((a) => a.id)] })
  return (
    <fieldset className="mt-7" disabled={busy}>
      <legend className="text-[13px] text-chalk">Close these programs</legend>
      <p className="mt-0.5 max-w-[460px] text-[12px] leading-relaxed text-fog">Open now, largest first. The ones you tick close when gaming mode starts and open again afterwards. Any with unsaved work can still ask first.</p>
      <ul className="mt-3 grid gap-x-6 sm:grid-cols-2">
        {shown.map((a) => (
          <li key={a.id}>
            <label className="flex min-h-9 cursor-pointer items-center gap-3 rounded-[8px] px-2 text-[13px] text-chalk hover:bg-raise phone:min-h-11">
              <input type="checkbox" className="h-4 w-4 flex-none accent-[var(--color-flame)]" checked={a.on} onChange={(e) => toggle(a.id, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <span className="flex-none text-[12px] text-fog tabular-nums">{memText(a.mb)}</span>
            </label>
          </li>
        ))}
      </ul>
      {state.apps.length > shown.length && (
        <button type="button" className="btn btn-ghost mt-1" onClick={() => setAll(true)}>
          Show {state.apps.length - shown.length} more
        </button>
      )}
    </fieldset>
  )
}

function Modes() {
  const mode = useStore((s) => s.hub?.mode ?? 'normal')
  const remote = useStore((s) => !s.hub?.local)
  const host = useStore((s) => s.hub?.hostname ?? 'the computer')
  const { state, busy } = useModes()
  const [which, setWhich] = useState<'work' | 'game'>(mode === 'work' ? 'work' : 'game')
  // Again when the mode changes elsewhere (the sidebar, another device).
  useEffect(() => void loadModes(), [mode])
  const on = mode === which
  const items = state?.[which] ?? []
  const asks = items.some((i) => i.admin && i.on)
  return (
    <Section title="Modes" hint="Changes this computer until you switch back, restarts included. Every setting’s old value is kept and put back afterwards. Security, updates, sound and networking are never touched.">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="group" aria-label="Mode to look at">
          {(['game', 'work'] as const).map((m) => {
            const Icon = ICON[m]
            return (
              <button key={m} aria-pressed={which === m} className={`flex items-center gap-2 rounded-[7px] px-3.5 text-[13px] transition-colors ${which === m ? 'bg-raise-2 font-medium text-chalk' : 'text-fog hover:text-chalk'}`} onClick={() => setWhich(m)}>
                <Icon size={14} className={mode === m ? 'text-flame' : ''} aria-hidden />
                {MODE_NAME[m]}
                {mode === m && <span className="text-[12px] font-normal text-success">On</span>}
              </button>
            )
          })}
        </div>
        <button className={`btn ${on ? '' : 'btn-primary'}`} disabled={busy || !state} onClick={() => void changeMode({ mode: on ? 'normal' : which })}>
          {busy ? 'Switching…' : on ? `Turn off ${MODE_NAME[which].toLowerCase()} mode` : `Turn on ${MODE_NAME[which].toLowerCase()} mode`}
        </button>
      </div>
      <p className="mt-3 max-w-[520px] text-[13px] leading-relaxed text-fog" aria-live="polite">
        {busy && asks ? `Waiting for the computer. If it asks for permission, allow it${remote ? ` on ${host}’s own screen` : ''}.` : ABOUT[which]}
      </p>
      {!!state?.left.length && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px] text-danger" role="alert">
          <span>Not put back yet: {state.left.join(', ')}.</span>
          <button className="btn" disabled={busy} onClick={() => void changeMode({ mode })}>
            Try again
          </button>
        </div>
      )}
      {!state ? (
        <div className="mt-6 flex flex-col gap-5" aria-busy="true" aria-label="Reading the modes">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded-[8px] bg-raise motion-reduce:animate-none" />
          ))}
        </div>
      ) : (
        <>
          <ul className="mt-6 flex flex-col gap-5">
            {items.map((i) => (
              <Item key={i.id} item={i} which={which} busy={busy} />
            ))}
          </ul>
          {which === 'game' && <Apps state={state} busy={busy} />}
        </>
      )}
    </Section>
  )
}

const asText = (s: SystemSpecs, host: string): string => [host, ...s.groups.map((g) => `${g.title}\n${g.rows.map((r) => `  ${r.label}: ${r.value}`).join('\n')}`)].join('\n\n')

function Specs() {
  const host = useStore((s) => s.hub?.hostname ?? 'This computer')
  const [specs, setSpecs] = useState<SystemSpecs | null | undefined>(undefined)
  const load = (): void => {
    setSpecs(undefined)
    void hub.specs().then(setSpecs)
  }
  useEffect(load, [])
  return (
    <div className="pb-6">
      <Section title="System specs" hint={`What ${host} is made of, and the settings that matter for games.`}>
        {specs === undefined ? (
          <div className="flex flex-col gap-4" aria-busy="true" aria-label="Reading the specs">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-[8px] bg-raise motion-reduce:animate-none" />
            ))}
          </div>
        ) : specs === null ? (
          <div className="flex items-center gap-3 text-[13px] text-fog">
            The computer didn’t answer.
            <button className="btn" onClick={load}>
              Try again
            </button>
          </div>
        ) : (
          <>
            {specs.tips.length > 0 && (
              <div className="mb-7">
                <h3 className="text-[13px] font-medium text-chalk">Worth a look yourself</h3>
                <ul className="mt-2 flex flex-col gap-3">
                  {specs.tips.map((t) => (
                    <li key={t.title} className="max-w-[560px] text-[13px] leading-relaxed text-fog">
                      <span className="text-chalk">{t.title}.</span> {t.text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-col gap-6">
              {specs.groups.map((g) => (
                <section key={g.title}>
                  <h3 className="mb-1.5 text-[13px] font-medium text-chalk">{g.title}</h3>
                  <dl className="text-[13px] leading-relaxed">
                    {g.rows.map((r, i) => (
                      <div key={`${i}:${r.label}`} className="grid gap-x-5 border-t border-rail py-1.5 sm:grid-cols-[220px_minmax(0,1fr)]">
                        <dt className="text-fog">{r.label}</dt>
                        <dd className="min-w-0 break-words text-chalk">{r.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
            <button
              className="btn mt-6"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(asText(specs, host))
                  .then(() => toast('Copied the specs'))
                  .catch(() => toast('Couldn’t copy the specs', 'error'))
              }
            >
              <Copy size={14} aria-hidden /> Copy specs
            </button>
          </>
        )}
      </Section>
    </div>
  )
}

/** Memory that lines hold, and the two things that give some back. */
function Room() {
  const [busy, setBusy] = useState(false)
  return (
    <Section title="Memory and disk" hint="An agent keeps its memory while it waits for you, often half a gigabyte or more. Pausing gives it back and keeps the conversation.">
      <div className="space-y-5">
        <PauseIdleRow />
        <Row label="Pause idle lines now" hint="Every line with nothing running, except the one you’re looking at.">
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void hub.pauseIdle().then((r) => {
                setBusy(false)
                if (r?.message) toast(r.message)
              })
            }}
          >
            {busy ? 'Pausing…' : 'Pause now'}
          </button>
        </Row>
        <Row label="Clear caches" hint="Frees disk space, not memory. See what agents keep here, and what’s safe to delete.">
          <button className="btn" onClick={() => useStore.setState({ settings: 'privacy' })}>
            Open Privacy
          </button>
        </Row>
      </div>
    </Section>
  )
}

/** Settings → Performance. */
export function PerformanceTab() {
  const modes = useHasModes()
  const can = useStore((s) => (s.hub?.api ?? 1) >= 5)
  const room = useStore((s) => (s.hub?.api ?? 1) >= 7)
  if (!can) return <Section title="Performance" hint="Update Switchboard on that computer to see its specs and use modes."><span /></Section>
  return (
    <>
      {modes && <Modes />}
      {room && <Room />}
      <Specs />
    </>
  )
}
