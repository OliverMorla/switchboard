import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, ArrowUp, Check, Copy, ExternalLink, FolderOpen, Plus, RefreshCw, Send, Star, Trash2, X } from 'lucide-react'
import { BASE_KINDS, kindMeta, LAMP_SWATCHES } from '@shared/kinds'
import type { AgentKind, Profile, Project, ProjectRoot, ProjectWhere, SharedPort, TailscaleFix } from '@shared/protocol'
import { AboutTab, AgentsTab, ConnectedNow, PeopleTab, ScreenDevices, DictateRow, ScreenshotKeyRow, SummonRow, VoiceRow } from './SettingsMore'
import { SigninAccess } from './SigninAccess'
import { Field, Row, Section, Switch, ThemePicker } from './ui'
import { SetupTab } from './Setup'
import { QrPopover } from './Qr'
import { InterfaceTab, NotifyTab } from './SettingsPrefs'
import { hub } from '@/lib/client'
import { parsePairLink, resolveTarget, savedHubs, saveHubs, setActiveHubId, type HubTarget } from '@/lib/hubs'
import { openLink } from '@/lib/browser'
import { ago, desktop, isDesktop, openOutside } from '@/lib/platform'
import { useProjectList } from '@/lib/lines'
import { setPreferredEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { effectiveFont, setFontSize, toast, useStore, type SettingsTab } from '@/lib/store'
import { useCanWsl } from '@/lib/wsl'
import { WslPanel } from './WslTools'
import { Kbd } from './Kbd'
import { LimitsTab, ResearchTab } from './SettingsLimits'
import { PerformanceTab } from './Performance'
import { VoiceTab } from './SettingsVoice'
import { PrivacyTab } from './SettingsPrivacy'
import { Lamp } from './Lamp'
import { FindProjects } from './FindProjects'
import { SchedulesTab } from './Schedules'

// Stable empty list for a selector (a fresh [] each time re-renders forever).
const NO_PORTS: SharedPort[] = []

const TABS: { id: SettingsTab; label: string; desktopOnly?: boolean; localOnly?: boolean }[] = [
  { id: 'setup', label: 'Setup', localOnly: true },
  { id: 'lines', label: 'Lines', localOnly: true },
  { id: 'projects', label: 'Projects', localOnly: true },
  { id: 'schedules', label: 'Schedules' },
  { id: 'agents', label: 'Agents' },
  { id: 'people', label: 'Profiles' },
  { id: 'devices', label: 'Devices' },
  { id: 'notify', label: 'Notifications' },
  { id: 'voice', label: 'Voice' },
  { id: 'limits', label: 'Limits' },
  { id: 'performance', label: 'Performance' },
  { id: 'research', label: 'Research' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'terminal', label: 'Appearance' },
  { id: 'interface', label: 'Interface' },
  { id: 'hubs', label: 'Other hubs', desktopOnly: true },
  { id: 'about', label: 'About' }
]

/** On a phone the tabs are one scrolling row. */
const intoView = (el: HTMLElement | null): void => el?.scrollIntoView({ block: 'nearest', inline: 'center' })

export function Settings() {
  const tab = useStore((s) => s.settings)
  const local = useStore((s) => !!s.hub?.local)
  const close = (): void => useStore.setState({ settings: null })
  const tabs = TABS.filter((t) => (!t.desktopOnly || isDesktop) && (!t.localOnly || local))
  const active = tabs.some((t) => t.id === tab) ? tab : tabs[0]?.id

  useEffect(() => {
    if (!tab) return
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [tab])

  return (
    <AnimatePresence>
      {tab && (
        <motion.div
          className="fixed inset-0 z-40 flex items-center justify-center bg-[var(--sb-overlay)] backdrop-blur-[2px] min-[721px]:p-8 split:!p-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.14 } }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
            className="settings flex h-full max-h-[680px] w-full max-w-[920px] flex-col overflow-hidden rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] sm:flex-row"
            initial={{ opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.99, transition: { duration: 0.12 } }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          >
            <nav className="flex flex-none gap-1 overflow-x-auto border-b border-rail p-3 sm:w-[196px] sm:flex-col sm:border-r sm:border-b-0 sm:p-4">
              <div className="mb-3 hidden px-2 pt-1 text-[0.75rem] font-medium text-smoke sm:block">Settings</div>
              {tabs.map((t) => (
                <button
                  key={t.id}
                  ref={active === t.id ? intoView : undefined}
                  aria-current={active === t.id ? 'page' : undefined}
                  className={`h-8 flex-none rounded-[8px] px-3 text-left text-[0.8125rem] transition-colors ${active === t.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:bg-raise hover:text-chalk'}`}
                  onClick={() => useStore.setState({ settings: t.id })}
                >
                  {t.label}
                </button>
              ))}
            </nav>
            <div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto">
              <button className="icon-btn absolute top-3 right-3 z-10" onClick={close} aria-label="Close settings">
                <X size={16} />
              </button>
              {active === 'setup' && <SetupTab />}
              {active === 'notify' && <NotifyTab />}
              {active === 'voice' && <VoiceTab />}
              {active === 'limits' && <LimitsTab />}
              {active === 'performance' && <PerformanceTab />}
              {active === 'research' && <ResearchTab />}
              {active === 'privacy' && <PrivacyTab />}
              {active === 'interface' && <InterfaceTab />}
              {active === 'lines' && <LinesTab />}
              {active === 'projects' && <ProjectsTab />}
              {active === 'devices' && <DevicesTab />}
              {active === 'terminal' && <TerminalTab />}
              {active === 'hubs' && <HubsTab />}
              {active === 'people' && <PeopleTab />}
              {active === 'agents' && <AgentsTab />}
              {active === 'about' && <AboutTab />}
              {active === 'schedules' && <SchedulesTab />}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}




// ── Lines ───────────────────────────────────────────────────────────────────

const toEnvText = (env?: Record<string, string>): string =>
  Object.entries(env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
const fromEnvText = (t: string): Record<string, string> | undefined => {
  const out: Record<string, string> = {}
  for (const line of t.split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return Object.keys(out).length ? out : undefined
}
const splitArgs = (s: string): string[] => (s.match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/^"|"$/g, ''))
const joinArgs = (a: string[]): string => a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')

function LinesTab() {
  const saved = useStore((s) => s.profiles)
  const savedDefault = useStore((s) => s.defaultProfileId)
  const agents = useStore((s) => s.agents)
  const [draft, setDraft] = useState<Profile[]>(saved)
  const [def, setDef] = useState(savedDefault)
  const [sel, setSel] = useState(saved[0]?.id ?? '')
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved) || def !== savedDefault, [draft, saved, def, savedDefault])

  useEffect(() => {
    if (!dirty) {
      setDraft(saved)
      setDef(savedDefault)
    }
    // Adopt hub changes (e.g. a rescan) while nothing is being edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, savedDefault])

  const p = draft.find((x) => x.id === sel) ?? draft[0]
  const patch = (u: Partial<Profile>): void => setDraft((d) => d.map((x) => (x.id === p?.id ? { ...x, ...u } : x)))
  const move = (dir: -1 | 1): void =>
    setDraft((d) => {
      const i = d.findIndex((x) => x.id === p?.id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= d.length) return d
      const n = [...d]
      ;[n[i], n[j]] = [n[j]!, n[i]!]
      return n
    })
  const add = (): void => {
    const id = `line-${Date.now().toString(36)}`
    setDraft((d) => [...d, { id, name: 'New line', kind: 'custom', command: '', args: [], color: BASE_KINDS.custom!.color, enabled: true, agentKeys: true }])
    setSel(id)
  }
  const remove = (): void => {
    setDraft((d) => d.filter((x) => x.id !== p?.id))
    setSel(draft[0]?.id ?? '')
  }
  const save = (): void => {
    const bad = draft.find((x) => !x.command.trim())
    if (bad) return toast(`"${bad.name}" needs a command.`, 'error')
    hub.saveProfiles(draft, def)
    toast('Lines saved')
  }

  return (
    <Section
      title="Lines"
      hint={
        <>
          Each line opens one agent or shell. Its place in the list sets its shortcut (<Kbd s={{ a: 'profile', n: 1 }} className="align-[-3px]" /> is the first).
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[230px_1fr]">
        <div>
          <div className="rounded-[11px] bg-screen p-1 shadow-[inset_0_0_0_1px_var(--color-rail)]">
            {draft.map((x, i) => (
              <button
                key={x.id}
                onClick={() => setSel(x.id)}
                className={`flex h-9 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[0.8125rem] ${x.id === p?.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:bg-raise'}`}
              >
                <Lamp color={x.color} state={x.enabled ? 'idle' : 'exited'} size={8} />
                <span className="flex-1 truncate">{x.name}</span>
                {x.id === def && <Star size={12} className="fill-flame text-flame" />}
                <span className="text-[0.65625rem] tabular-nums text-smoke">{i < 9 ? i + 1 : ''}</span>
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <button className="btn btn-ghost !h-8 flex-1" onClick={add}>
              <Plus size={14} /> Add line
            </button>
            <button className="btn btn-ghost !h-8" title="Look for newly installed agents" onClick={() => hub.rescan()}>
              <RefreshCw size={14} /> Scan
            </button>
          </div>
        </div>

        {p ? (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <input className="field" value={p.name} onChange={(e) => patch({ name: e.target.value })} />
              </Field>
              <Field label="Agent">
                <select className="field" value={p.kind} onChange={(e) => patch({ kind: e.target.value as AgentKind, agentKeys: kindMeta(e.target.value, agents).agent })}>
                  {[...agents.map((a) => [a.id, a.name] as const), ...Object.entries(BASE_KINDS).map(([k, m]) => [k, m.label] as const)].map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-[1fr_1.3fr]">
              <Field label="Command">
                <input className="field mono" value={p.command} placeholder="claude" onChange={(e) => patch({ command: e.target.value })} />
              </Field>
              <Field label="Arguments">
                <input className="field mono" value={joinArgs(p.args)} placeholder="--continue" onChange={(e) => patch({ args: splitArgs(e.target.value) })} />
              </Field>
            </div>
            <Field label="Start in" hint="Folder the line opens in. Leave empty for your home folder.">
              <div className="flex gap-2">
                <input className="field mono" value={p.cwd ?? ''} placeholder="~" onChange={(e) => patch({ cwd: e.target.value || undefined })} />
                {desktop && (
                  <button
                    className="btn flex-none"
                    onClick={async () => {
                      const d = await desktop!.pickFolder(p.cwd)
                      if (d) patch({ cwd: d })
                    }}
                  >
                    Browse
                  </button>
                )}
              </div>
            </Field>
            <Field label="Environment" hint="One KEY=value per line. For a second account of your own, point the agent at another config folder. Keep secrets in your OS keychain, not here.">
              <textarea
                className="field mono"
                rows={3}
                defaultValue={toEnvText(p.env)}
                key={p.id}
                placeholder="CLAUDE_CONFIG_DIR=~/.claude-work"
                onChange={(e) => patch({ env: fromEnvText(e.target.value) })}
              />
            </Field>
            <Field label="Lamp">
              <div className="flex flex-wrap gap-2">
                {LAMP_SWATCHES.map((c) => (
                  <button
                    key={c}
                    aria-label={`Colour ${c}`}
                    onClick={() => patch({ color: c })}
                    className={`grid h-8 w-8 place-items-center rounded-[8px] ${p.color === c ? 'bg-raise-2 shadow-[inset_0_0_0_1px_var(--color-rail-2)]' : 'hover:bg-raise'}`}
                  >
                    <Lamp color={c} state={p.color === c ? 'working' : 'idle'} level={1} size={11} />
                  </button>
                ))}
              </div>
            </Field>
            <div className="space-y-3 rounded-[11px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
              <Row label="Show this line" hint="Hidden lines don't appear in the launcher or shortcuts.">
                <Switch on={p.enabled} onChange={(v) => patch({ enabled: v })} />
              </Row>
              <Row label="Shift+Enter adds a new line" hint="Sends the newline key agent TUIs expect. Turn off for plain shells.">
                <Switch on={!!p.agentKeys} onChange={(v) => patch({ agentKeys: v })} />
              </Row>
              <Row label="Default line" hint="Opens with New line and in empty panes.">
                <Switch on={def === p.id} onChange={(v) => v && setDef(p.id)} />
              </Row>
            </div>
            <div className="flex items-center gap-1.5 pt-1">
              <button className="btn btn-ghost !h-8" onClick={() => move(-1)} title="Move up">
                <ArrowUp size={14} />
              </button>
              <button className="btn btn-ghost !h-8" onClick={() => move(1)} title="Move down">
                <ArrowDown size={14} />
              </button>
              <button className="btn btn-ghost btn-danger !h-8" onClick={remove}>
                <Trash2 size={14} /> Delete line
              </button>
            </div>
          </div>
        ) : (
          <p className="text-fog">No lines yet. Add one, or scan for installed agents.</p>
        )}
      </div>

      <AnimatePresence>
        {dirty && (
          <motion.div
            className="sticky bottom-0 -mx-6 mt-6 flex items-center gap-3 border-t border-rail bg-panel/95 px-6 py-3 backdrop-blur sm:-mx-8 sm:px-8"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
          >
            <span className="flex-1 text-[0.78125rem] text-fog">Unsaved changes</span>
            <button
              className="btn btn-ghost"
              onClick={() => {
                setDraft(saved)
                setDef(savedDefault)
              }}
            >
              Discard
            </button>
            <button className="btn btn-primary" onClick={save}>
              Save lines
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </Section>
  )
}


// ── Projects ────────────────────────────────────────────────────────────────

const NO_ROOTS: ProjectRoot[] = []
const NO_MISSING: ProjectRoot[] = []

/** Projects found under a root, matched on the display path (`~/projects/x` under `~/projects`). */
function underRoot(p: Project, r: ProjectRoot, caseless: boolean): boolean {
  if (p.where !== r.where) return false
  const norm = (x: string): string => {
    const v = x.replace(/\\/g, '/').replace(/\/+$/, '')
    return caseless && p.where === 'local' ? v.toLowerCase() : v
  }
  const root = norm(r.path)
  const under = (x: string): boolean => x === root || x.startsWith(root + '/')
  // A folder added on its own that is itself a project counts as that one project.
  return under(norm(p.display)) || under(norm(p.path))
}

function ProjectsTab() {
  const roots = useStore((s) => s.projects?.roots ?? NO_ROOTS)
  const missing = useStore((s) => s.projects?.missing ?? NO_MISSING)
  const wslError = useStore((s) => s.projects?.wslError)
  const scanning = useStore((s) => !!s.projects?.scanning)
  const scannedAt = useStore((s) => s.projects?.scannedAt ?? 0)
  const platform = useStore((s) => s.hub?.platform)
  const home = useStore((s) => s.hub?.homeDir)
  const projects = useProjectList()
  const hasWsl = platform === 'win32'
  const canWsl = useCanWsl()
  const caseless = platform === 'win32' || platform === 'darwin'
  const editors = useEditors()
  const editor = usePreferredEditor()
  const [where, setWhere] = useState<ProjectWhere>(hasWsl ? 'wsl' : 'local')
  const [path, setPath] = useState('')

  const save = (next: ProjectRoot[]): void => hub.saveProjectRoots(next)
  const add = (): void => {
    const p = path.trim()
    if (!p) return
    if (where === 'wsl' && !p.startsWith('/') && !p.startsWith('~')) return toast('Use a Linux path for WSL, like ~/projects.', 'error')
    if (roots.some((r) => r.where === where && r.path === p)) return toast('That folder is already on the list.', 'error')
    save([...roots, { where, path: p }])
    setPath('')
  }
  const browse = async (): Promise<void> => {
    const dir = await desktop?.pickFolder(home)
    if (!dir) return
    setWhere('local')
    setPath(home && dir.toLowerCase().startsWith(home.toLowerCase()) ? `~${dir.slice(home.length).replace(/\\/g, '/')}` : dir)
  }
  const whereLabel = (w: ProjectWhere): string => (w === 'wsl' ? 'WSL' : platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows' : 'Local')
  const scanned = scannedAt ? (ago(scannedAt) === 'now' ? ' · scanned just now' : ` · scanned ${ago(scannedAt)} ago`) : ''

  return (
    <Section
      title="Projects"
      hint="Folders that hold your projects: each folder inside becomes a project you can open a line in. A folder that is itself a project (it has .git, package.json, Cargo.toml…) is added as that one project. Switchboard only reads names, git branches and frameworks. Agents can do this too: sb projects add <folder>."
    >
      {wslError && (
        <div role="status" className="mb-4 space-y-2 rounded-[11px] bg-raise/60 px-4 py-3 text-[0.8125rem] leading-relaxed text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]">
          <p className="font-medium text-chalk">WSL isn’t answering</p>
          <p>Projects in WSL are shown as they were the last time it did, and new lines can’t start there.</p>
          {canWsl ? (
            <p>To fix it, restart WSL. Lines running in it stop; agents keep their conversation and come back paused.</p>
          ) : (
            <p>
              To fix it, restart the computer, or run <code className="font-[family-name:var(--font-term)] text-[0.78125rem] text-chalk">wsl --shutdown</code> in PowerShell. Both stop every line running in WSL; resume them
              afterwards. Then press Rescan.
            </p>
          )}
          <p className="break-words text-[0.78125rem] text-smoke">WSL said: {wslError}</p>
          {canWsl && <WslPanel broken />}
        </div>
      )}
      <div className="space-y-2">
        {roots.length === 0 && !scanning && <p className="text-[0.8125rem] text-smoke">No folders yet. Add one below.</p>}
        {roots.map((r) => {
          const gone = missing.some((m) => m.where === r.where && m.path === r.path)
          const n = projects.filter((p) => underRoot(p, r, caseless)).length
          return (
            <div key={`${r.where}:${r.path}`} className="flex items-center gap-3 rounded-[11px] bg-raise/60 px-4 py-2.5 shadow-[inset_0_0_0_1px_var(--color-rail)]">
              <span className="tag w-[58px] flex-none justify-center">{whereLabel(r.where)}</span>
              <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-term)] text-[0.78125rem] text-chalk">{r.path}</span>
              <span className={`text-[0.75rem] ${gone ? 'text-flame' : 'text-smoke'}`}>
                {gone ? 'Not found' : scanning && !n ? 'Scanning…' : `${n} project${n === 1 ? '' : 's'}`}
              </span>
              <button className="icon-btn" title="Stop scanning this folder" onClick={() => save(roots.filter((x) => x !== r))}>
                <Trash2 size={14} />
              </button>
            </div>
          )
        })}
      </div>

      <div className={`mt-5 grid gap-3 sm:items-end ${hasWsl ? 'sm:grid-cols-[150px_1fr_auto]' : 'sm:grid-cols-[1fr_auto]'}`}>
        {hasWsl && (
          <div>
            <span className="mb-1.5 block text-[0.78125rem] font-medium text-fog">Lives in</span>
            <div className="flex h-9 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label="Lives in">
              {(['wsl', 'local'] as const).map((w) => (
                <button
                  key={w}
                  role="radio"
                  aria-checked={where === w}
                  className={`flex-1 rounded-[7px] text-[0.78125rem] transition-colors ${where === w ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
                  onClick={() => setWhere(w)}
                >
                  {whereLabel(w)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <span className="mb-1.5 block text-[0.78125rem] font-medium text-fog">Folder</span>
          <div className="flex gap-2">
            <input
              className="field mono flex-1"
              value={path}
              aria-label="Folder"
              placeholder={where === 'wsl' ? '~/projects' : '~/Projects'}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
            {where === 'local' && desktop && (
              <button className="btn" onClick={() => void browse()}>
                <FolderOpen size={14} />
                Browse
              </button>
            )}
          </div>
        </div>
        <button className="btn btn-primary" disabled={!path.trim()} onClick={add}>
          <Plus size={14} />
          Add folder
        </button>
      </div>

      <div className="mt-8">
        <div className="mb-1 text-[0.8125rem] font-medium text-chalk">Find projects on this computer</div>
        <p className="mb-3 max-w-[560px] text-[0.75rem] leading-relaxed text-smoke">For projects scattered across folders and drives. Pick the ones you want; nothing is added until you say so.</p>
        <FindProjects />
      </div>

      {canWsl && !wslError && <WslPanel />}

      {editors.length > 0 && (
        <div className="mt-7">
          <div className="mb-3 text-[0.78125rem] font-medium text-fog">Code editor</div>
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Code editor">
            {editors.map((e) => (
              <button key={e.id} role="radio" aria-checked={editor?.id === e.id} className="chip" onClick={() => setPreferredEditor(e.id)}>
                {e.name}
              </button>
            ))}
            <span className="ml-2 flex items-center gap-2 text-[0.75rem] text-smoke">
              <Kbd s={{ a: 'editor' }} /> opens the current project
            </span>
          </div>
        </div>
      )}

      <div className="mt-6 flex items-center gap-3 border-t border-rail pt-4 text-[0.78125rem] text-smoke">
        <span className="flex-1">{scanning ? 'Scanning…' : `${projects.length} project${projects.length === 1 ? '' : 's'}${scanned}`}</span>
        <button className="btn !h-8" disabled={scanning} onClick={() => hub.scanProjects()}>
          <RefreshCw size={14} className={scanning ? 'animate-spin' : ''} />
          Rescan
        </button>
      </div>
    </Section>
  )
}

// ── Devices ─────────────────────────────────────────────────────────────────

function DevicesTab() {
  const info = useStore((s) => s.hub)
  const [copied, setCopied] = useState(false)
  if (!info) return null
  const r = info.remote

  if (!info.local) {
    return (
      <Section title="Devices" hint={`You're connected to ${info.hostname} over your tailnet. Remote access is managed on that machine.`}>
        <Row label="Notifications" hint="Alerts on this device and in Telegram.">
          <button className="btn" onClick={() => useStore.setState({ settings: 'notify' })}>
            Open
          </button>
        </Row>
        {info.ports.length > 0 && <SharedPorts />}
      </Section>
    )
  }

  const copy = async (): Promise<void> => {
    if (!r.pairUrl) return
    await navigator.clipboard.writeText(r.pairUrl)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <Section
      title="Devices"
      hint="Reach this machine's lines from your phone, laptop or Mac. Each device pairs once: with the code below, or your PIN on Tailscale."
    >
      <div className="space-y-3 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        <Row label={r.mode === 'lan' ? 'Reachable on this network' : 'Reachable on your tailnet'} hint={r.busy ? 'Setting up…' : r.enabled ? r.url : 'Only this computer can see these lines.'}>
          <Switch on={r.enabled || !!r.busy} disabled={r.busy} onChange={(v) => hub.setRemote(v, r.mode)} />
        </Row>
        <div className="flex gap-1.5 pt-1">
          {(['serve', 'direct', 'lan'] as const).map((m) => (
            <button
              key={m}
              disabled={r.busy}
              onClick={() => hub.setRemote(r.enabled, m)}
              className={`flex-1 rounded-[9px] px-3 py-2 text-left text-[0.78125rem] transition-colors ${r.mode === m ? 'bg-raise-2 text-chalk shadow-[inset_0_0_0_1px_var(--color-rail-2)]' : 'text-fog hover:bg-raise'}`}
            >
              <div className="font-medium">{MODES[m].label}</div>
              <div className="text-[0.71875rem] text-smoke">{MODES[m].hint}</div>
            </button>
          ))}
        </div>
      </div>

      {r.mode === 'lan' && r.enabled && (
        <p className="mt-3 rounded-[11px] bg-raise/60 px-4 py-3 text-[0.78125rem] leading-relaxed text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]">
          Use this on networks you trust, like your home Wi-Fi: the connection isn’t encrypted, so anyone who can watch this network’s traffic could read it. Pair with the code below (PINs work over Tailscale only). Notifications, the microphone and installing to the Home Screen need Tailscale HTTPS. If the phone can’t connect, allow Switchboard through this computer’s firewall on private networks.
        </p>
      )}

      <PairPin />

      {r.error && (
        <div className="mt-4 flex items-start gap-3 rounded-[11px] bg-danger-soft px-4 py-3 text-[0.8125rem] text-danger shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-danger)_30%,transparent)]">
          <span className="flex-1">{r.error}</span>
          {r.fix && <TailscaleFixButton fix={r.fix} />}
          {r.actionUrl && (
            <button className="btn !h-7 flex-none" onClick={() => openOutside(r.actionUrl!)}>
              Open Tailscale <ExternalLink size={13} />
            </button>
          )}
        </div>
      )}

      <AnimatePresence>
        {r.enabled && r.qrSvg && (
          <motion.div
            className="mt-5 grid gap-6 sm:grid-cols-[184px_1fr]"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="rounded-[14px] bg-white p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]" dangerouslySetInnerHTML={{ __html: r.qrSvg }} />
            <div className="space-y-4 text-[0.8125rem]">
              <div>
                <div className="font-medium text-chalk">Pair a phone</div>
                <p className="mt-1 text-fog">Scan with the camera, then Share → Add to Home Screen for a full-screen app.</p>
              </div>
              <div>
                <div className="font-medium text-chalk">Pair a computer</div>
                <p className="mt-1 text-fog">Open the link in a browser, or paste it into Switchboard on that machine under Other hubs.</p>
                <div className="mt-2 flex gap-2">
                  <code className="field mono flex items-center truncate !text-[0.71875rem] text-fog">{r.url}/#pair=••••••</code>
                  <button className="btn flex-none" onClick={copy}>
                    {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
              </div>
              {info.options.telegram.linked && (
                <div>
                  <div className="font-medium text-chalk">Send it to your phone</div>
                  <p className="mt-1 text-fog">A link for Telegram that works once, for 10 minutes. Or send /pair to the bot.</p>
                  <button className="btn mt-2" onClick={() => void hub.pairInviteTelegram().then((d) => d?.message && toast(d.message))}>
                    <Send size={14} /> Send to Telegram
                  </button>
                </div>
              )}
              <button className="text-[0.75rem] text-smoke hover:text-fog" onClick={() => hub.resetPairing()}>
                Reset pairing (signs out every other device)
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {!!info.devices?.length && <ConnectedNow devices={info.devices} />}
      {desktop && <ScreenDevices />}
      {desktop && <SigninAccess />}
      {r.enabled && <SharedPorts />}

      {r.tailnet && r.tailnet.peers.length > 0 && (
        <div className="mt-7">
          <div className="label mb-2">On your tailnet</div>
          <div className="flex flex-wrap gap-2">
            {r.tailnet.peers.map((p) => (
              <span key={p.name} className="flex items-center gap-2 rounded-full bg-raise px-3 py-1 text-[0.75rem] text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: p.online ? 'var(--color-success)' : 'var(--color-smoke)' }} />
                {p.name}
                <span className="text-smoke">{p.os}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </Section>
  )
}

/** A PIN devices on your Tailscale account type to pair, instead of scanning the code. */
function PairPin() {
  const on = useStore((s) => !!s.hub?.pairPin)
  const [editing, setEditing] = useState(false)
  const [pin, setPin] = useState('')
  const valid = /^\d{6,12}$/.test(pin)
  const save = (): void => {
    if (!valid) return
    hub.setPairPin(pin)
    setPin('')
    setEditing(false)
  }
  return (
    <div className="mt-4 space-y-3 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <Row
        label="Sign in with a PIN"
        hint={
          on
            ? 'On. A phone or computer signed in to your Tailscale account opens this computer’s address and types the PIN. Others can’t try.'
            : 'Devices on your Tailscale account type a PIN instead of scanning the code, like Chrome Remote Desktop.'
        }
      >
        {on ? (
          <div className="flex gap-1">
            <button className="btn btn-ghost" onClick={() => setEditing((v) => !v)}>
              Change
            </button>
            <button className="btn btn-ghost" onClick={() => (hub.setPairPin(null), setEditing(false))}>
              Turn off
            </button>
          </div>
        ) : (
          !editing && (
            <button className="btn" onClick={() => setEditing(true)}>
              Set a PIN
            </button>
          )
        )}
      </Row>
      {editing && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <label htmlFor="pair-pin-new" className="sr-only">
            New PIN, 6 to 12 digits
          </label>
          <input
            id="pair-pin-new"
            className="field mono !w-44 tracking-[0.25em]"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={12}
            placeholder="6–12 digits"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" className="btn btn-primary" disabled={!valid}>
            Save PIN
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => (setEditing(false), setPin(''))}>
            Cancel
          </button>
          <p className="w-full text-[0.75rem] text-smoke">Five wrong tries lock it for a while, and every wrong try notifies you.</p>
        </form>
      )}
    </div>
  )
}

/** Dev servers published on the tailnet: open them from any device. */
function SharedPorts() {
  const ports = useStore((s) => s.hub?.ports ?? NO_PORTS)
  const manage = useStore((s) => !!s.hub?.local && !!s.me?.admin)
  const [port, setPort] = useState('')
  return (
    <div className="mt-6">
      <div className="mb-1 text-[0.8125rem] font-medium text-chalk">Shared ports</div>
      <p className="mb-3 text-[0.75rem] text-smoke">Local web servers (a dev server on :5173…) reachable from your other devices, on your tailnet only.</p>
      <div className="space-y-2">
        {ports.map((p) => (
          <div key={p.port} className="flex items-center gap-3 rounded-[11px] px-4 py-2.5 shadow-[inset_0_0_0_1px_var(--color-rail)]">
            <span className="font-[family-name:var(--font-term)] text-[0.78125rem] text-chalk">:{p.port}</span>
            <button className="min-w-0 flex-1 truncate text-left text-[0.78125rem] text-flame hover:underline" onClick={() => openLink(p.url)}>
              {p.url}
            </button>
            {p.url.startsWith('https://') && <QrPopover url={p.url} title={`:${p.port} on your tailnet`} hint="Scan with your phone to open it there." />}
            {manage && (
              <button className="btn btn-ghost !h-8" onClick={() => void hub.sharePort(p.port, false)}>
                Stop
              </button>
            )}
          </div>
        ))}
      </div>
      {manage && (
        <div className="mt-2 flex gap-2">
          <input className="field mono !w-32" inputMode="numeric" placeholder="5173" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} />
          <button
            className="btn"
            disabled={!port}
            onClick={() =>
              void hub.sharePort(Number(port), true).then((r) => {
                if (r?.message) toast(r.message)
                setPort('')
              })
            }
          >
            Share port
          </button>
        </div>
      )}
    </div>
  )
}

// ── Terminal ────────────────────────────────────────────────────────────────

function TerminalTab() {
  useStore((s) => s.fontSize)
  const size = effectiveFont()
  return (
    <Section title="Appearance" hint="Applies to this device only.">
      <div className="space-y-5">
        <Row label="Theme" hint="System follows your computer’s light or dark setting.">
          <ThemePicker />
        </Row>
        <Row label="Terminal text size" hint={`${size}px`}>
          <div className="flex items-center gap-1.5">
            <button className="btn !w-9 !px-0" onClick={() => setFontSize(size - 0.5)}>
              −
            </button>
            <input type="range" min={10} max={22} step={0.5} value={size} onChange={(e) => setFontSize(+e.target.value)} className="w-40 accent-[var(--color-flame)]" />
            <button className="btn !w-9 !px-0" onClick={() => setFontSize(size + 0.5)}>
              +
            </button>
          </div>
        </Row>
        <div className="rounded-[11px] bg-screen px-5 py-4 font-[family-name:var(--font-term)] text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]" style={{ fontSize: size }}>
          <span className="text-success">❯</span> claude <span className="text-smoke">--continue</span>
          <br />
          <span className="text-flame">●</span> Reading src/main/hub/session.ts
        </div>
        <VoiceRow />
        <DictateRow />
        <SummonRow />
        <ScreenshotKeyRow />
        <div>
          <div className="mb-3 text-[0.78125rem] font-medium text-fog">Shortcuts</div>
          <div className="grid gap-x-8 gap-y-2.5 text-[0.8125rem] text-fog sm:grid-cols-2">
            {(
              [
                ['New line', { a: 'new' }],
                ['New general chat (no project)', { a: 'general' }],
                ['Research a question', { a: 'research' }],
                ['Line 1–9 from your list', { a: 'profile', n: 1 }],
                ['Jump to open line 1–9', { a: 'goto', n: 1 }],
                ['Command palette', { a: 'palette' }],
                ['Open a project', { a: 'projects' }],
                ['Open in your editor', { a: 'editor' }],
                ['Search history', { a: 'history' }],
                ['Switch branch or worktree', { a: 'branch' }],
                ['Split pane', { a: 'split' }],
                ['Close pane', { a: 'closePane' }],
                ['Next line', { a: 'next' }],
                ['Settings', { a: 'settings' }]
              ] as const
            ).map(([l, s]) => (
              <div key={l} className="flex items-center justify-between gap-3">
                <span>{l}</span>
                <Kbd s={s} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Section>
  )
}

/** The one step that gets Tailscale ready: install it, sign in, or turn it on. */
function TailscaleFixButton({ fix }: { fix: TailscaleFix }) {
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    setBusy(true)
    try {
      if (fix === 'install') {
        const d = await hub.setupRun('basic', 'tailscale', { where: 'local' })
        if (d) toast('Installing Tailscale in a new line. Turn access on again when it’s done.')
        return
      }
      const d = await hub.tailscaleFix(fix)
      if (d?.id) openOutside(d.id)
      if (d?.message) toast(d.message)
    } finally {
      setBusy(false)
    }
  }
  const label = fix === 'install' ? 'Install Tailscale' : fix === 'login' ? 'Sign in to Tailscale' : 'Turn on Tailscale'
  return (
    <button className="btn !h-7 flex-none" disabled={busy} aria-busy={busy} onClick={() => void run()}>
      {busy ? 'Working…' : label}
    </button>
  )
}

// ── Other hubs ──────────────────────────────────────────────────────────────

function HubsTab() {
  const [list, setList] = useState<HubTarget[]>(savedHubs)
  const [link, setLink] = useState('')
  const [name, setName] = useState('')
  const parsed = parsePairLink(link)

  const add = (): void => {
    if (!parsed) return toast('That isn’t a pairing link. Copy it from Devices on the other machine.', 'error')
    const h: HubTarget = { id: `hub-${Date.now().toString(36)}`, name: name.trim() || parsed.host, url: parsed.url, token: parsed.token }
    const next = [...list, h]
    saveHubs(next)
    setList(next)
    setLink('')
    setName('')
    toast(`Added ${h.name}`)
  }
  const connect = async (id: string): Promise<void> => {
    setActiveHubId(id)
    const t = await resolveTarget()
    if (t) hub.connect(t)
    useStore.setState({ settings: null })
  }

  return (
    <Section title="Other hubs" hint="Drive another machine's lines from this window, for example the PC's agents from your Mac. Switch hubs from the name at the top left.">
      <div className="space-y-2">
        <HubRow name="This computer" sub="Local hub" onConnect={() => void connect('local')} />
        {list.map((h) => (
          <HubRow
            key={h.id}
            name={h.name}
            sub={h.url.replace(/^wss?:\/\//, '').replace(/\/ws$/, '')}
            onConnect={() => void connect(h.id)}
            onRemove={() => {
              const next = list.filter((x) => x.id !== h.id)
              saveHubs(next)
              setList(next)
            }}
          />
        ))}
      </div>
      <div className="mt-6 grid gap-3 sm:grid-cols-[1fr_160px_auto] sm:items-end">
        <Field label="Pairing link">
          <input className="field mono" value={link} placeholder="https://pc.your-tailnet.ts.net:7317/#pair=…" onChange={(e) => setLink(e.target.value)} />
        </Field>
        <Field label="Name">
          <input className="field" value={name} placeholder={parsed?.host ?? 'Studio'} onChange={(e) => setName(e.target.value)} />
        </Field>
        <button className="btn btn-primary" disabled={!link} onClick={add}>
          Add hub
        </button>
      </div>
    </Section>
  )
}

function HubRow({ name, sub, onConnect, onRemove }: { name: string; sub: string; onConnect: () => void; onRemove?: () => void }) {
  const active = useStore((s) => s.hubName === name)
  return (
    <div className="flex items-center gap-3 rounded-[11px] bg-raise/60 px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <Lamp color={active ? 'var(--color-success)' : 'var(--color-smoke)'} state={active ? 'working' : 'idle'} level={0.4} size={8} />
      <div className="min-w-0 flex-1">
        <div className="text-[0.8125rem] text-chalk">{name}</div>
        <div className="truncate font-[family-name:var(--font-term)] text-[0.71875rem] text-smoke">{sub}</div>
      </div>
      {onRemove && (
        <button className="icon-btn" title="Forget hub" onClick={onRemove}>
          <Trash2 size={14} />
        </button>
      )}
      <button className="btn !h-8" disabled={active} onClick={onConnect}>
        {active ? 'Connected' : 'Connect'}
      </button>
    </div>
  )
}

/** The ways other devices can reach this hub (Settings → Devices). */
const MODES: Record<'serve' | 'direct' | 'lan', { label: string; hint: string }> = {
  serve: { label: 'Tailscale HTTPS', hint: 'Recommended. Secure link, installable on iPhone.' },
  direct: { label: 'Tailnet address', hint: 'Plain HTTP on the 100.x address.' },
  lan: { label: 'Local network', hint: 'No Tailscale. Plain HTTP, for networks you trust.' }
}
