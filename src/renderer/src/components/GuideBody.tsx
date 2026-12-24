import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { ArrowRight, Check, ListChecks, X } from 'lucide-react'
import type { LinkMode } from '@shared/browser'
import type { SetupState } from '@shared/protocol'
import { setBrowser, useBrowser } from '@/lib/browser'
import { chromeState } from '@/lib/guide'
import { hub } from '@/lib/client'
import { setPreferredEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { isShell } from '@/lib/lines'
import { isDesktop } from '@/lib/platform'
import type { RailGroup } from '@/lib/railGroups'
import { useHasResources } from '@/lib/resources'
import { effectiveFont, setFontSize, setRailView, useProfiles, useStore, type SettingsTab } from '@/lib/store'
import { setTheme, useThemePref, type ThemePref } from '@/lib/theme'
import { ChromeSetup } from './ChromeSetup'
import { FindProjects } from './FindProjects'
import { Lamp } from './Lamp'
import { MicPicker } from './MicPicker'
import { AutoResumeRow, DesktopControlRow, MaxLiveRow, NotifyRow, PeerOpenRow, ReachableRow, StartAtLoginRow } from './SettingRows'
import { WindowsCapRow } from './SettingsLimits'
import { DictateRow, PauseIdleRow, VoiceRow } from './SettingsMore'
import { AnimationsRow } from './SettingsMotion'
import { EventRows, UiPrefRow } from './SettingsPrefs'
import { Group } from './ui'
import { Tip } from './ui/tooltip'

const ease = [0.23, 1, 0.32, 1] as const

/**
 * The setup guide's steps (SetupGuide.tsx draws the window and loads this when it first opens).
 * Each step shows the settings people change most, as the same rows Settings draws (SettingRows
 * and the tabs' exported rows), so a change here is a change there. Choices apply as they're made:
 * skip any step, close any time, come back later.
 */

interface Step {
  id: string
  title: string
  hint: string
  /** Where all of it is in Settings. */
  tab: SettingsTab
  tabName: string
  /** Where it stands now, in a word or two, for the list of steps. */
  state?: string
  done?: boolean
  body: ReactNode
}

const THEME_NAME: Record<ThemePref, string> = { light: 'Light', dark: 'Dark', system: 'Matches system' }
const GROUP_NAME: Record<RailGroup, string> = { project: 'By project', status: 'By status', agent: 'By agent', none: 'No groups' }
const VOICE_NAME: Record<string, string> = { AltRight: 'Right Alt to talk', ControlRight: 'Right Ctrl to talk', off: 'Talk key off' }

function useSteps(): Step[] {
  const local = useStore((s) => !!s.hub?.local)
  const pref = useThemePref()
  const profiles = useStore((s) => s.profiles)
  const def = useStore((s) => s.defaultProfileId)
  const roots = useStore((s) => s.projects?.roots.length ?? 0)
  const group = useStore((s) => s.railView.group)
  const notify = useStore((s) => s.ui.notifications)
  const voiceKey = useStore((s) => s.voiceKey)
  const browser = useStore((s) => s.hub?.browser)
  const remote = useStore((s) => s.hub?.remote)
  const peerOpen = useStore((s) => !!s.hub?.options.peerOpen)
  const screen = useStore((s) => !!s.hub?.options.desktopControl)
  const chrome = chromeState(browser)
  const peers = remote?.tailnet?.peers.length ?? 0
  return [
    { id: 'look', title: 'Pick a look', hint: 'Theme, text size and motion, for this device.', tab: 'terminal', tabName: 'Appearance', state: THEME_NAME[pref], body: <Look /> },
    {
      id: 'agents',
      title: 'Choose your agents',
      hint: 'The agent new lines start with, and where files and links open.',
      tab: 'setup',
      tabName: 'Setup',
      state: profiles.find((p) => p.id === def)?.name,
      body: <Agents />
    },
    ...(local ? [{ id: 'projects', title: 'Add your projects', hint: 'The folders Switchboard opens lines in.', tab: 'projects' as const, tabName: 'Projects', state: roots ? `${roots} ${roots === 1 ? 'folder' : 'folders'}` : 'None yet', done: roots > 0, body: <Projects /> }] : []),
    { id: 'sidebar', title: 'Set up the sidebar', hint: 'Show what helps you, hide the rest.', tab: 'interface', tabName: 'Interface', state: GROUP_NAME[group], body: <Sidebar /> },
    { id: 'alerts', title: 'Choose notifications', hint: 'A line can tell you when it needs an answer or has finished.', tab: 'notify', tabName: 'Notifications', state: notify ? 'On' : 'Off', body: <Alerts /> },
    { id: 'voice', title: 'Talk to your lines', hint: 'Your microphone, and the keys for talking to agents and dictating.', tab: 'voice', tabName: 'Voice', state: VOICE_NAME[voiceKey], body: <Talk /> },
    ...(local
      ? [
          { id: 'chrome', title: 'Let agents use Chrome', hint: 'Switchboard’s extension lets agents work in the Chrome you’re signed in to, in a tab group of their own.', tab: 'setup' as const, tabName: 'Setup', state: chrome.label, done: chrome.done && !chrome.due, body: <ChromeSetup /> },
          { id: 'phone', title: 'Connect your phone', hint: 'Use your lines from your phone, over Tailscale.', tab: 'devices' as const, tabName: 'Devices', state: remote?.enabled ? 'On' : 'Off', done: !!remote?.enabled, body: <Phone /> },
          { id: 'computers', title: 'Work across computers', hint: 'Your other computers signed in to Tailscale with your account.', tab: 'devices' as const, tabName: 'Devices', state: peerOpen ? 'Can start lines here' : peers ? `${peers} on Tailscale` : 'Not set up', body: <Computers /> },
          { id: 'computer', title: 'Share this computer', hint: 'How Switchboard behaves next to everything else you run, and what agents may do on it.', tab: 'setup' as const, tabName: 'Setup', state: screen ? 'Agents use the screen' : undefined, body: <Computer /> }
        ]
      : [])
  ]
}

export default function GuideBody({ first, at: start, only, onClose }: { first: boolean; at?: string; only?: boolean; onClose: () => void }) {
  const all = useSteps()
  const steps = only ? all.filter((s) => s.id === start).slice(0, 1) : all
  const [at, setAt] = useState(() => Math.max(0, steps.findIndex((s) => s.id === start)))
  const [dir, setDir] = useState(1)
  const [list, setList] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  const i = Math.min(at, steps.length - 1)
  const step = steps[i]
  const last = i === steps.length - 1

  const go = (n: number): void => {
    setDir(n > i ? 1 : -1)
    setAt(n)
    setList(false)
  }
  const done = (): void => useStore.setState({ guide: null, settings: first ? 'setup' : null })
  const toSettings = (tab: SettingsTab): void => useStore.setState({ guide: null, settings: tab })
  // Each step starts at its heading, for the keyboard and for screen readers.
  useEffect(() => title.current?.focus({ preventScroll: true }), [i, list])
  // The agent scan is fresh each time the guide opens.
  useEffect(() => () => void (scanned = null), [])

  if (!step) return <Empty onClose={onClose} />

  const nav = (
    <ol className="flex flex-col gap-0.5">
      {steps.map((s, n) => (
        <li key={s.id}>
          <button
            aria-current={n === i ? 'step' : undefined}
            className={`group flex min-h-11 w-full items-center gap-3 rounded-[9px] px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-chalk ${n === i ? 'bg-raise-2 shadow-[inset_0_0_0_1px_var(--color-rail-2)]' : 'hover:bg-raise'}`}
            onClick={() => go(n)}
          >
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-ui ${n === i ? 'font-medium text-chalk' : 'text-chalk'}`}>{s.title}</span>
              {s.state && <span className="block truncate text-meta text-fog">{s.state}</span>}
            </span>
            {s.done && <Check size={14} className="flex-none text-success" aria-label="Set up" />}
          </button>
        </li>
      ))}
    </ol>
  )

  return (
    <div className="flex h-full min-h-0">
      {!only && (
        <nav aria-label="Setup steps" className="flex w-[248px] flex-none flex-col overflow-y-auto border-r border-rail px-3 py-6 phone:hidden">
          <div className="px-3 pb-3 text-meta font-medium text-fog">Setup</div>
          {nav}
        </nav>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[60px] flex-none items-center gap-3 px-8 phone:px-5">
          {!only && (
            <>
              {/* .btn sets display itself, so the wrapper is what hides it beside the list. */}
              <span className="hidden phone:block">
                <button className="btn btn-ghost !h-9 !px-3" aria-expanded={list} onClick={() => setList((v) => !v)}>
                  <ListChecks size={15} aria-hidden /> Steps
                </button>
              </span>
              <span className="flex-1 text-meta text-fog tabular-nums">
                Step {i + 1} of {steps.length}
              </span>
            </>
          )}
          {only && <span className="flex-1" />}
          <Tip label="Close. What you picked is kept.">
            <button className="icon-btn -mr-2" aria-label="Close setup guide" onClick={onClose}>
              <X size={16} />
            </button>
          </Tip>
        </div>

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          {list ? (
            <div className="px-5 pb-8">
              <h2 ref={title} id="guide-title" tabIndex={-1} className="px-3 pb-3 text-h2 font-semibold tracking-[-0.01em] text-chalk outline-none">
                Setup steps
              </h2>
              {nav}
            </div>
          ) : (
            <AnimatePresence mode="wait" initial={false} custom={dir}>
              <m.div
                key={step.id}
                className="px-8 pt-1 pb-10 phone:px-5"
                custom={dir}
                variants={{ from: (d: number) => ({ opacity: 0, x: d * 16 }), here: { opacity: 1, x: 0 }, to: (d: number) => ({ opacity: 0, x: d * -16, transition: { duration: 0.1 } }) }}
                initial="from"
                animate="here"
                exit="to"
                transition={{ duration: 0.22, ease }}
              >
                <h2 ref={title} id="guide-title" tabIndex={-1} className="text-h1 leading-tight font-semibold tracking-[-0.02em] text-balance text-chalk outline-none">
                  {!only && (
                    <span className="sr-only">
                      Step {i + 1} of {steps.length}:{' '}
                    </span>
                  )}
                  {step.title}
                </h2>
                <p className="mt-2 max-w-[62ch] text-body leading-relaxed text-pretty text-fog">{step.hint}</p>
                <div className="mt-8">{step.body}</div>
                <button
                  className="mt-10 inline-flex min-h-6 items-center gap-1.5 rounded-[6px] text-ui text-fog underline-offset-4 transition-colors hover:text-chalk hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chalk"
                  onClick={() => toSettings(step.tab)}
                >
                  Everything else in Settings → {step.tabName} <ArrowRight size={13} aria-hidden />
                </button>
              </m.div>
            </AnimatePresence>
          )}
        </div>

        <footer className="flex h-[68px] flex-none items-center gap-2 border-t border-rail px-8 phone:px-5">
          <span className="flex-1" />
          {!only && i > 0 && (
            <button className="btn btn-ghost !h-9 !px-4" onClick={() => go(i - 1)}>
              Back
            </button>
          )}
          {!only && !last && (
            <button className="btn btn-ghost !h-9 !px-4" onClick={() => go(i + 1)}>
              Skip
            </button>
          )}
          <button className="btn btn-primary !h-9 min-w-[104px] !px-4" onClick={() => (only || last ? done() : go(i + 1))}>
            {only || !last ? (only ? 'Done' : 'Next') : first ? 'Set up agents' : 'Done'}
          </button>
        </footer>
      </div>
    </div>
  )
}

function Empty({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <h2 id="guide-title" className="text-h2 font-semibold text-chalk">
        Nothing to set up here
      </h2>
      <p className="max-w-[44ch] text-body text-fog">This step is only on the computer Switchboard runs on. Open Switchboard there and run setup again.</p>
      <button className="btn" onClick={onClose}>
        Close
      </button>
    </div>
  )
}

// ── Parts ───────────────────────────────────────────────────────────────────

/** A named part of a step. `rec`: what most people pick, said plainly. */
function Part({ label, hint, rec, children }: { label?: string; hint?: string; rec?: string; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      {label && <h3 className="text-body font-medium text-chalk">{label}</h3>}
      {hint && <p className="mt-1 max-w-[62ch] text-meta leading-relaxed text-pretty text-fog">{hint}</p>}
      {rec && <Rec>{rec}</Rec>}
      <div className={label || hint || rec ? 'mt-4' : ''}>{children}</div>
    </section>
  )
}

function Rec({ children }: { children: ReactNode }) {
  return (
    <p className="mt-1.5 flex items-center gap-2 text-meta text-fog">
      <span aria-hidden className="size-1.5 flex-none rounded-full bg-flame" />
      <span>
        <span className="font-medium text-chalk">Recommended:</span> {children}
      </span>
    </p>
  )
}

function Chips<T extends string>({ label, value, options, onPick }: { label: string; value?: T; options: { id: T; name: string; color?: string; rec?: boolean }[]; onPick: (id: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={value === o.id} className="chip !h-9 !px-3.5 !text-ui" onClick={() => onPick(o.id)}>
          {o.color && value !== o.id && <Lamp color={o.color} size={7} />}
          {o.name}
          {o.rec && <span className="text-meta text-fog"> · Recommended</span>}
        </button>
      ))}
    </div>
  )
}

// ── The steps ───────────────────────────────────────────────────────────────

const LOOKS: { id: ThemePref; name: string }[] = [
  { id: 'system', name: 'Match my system' },
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' }
]

/** A small picture of the app in one theme: sidebar, two lines, a terminal. */
function Mini({ dark, className = '' }: { dark: boolean; className?: string }) {
  const c = dark
    ? { bg: 'var(--color-neutral-900)', glass: 'var(--color-neutral-950)', edge: 'var(--color-neutral-800)', ink: 'var(--color-neutral-300)', dim: 'var(--color-neutral-600)' }
    : { bg: 'var(--color-neutral-100)', glass: 'var(--color-white)', edge: 'var(--color-neutral-200)', ink: 'var(--color-neutral-700)', dim: 'var(--color-neutral-400)' }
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
      <Part rec="Match my system, so it follows the time of day.">
        <div className="grid grid-cols-3 gap-3 phone:gap-2" role="radiogroup" aria-label="Theme">
          {LOOKS.map((t) => (
            <button key={t.id} role="radio" aria-checked={pref === t.id} className="group min-w-0 text-left outline-none" onClick={() => setTheme(t.id)}>
              <span
                className={`relative block h-[96px] overflow-hidden rounded-[11px] transition-shadow duration-150 group-focus-visible:shadow-[0_0_0_2px_var(--color-panel),0_0_0_4px_var(--color-chalk)] ${
                  pref === t.id ? 'shadow-[0_0_0_2px_var(--color-chalk)]' : 'shadow-[0_0_0_1px_var(--color-rail-2)] group-hover:shadow-[0_0_0_1px_var(--color-smoke)]'
                }`}
              >
                <Mini dark={t.id === 'dark'} />
                {t.id === 'system' && <Mini dark className="absolute inset-0 [clip-path:polygon(58%_0,100%_0,100%_100%,42%_100%)]" />}
              </span>
              <span className={`mt-2 block text-ui wrap-break-word ${pref === t.id ? 'font-medium text-chalk' : 'text-fog'}`}>{t.name}</span>
            </button>
          ))}
        </div>
      </Part>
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
            className="h-6 min-w-0 flex-1 accent-[var(--color-chalk)]"
          />
          <span className="w-12 text-right text-ui text-fog tabular-nums">{size} px</span>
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
      <Part>
        <Group>
          <AnimationsRow />
        </Group>
      </Part>
    </>
  )
}

const LINKS: { id: LinkMode; name: string; rec?: boolean }[] = [
  { id: 'local', name: 'Dev servers only', rec: true },
  { id: 'all', name: 'Every link' },
  { id: 'never', name: 'No links' }
]

/** The agent scan (Settings → Setup's): run once per open of the guide, when this step first shows. */
let scanned: Promise<SetupState | null> | null = null

function Agents() {
  const profiles = useProfiles()
  const all = useStore((s) => s.profiles)
  const def = useStore((s) => s.defaultProfileId)
  const local = useStore((s) => !!s.hub?.local)
  const admin = useStore((s) => !!s.me?.admin)
  const editors = useEditors()
  const editor = usePreferredEditor()
  const mode = useBrowser((s) => s.mode)
  const agents = profiles.filter((p) => !isShell(p))
  const [st, setSt] = useState<SetupState | null>(null)
  useEffect(() => {
    if (!local || !admin) return
    let live = true
    scanned ??= hub.setup()
    void scanned.then((r) => live && setSt(r))
    return () => {
      live = false
    }
  }, [local, admin])
  const installed = st?.agents.filter((a) => a.local || a.wsl) ?? []
  const missing = st?.agents.filter((a) => !a.local && !a.wsl) ?? []
  return (
    <>
      {local && (
        <Part label="Agent for new lines" hint={agents.length ? 'New line starts it. You can pick another for any line.' : 'None installed yet. Install one in Settings → Setup.'}>
          {agents.length > 0 && <Chips label="Agent for new lines" value={def} options={agents} onPick={(id) => hub.saveProfiles(all, id)} />}
        </Part>
      )}
      {local && admin && (
        <Part label="Installed">
          <div aria-live="polite" className="min-h-[52px]">
            {!st ? (
              <div className="flex flex-wrap gap-2" aria-label="Looking for installed agents">
                {[96, 120, 84, 104].map((w) => (
                  <span key={w} className="h-8 rounded-full bg-raise" style={{ width: w }} />
                ))}
              </div>
            ) : (
              <>
                <ul className="flex flex-wrap gap-2">
                  {installed.map((a) => (
                    <li key={a.id} className="flex h-8 items-center gap-2 rounded-full bg-raise px-3 text-ui text-chalk shadow-[inset_0_0_0_1px_var(--color-rail)]">
                      <Lamp color={a.color} size={7} /> {a.name}
                    </li>
                  ))}
                  {!installed.length && <li className="text-ui text-fog">No agents found on this computer yet.</li>}
                </ul>
                {missing.length > 0 && (
                  <p className="mt-3 text-meta text-fog">
                    Not installed: {new Intl.ListFormat(undefined, { type: 'conjunction' }).format(missing.map((a) => a.name))}.{' '}
                    <button className="text-chalk underline-offset-4 hover:underline" onClick={() => useStore.setState({ guide: null, settings: 'setup' })}>
                      Install one
                    </button>
                  </p>
                )}
              </>
            )}
          </div>
        </Part>
      )}
      <Part label="Code editor" hint={editors.length ? 'Open in editor uses it.' : 'None found on the hub’s computer. Install VS Code, Cursor or another editor.'}>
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

function Projects() {
  const roots = useStore((s) => s.projects?.roots)
  return (
    <>
      {!!roots?.length && (
        <Part label="Folders Switchboard looks in">
          <ul className="flex flex-col gap-1.5">
            {roots.map((r) => (
              <li key={`${r.where}:${r.path}`} className="min-w-0 font-[family-name:var(--font-term)] text-meta break-all text-chalk">
                {r.path}
                {r.where === 'wsl' ? <span className="font-sans text-fog"> · WSL</span> : null}
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Part label="Find projects on this computer" hint="Pick the ones you want. Nothing is added until you say so.">
        <FindProjects />
      </Part>
    </>
  )
}

const GROUPS: { id: RailGroup; name: string; rec?: boolean }[] = [
  { id: 'project', name: 'Project', rec: true },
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
        <Group>
          {readings && <UiPrefRow k="groupMemory" />}
          {readings && <UiPrefRow k="resourceHud" />}
          <UiPrefRow k="steps" />
          <UiPrefRow k="machines" />
        </Group>
      </Part>
    </>
  )
}

function Alerts() {
  const events = useStore((s) => !!s.hub?.options.telegram?.events)
  return (
    <>
      <Part rec="On, so a line that needs you doesn’t wait unseen.">
        <Group>
          <NotifyRow />
        </Group>
      </Part>
      {events && (
        <Part label="Also send to your phone" hint="Once you turn on notifications there, or link Telegram.">
          <Group>
            <EventRows />
          </Group>
        </Part>
      )}
    </>
  )
}

function Talk() {
  return (
    <>
      <MicPicker />
      <Part>
        <Group>
          <VoiceRow />
          <DictateRow />
        </Group>
      </Part>
    </>
  )
}

function Phone() {
  const r = useStore((s) => s.hub?.remote)
  return (
    <>
      <Part rec="On your tailnet, the private network Tailscale makes. Only your own devices can reach it.">
        <Group>
          <ReachableRow />
        </Group>
      </Part>
      {r?.error && (
        <p className="mt-4 rounded-[11px] bg-danger-soft px-4 py-3 text-ui text-danger" role="alert">
          {r.error} Settings → Devices has the fix.
        </p>
      )}
      <div aria-live="polite">
        {r?.enabled && r.qrSvg ? (
          <div className="mt-8 grid grid-cols-1 items-center gap-6 sm:grid-cols-[168px_minmax(0,1fr)]">
            <div className="w-[168px] rounded-[14px] bg-white p-3.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="img" aria-label="Pairing code for your phone" dangerouslySetInnerHTML={{ __html: r.qrSvg }} />
            <div className="text-ui leading-relaxed text-fog">
              <div className="text-body font-medium text-chalk">Scan it with your phone’s camera</div>
              <p className="mt-1 max-w-[44ch]">Then Share → Add to Home Screen, so it opens full screen like an app.</p>
            </div>
          </div>
        ) : r?.busy ? (
          <div className="mt-8 h-[168px] w-[168px] rounded-[14px] bg-raise" aria-label="Setting up" />
        ) : null}
      </div>
    </>
  )
}

function Computers() {
  const peers = useStore((s) => s.hub?.remote.tailnet?.peers)
  return (
    <>
      <Part
        label={peers?.length ? `On your tailnet: ${peers.length} ${peers.length === 1 ? 'device' : 'devices'}` : 'Tailscale isn’t set up here'}
        hint={peers?.length ? undefined : 'Install it and sign in from Settings → Setup, then turn on Reachable in the phone step.'}
      >
        {!!peers?.length && (
          <ul className="flex flex-wrap gap-2">
            {peers.map((p) => (
              <li key={p.name} className="flex h-8 items-center gap-2 rounded-full bg-raise px-3 text-meta text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: p.online ? 'var(--color-success)' : 'var(--color-smoke)' }} />
                <span className="text-chalk">{p.name}</span>
                <span>{p.online ? 'online' : 'offline'}</span>
              </li>
            ))}
          </ul>
        )}
      </Part>
      <Part>
        <Group>
          <UiPrefRow k="machines" />
          <PeerOpenRow />
        </Group>
      </Part>
    </>
  )
}

function Computer() {
  return (
    <>
      <Part rec="Start when you sign in, so your phone can always reach your lines.">
        <Group>
          <StartAtLoginRow />
          <AutoResumeRow />
          <PauseIdleRow />
          <MaxLiveRow />
          <WindowsCapRow />
        </Group>
      </Part>
      <Part label="What agents may do here">
        <Group>
          <DesktopControlRow />
        </Group>
      </Part>
    </>
  )
}
