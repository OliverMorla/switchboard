import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { X } from 'lucide-react'
import type { LinkMode } from '@shared/browser'
import { setBrowser, useBrowser } from '@/lib/browser'
import { hub } from '@/lib/client'
import { setPreferredEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { isShell } from '@/lib/lines'
import { desktop, isDesktop } from '@/lib/platform'
import type { RailGroup } from '@/lib/railGroups'
import { useHasResources } from '@/lib/resources'
import { effectiveFont, setFontSize, setRailView, setUi, useProfiles, useStore, type UiPrefs } from '@/lib/store'
import { setTheme, useThemePref, type ThemePref } from '@/lib/theme'
import { Lamp } from './Lamp'
import { MicPicker } from './MicPicker'
import { WindowsCapRow } from './SettingsLimits'
import { DictateRow, PauseIdleRow, VoiceRow } from './SettingsMore'
import { Row, Switch } from './ui'

const ease = [0.23, 1, 0.32, 1] as const

/** Open the setup guide. `first`: on a new computer, where the agents' installs come after it. */
export const openGuide = (first = false): void => useStore.setState({ settings: null, guide: { first } })

interface Step {
  id: string
  title: string
  hint: string
  body: ReactNode
}

/**
 * A few short steps through the settings people change most. Each choice applies as it's made, so
 * closing it halfway loses nothing; all of it is in Settings too.
 */
export function SetupGuide() {
  const guide = useStore((s) => s.guide)
  return <AnimatePresence>{guide && <Guide first={guide.first} />}</AnimatePresence>
}

function Guide({ first }: { first: boolean }) {
  const local = useStore((s) => !!s.hub?.local)
  const [at, setAt] = useState(0)
  const [dir, setDir] = useState(1)
  const title = useRef<HTMLHeadingElement>(null)
  const steps: Step[] = [
    { id: 'look', title: 'Pick a look', hint: 'For this device only.', body: <Look /> },
    { id: 'defaults', title: 'Choose your defaults', hint: 'What opens when you press New line or Open in editor.', body: <Defaults /> },
    { id: 'sidebar', title: 'Set up the sidebar', hint: 'Show what helps you, hide the rest.', body: <Sidebar /> },
    { id: 'alerts', title: 'Decide when to be told', hint: 'A line can tell you when it needs an answer or has finished.', body: <Alerts /> },
    { id: 'voice', title: 'Pick your microphone', hint: 'For dictating to Switchboard, and for voice mode in agents like Claude Code.', body: <Talk /> },
    // Only the hub's own computer has these.
    ...(local ? [{ id: 'computer', title: 'Share this computer', hint: 'How Switchboard behaves next to everything else you run.', body: <Computer /> }] : [])
  ]
  const step = steps[at]!
  const last = at === steps.length - 1

  const close = (): void => useStore.setState({ guide: null })
  const go = (n: number): void => {
    setDir(n > at ? 1 : -1)
    setAt(n)
  }
  const done = (): void => useStore.setState({ guide: null, settings: first ? 'setup' : null })

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // Each step starts at its heading, for the keyboard and for screen readers.
  useEffect(() => title.current?.focus({ preventScroll: true }), [at])

  return (
    <motion.div
      className="fixed inset-0 z-40 flex items-center justify-center bg-[var(--sb-overlay)] backdrop-blur-[2px] min-[721px]:p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        className="flex h-full max-h-[640px] w-full max-w-[640px] flex-col overflow-hidden rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] phone:max-h-none phone:rounded-none"
        initial={{ opacity: 0, y: 12, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 6, scale: 0.99, transition: { duration: 0.12 } }}
        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="flex flex-none items-center gap-4 px-8 pt-6 phone:px-5">
          <div className="flex flex-1 gap-1.5" aria-hidden>
            {steps.map((s, i) => (
              <span key={s.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-rail-2">
                <motion.span className="block h-full origin-left rounded-full bg-chalk" initial={false} animate={{ scaleX: i <= at ? 1 : 0 }} transition={{ duration: 0.28, ease }} />
              </span>
            ))}
          </div>
          <button className="icon-btn -mr-2" aria-label="Close the setup guide" title="Close. What you picked is kept." onClick={close}>
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <AnimatePresence mode="wait" initial={false} custom={dir}>
            <motion.div
              key={step.id}
              className="px-8 pt-5 pb-8 phone:px-5"
              custom={dir}
              variants={{ from: (d: number) => ({ opacity: 0, x: d * 20 }), here: { opacity: 1, x: 0 }, to: (d: number) => ({ opacity: 0, x: d * -20, transition: { duration: 0.1 } }) }}
              initial="from"
              animate="here"
              exit="to"
              transition={{ duration: 0.22, ease }}
            >
              <h2 ref={title} id="guide-title" tabIndex={-1} className="text-[1.25rem] leading-tight font-semibold tracking-[-0.02em] outline-none">
                <span className="sr-only">
                  Step {at + 1} of {steps.length}:{' '}
                </span>
                {step.title}
              </h2>
              <p className="mt-1.5 text-[0.84375rem] leading-relaxed text-fog">{step.hint}</p>
              <div className="mt-7">{step.body}</div>
            </motion.div>
          </AnimatePresence>
        </div>

        <footer className="flex flex-none items-center gap-2 border-t border-rail px-8 py-4 phone:px-5">
          <span className="flex-1 text-[0.78125rem] text-fog tabular-nums">
            {at + 1} of {steps.length}
          </span>
          {at > 0 && (
            <button className="btn btn-ghost !h-9 !px-4" onClick={() => go(at - 1)}>
              Back
            </button>
          )}
          <button className="btn btn-primary !h-9 min-w-[104px] !px-4" onClick={() => (last ? done() : go(at + 1))}>
            {!last ? 'Next' : first ? 'Set up agents' : 'Done'}
          </button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

// ── Parts ───────────────────────────────────────────────────────────────────

/** A named part of a step. */
function Part({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="mt-7 first:mt-0">
      <div className="text-[0.8125rem] font-medium text-chalk">{label}</div>
      {hint && <p className="mt-0.5 text-[0.75rem] text-fog">{hint}</p>}
      <div className="mt-3">{children}</div>
    </div>
  )
}

function Chips<T extends string>({ label, value, options, onPick }: { label: string; value?: T; options: { id: T; name: string; color?: string }[]; onPick: (id: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={value === o.id} className="chip !h-8 !text-[0.8125rem]" onClick={() => onPick(o.id)}>
          {o.color && value !== o.id && <Lamp color={o.color} size={7} />}
          {o.name}
        </button>
      ))}
    </div>
  )
}

function Toggles({ items }: { items: { k: keyof UiPrefs; label: string; hint: string }[] }) {
  const ui = useStore((s) => s.ui)
  return (
    <div className="space-y-4">
      {items.map((p) => (
        <Row key={p.k} label={p.label} hint={p.hint}>
          <Switch label={p.label} on={ui[p.k]} onChange={(v) => setUi({ [p.k]: v })} />
        </Row>
      ))}
    </div>
  )
}

// ── The steps ───────────────────────────────────────────────────────────────

const LOOKS: { id: ThemePref; name: string }[] = [
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' },
  { id: 'system', name: 'Match my system' }
]

/** A small picture of the app in one theme: sidebar, two lines, a terminal. */
function Mini({ dark, className = '' }: { dark: boolean; className?: string }) {
  const c = dark ? { bg: '#171717', glass: '#0a0a0a', edge: '#2e2e2e', ink: '#d4d4d4', dim: '#525252' } : { bg: '#f5f5f5', glass: '#ffffff', edge: '#e0e0e0', ink: '#404040', dim: '#b5b5b5' }
  const bar = (w: string, color = c.dim): ReactNode => <span className="block h-[4px] rounded-full" style={{ width: w, background: color }} />
  return (
    <span className={`flex h-full w-full gap-2 p-2.5 ${className}`} style={{ background: c.bg }} aria-hidden>
      <span className="flex w-[30%] flex-col gap-[7px] pt-1">
        {bar('55%')}
        {bar('90%', c.ink)}
        {bar('75%')}
        {bar('82%')}
      </span>
      <span className="flex flex-1 flex-col gap-[7px] rounded-[6px] p-2.5" style={{ background: c.glass, boxShadow: `inset 0 0 0 1px ${c.edge}` }}>
        <span className="flex items-center gap-1.5">
          <span className="size-[5px] rounded-full bg-flame" />
          {bar('45%', c.ink)}
        </span>
        {bar('80%')}
        {bar('62%')}
      </span>
    </span>
  )
}

function Look() {
  const pref = useThemePref()
  useStore((s) => s.fontSize)
  const size = effectiveFont()
  return (
    <>
      <div className="grid grid-cols-3 gap-3" role="radiogroup" aria-label="Theme">
        {LOOKS.map((t) => (
          <button key={t.id} role="radio" aria-checked={pref === t.id} className="group text-left outline-none" onClick={() => setTheme(t.id)}>
            <span
              className={`relative block h-[104px] overflow-hidden rounded-[11px] transition-shadow duration-150 group-focus-visible:shadow-[0_0_0_2px_var(--color-panel),0_0_0_4px_var(--color-chalk)] ${
                pref === t.id ? 'shadow-[0_0_0_2px_var(--color-chalk)]' : 'shadow-[0_0_0_1px_var(--color-rail-2)] group-hover:shadow-[0_0_0_1px_var(--color-smoke)]'
              }`}
            >
              <Mini dark={t.id === 'dark'} />
              {t.id === 'system' && <Mini dark className="absolute inset-0 [clip-path:polygon(58%_0,100%_0,100%_100%,42%_100%)]" />}
            </span>
            <span className={`mt-2 block text-[0.8125rem] ${pref === t.id ? 'font-medium text-chalk' : 'text-fog'}`}>{t.name}</span>
          </button>
        ))}
      </div>
      <Part label="Terminal text size">
        <div className="flex items-center gap-4">
          <input
            type="range"
            aria-label="Terminal text size"
            aria-valuetext={`${size} pixels`}
            min={10}
            max={22}
            step={0.5}
            value={size}
            onChange={(e) => setFontSize(+e.target.value)}
            className="h-6 flex-1 accent-[var(--color-chalk)]"
          />
          <span className="w-12 text-right text-[0.8125rem] text-fog tabular-nums">{size} px</span>
        </div>
        {/* As tall as the largest size needs, so nothing below moves. */}
        <div className="mt-3 flex h-[76px] flex-col justify-center overflow-hidden rounded-[11px] bg-screen px-4 font-[family-name:var(--font-term)] leading-[1.4] whitespace-nowrap text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]" style={{ fontSize: size }}>
          <span>
            <span className="text-success">❯</span> fix the login test
          </span>
          <span>
            <span className="text-flame">●</span> Reading src/login.ts
          </span>
        </div>
      </Part>
    </>
  )
}

const LINKS: { id: LinkMode; name: string }[] = [
  { id: 'local', name: 'Dev servers only' },
  { id: 'all', name: 'Every link' },
  { id: 'never', name: 'No links' }
]

function Defaults() {
  const profiles = useProfiles()
  const all = useStore((s) => s.profiles)
  const def = useStore((s) => s.defaultProfileId)
  const local = useStore((s) => !!s.hub?.local)
  const editors = useEditors()
  const editor = usePreferredEditor()
  const mode = useBrowser((s) => s.mode)
  const agents = profiles.filter((p) => !isShell(p))
  return (
    <>
      {local && (
        <Part label="Agent for new lines" hint={agents.length ? undefined : 'None installed yet. You can install them after this guide.'}>
          {agents.length > 0 && <Chips label="Agent for new lines" value={def} options={agents} onPick={(id) => hub.saveProfiles(all, id)} />}
        </Part>
      )}
      <Part label="Code editor" hint={editors.length ? undefined : 'None found on the hub computer. Switchboard lists VS Code, Cursor and others once they’re installed.'}>
        {editors.length > 0 && <Chips label="Code editor" value={editor?.id} options={editors} onPick={setPreferredEditor} />}
      </Part>
      {isDesktop && (
        <Part label="Links that open beside your lines" hint="The others open in your own browser.">
          <Chips label="Links that open beside your lines" value={mode} options={LINKS} onPick={(id) => setBrowser({ mode: id })} />
        </Part>
      )}
    </>
  )
}

const GROUPS: { id: RailGroup; name: string }[] = [
  { id: 'project', name: 'Project' },
  { id: 'status', name: 'Status' },
  { id: 'agent', name: 'Agent' },
  { id: 'none', name: 'No groups' }
]

function Sidebar() {
  const group = useStore((s) => s.railView.group)
  const readings = useHasResources()
  return (
    <>
      <Part label="Group lines by">
        <Chips label="Group lines by" value={group} options={GROUPS} onPick={(id) => setRailView({ group: id })} />
      </Part>
      <Part label="Show">
        <Toggles
          items={[
            ...(readings
              ? ([
                  { k: 'groupMemory', label: 'Memory per group', hint: 'What a group’s lines take. Click it to pause or end them.' },
                  { k: 'resourceHud', label: 'Computer readings', hint: 'Memory, processor, graphics and disk, at the bottom.' }
                ] as const)
              : []),
            { k: 'steps', label: 'What each line is doing', hint: 'Such as “Running npm test”.' },
            { k: 'machines', label: 'Other computers', hint: 'Yours on Tailscale, and what runs on them.' },
            { k: 'motion', label: 'Animations', hint: 'Off makes every change instant.' }
          ]}
        />
      </Part>
    </>
  )
}

function Alerts() {
  const events = useStore((s) => s.hub?.options.telegram?.events)
  const admin = useStore((s) => !!s.me?.admin)
  const set = (k: 'attention' | 'done' | 'limit', v: boolean): void => hub.setOptions({ telegram: { events: { ...events!, [k]: v } } })
  return (
    <>
      <Toggles items={[{ k: 'notifications', label: 'On this device', hint: 'When a line needs you and Switchboard is in the background.' }]} />
      {events && (
        <Part label="Also send to your phone" hint="Once you turn on notifications there, or link Telegram.">
          <div className="space-y-4">
            <Row label="A line needs you">
              <Switch label="A line needs you" on={events.attention} disabled={!admin} onChange={(v) => set('attention', v)} />
            </Row>
            <Row label="A long task finished">
              <Switch label="A long task finished" on={events.done} disabled={!admin} onChange={(v) => set('done', v)} />
            </Row>
            <Row label="An agent ran out of quota">
              <Switch label="An agent ran out of quota" on={events.limit} disabled={!admin} onChange={(v) => set('limit', v)} />
            </Row>
          </div>
        </Part>
      )}
    </>
  )
}

function Talk() {
  return (
    <>
      <MicPicker />
      <div className="mt-7 space-y-4">
        <VoiceRow />
        <DictateRow />
      </div>
    </>
  )
}

function Computer() {
  const o = useStore((s) => s.hub?.options)
  const admin = useStore((s) => !!s.me?.admin)
  const [login, setLogin] = useState<boolean | null>(null)
  useEffect(() => void desktop?.loginItem().then(setLogin), [])
  return (
    <div className="space-y-6">
      {desktop && login !== null && (
        <Row label="Start with the computer" hint="In the background, so your phone can always reach your lines.">
          <Switch label="Start with the computer" on={login} onChange={(v) => void desktop!.loginItem(v).then(setLogin)} />
        </Row>
      )}
      <Row label="Start lines again after a restart" hint="Off: they come back paused and start when you open them. On: they all start again, one at a time.">
        <Switch label="Start lines again after a restart" on={o?.autoResume ?? false} disabled={!admin} onChange={(v) => hub.setOptions({ autoResume: v })} />
      </Row>
      <PauseIdleRow />
      <Row label="Most lines at once" hint="New ones wait until you end or pause one.">
        <select aria-label="Most lines at once" className="field !h-9 !w-[170px]" value={o?.maxLive ?? 0} disabled={!admin} onChange={(e) => hub.setOptions({ maxLive: Number(e.target.value) })}>
          {[0, 4, 6, 8, 12, 16].map((n) => (
            <option key={n} value={n}>
              {n || 'No limit'}
            </option>
          ))}
        </select>
      </Row>
      <WindowsCapRow />
    </div>
  )
}
