import { create } from 'zustand'
import { kindMeta } from '@shared/kinds'
import { isPhone } from './phone'
import { applyMotion, MOTION_DEFAULTS } from './motion'
import { showLines } from './view'
import { cleanRailView, railOrder, railSections, type RailSection, type RailView } from './railGroups'
import type { Openable } from '@shared/openables'
import type { DropItem, SendJob, ClipFile, PushDevice, AgentDef, ApprovalInfo, HubInfo, PasskeyOptions, PersonInfo, Profile, ProjectsState, DiscoveryState, SessionInfo, ActivityEntry, ScreenDisplay, PadSupport, PasskeyPrompt, ProtectedWindow, UsageInfo, ResourceInfo } from '@shared/protocol'

export type ConnState = 'connecting' | 'open' | 'offline' | 'unpaired'
export type SettingsTab = 'setup' | 'lines' | 'projects' | 'people' | 'agents' | 'devices' | 'notify' | 'voice' | 'limits' | 'performance' | 'research' | 'privacy' | 'terminal' | 'interface' | 'motion' | 'hubs' | 'about' | 'schedules'
export type PaletteMode = 'all' | 'projects' | 'mention' | 'continue' | 'research'
export type VoiceKey = 'AltRight' | 'ControlRight' | 'off'

/** Where the launcher starts new lines when no line is focused. */
export type StartIn = { kind: 'default' } | { kind: 'general' } | { kind: 'project'; id: string } | { kind: 'folder'; path: string }

export interface Toast {
  id: number
  text: string
  tone?: 'info' | 'error'
  action?: { label: string; run: () => void }
}

interface State {
  conn: ConnState
  hubId: string
  hubName: string
  hub: HubInfo | null
  people: PersonInfo[]
  me: PersonInfo | null
  /** Agent catalog from the hub's agents.yaml. */
  agents: AgentDef[]
  profiles: Profile[]
  defaultProfileId: string
  sessions: Record<string, SessionInfo>
  /** Risky steps waiting for your yes or no. */
  approvals: ApprovalInfo[]
  /** Usage of each of your sign-ins. */
  usage: UsageInfo[]
  /** How busy the hub's computer is, while something on screen shows it (lib/resources.ts). */
  resources: ResourceInfo | null
  levels: Record<string, number>
  panes: (string | null)[]
  focused: number
  palette: PaletteMode | null
  /** The keyboard shortcuts sheet is open. */
  help: boolean
  settings: SettingsTab | null
  /** The setup guide is open; `first` on a new computer; `at`: the step it opens on; `only`: that one step on its own (Install Chrome extension). */
  guide: { first: boolean; at?: string; only?: boolean } | null
  projects: ProjectsState | null
  /** The search for projects on the hub computer (Settings → Projects, Setup). */
  discovery: DiscoveryState | null
  startIn: StartIn
  /** null = automatic (smaller on phones). */
  fontSize: number | null
  windowFocused: boolean
  /** Nobody can see the window: it's minimised, or wholly behind another one. */
  windowHidden: boolean
  toasts: Toast[]
  /** History search: open with this query. */
  history: string | null
  /** Which half of the history panel: past agent chats, or what lines printed. */
  historyTab: 'chats' | 'output'
  /** The line whose branch & worktree picker is open. */
  branchPicker: string | null
  /** The line whose opened lines are listed. */
  childrenOf: string | null
  /** The line whose chat is about to be deleted for good, as it was: deleting takes the line too. */
  deleteChatOf: SessionInfo | null
  /** The window with lines that left the list. */
  removedOpen: boolean
  /** The Inbox: what your devices sent each other (hub API 14); null until the hub says. */
  drops: DropItem[] | null
  dropsOpen: boolean
  /** Files on their way to your other devices (hub API 17). */
  sends: SendJob[]
  /** "Send to…" is open: with files picked here, Inbox items, and maybe the device already chosen. */
  sendTo: { files?: File[]; dropIds?: string[]; to?: string } | null
  /** When this device last looked at the Inbox: newer arrivals from elsewhere count as new. */
  dropsSeenAt: number
  /** Lines picked in the sidebar to act on together, and the one a range starts from. */
  picked: string[]
  pickFrom: string | null
  /** Activity timeline: null while closed. */
  activity: ActivityEntry[] | null
  /** Screenshot viewer: a line's gallery, opened on one shot. */
  shots: { sessionId: string; shotId?: string } | null
  /** Image or video from a line's output, shown in Switchboard's own viewer. */
  preview: { sessionId: string; item: Openable } | null
  /** Your devices that get notifications while Switchboard is closed. */
  pushDevices: PushDevice[] | null
  /** Lines whose Files and links panel is open. */
  filesOpen: Record<string, boolean>
  /** Remote screen viewer state. */
  screen: {
    open: boolean
    viewing: boolean
    control: boolean
    error?: string
    displays?: ScreenDisplay[]
    display?: string
    /** Streaming peer-to-peer (else JPEG pictures over the hub). */
    rtc?: boolean
    /** The computer is sending its sound. */
    audio?: boolean
    pads?: PadSupport
    /** A lock screen, sign-in screen or admin prompt is up: the sign-in page shows it instead. */
    secure?: boolean
    /** The window in front is out of remote input's reach (Windows' passkey dialog, an admin app). */
    guarded?: ProtectedWindow
    /** Pages in paired Chrome profiles waiting on a passkey prompt, newest first: they can be cancelled. */
    passkeys?: PasskeyPrompt[]
    /** Switchboard Host can close the window in front (Windows' passkey or sign-in dialog). */
    dismiss?: boolean
    /** What was last copied on the computer: text, or files to download. */
    clip?: { text?: string; files?: ClipFile[]; at: number }
    /** The connection dropped (the phone slept, say) and the screen is being asked for again. */
    resuming?: boolean
  } | null
  /** Error from the last PIN entry. */
  pinError: string | null
  /** The last passkey challenge the hub gave this device, for the profile being opened. */
  passkeyOffer: { personId: string; options?: PasskeyOptions; error?: string; at: number } | null
  voiceKey: VoiceKey
  /** Push-to-talk is listening. */
  listening: boolean
  /** What this device shows (Settings → Interface). */
  ui: UiPrefs
  /** How the sidebar groups and sorts lines (this device). */
  railView: RailView
  /** A newer build is waiting: the hub runs a newer version than this page, or the app downloaded one. */
  update: { kind: 'reload' | 'restart'; version?: string } | null
}

/** Things you can hide or turn off on this device. Everything defaults to on. */
export interface UiPrefs {
  /** Activity and history buttons in the sidebar. */
  railTools: boolean
  /** Your other computers on the tailnet, in the sidebar. */
  machines: boolean
  /** Windows | WSL switch in each line's header (Windows only). */
  sideToggle: boolean
  /** Continue in Chrome button on lines (Windows only). */
  chromeButton: boolean
  /** "Set up Chrome" in the top bar until a Chrome profile is paired (ChromeSetupButton.tsx). */
  chromeSetup: boolean
  /** Memory, processor, graphics and disk meters at the foot of the sidebar. */
  resourceHud: boolean
  /** Temperatures beside those meters, where the computer gives them. */
  resourceTemps: boolean
  /** What each sidebar group's lines take in memory, beside its name. */
  groupMemory: boolean
  /** Branch chip and changed-file count in each line's header. */
  gitChip: boolean
  /** "Running npm test"-style step under each line's name. */
  steps: boolean
  /** Lamps glow and pulse with output. */
  lampMotion: boolean
  /** Screenshot strip on lines that have pictures. */
  shots: boolean
  /** "Share :5173 on the tailnet" chips for dev servers a line printed. */
  portChips: boolean
  /** Microphone button for push-to-talk. */
  voiceButton: boolean
  /** Banner when an update is ready. */
  updateBanner: boolean
  /** Desktop/browser notifications when a line needs you. */
  notifications: boolean
  /** Catch `@codex …` typed at the start of a line's prompt. */
  mentions: boolean
  /** Animations across the app, and which kinds (lib/motion.ts works out what may move). */
  motion: boolean
  /** Animations stop while the system asks for reduced motion. Off = the switches here decide. */
  motionSystem: boolean
  motionOverlays: boolean
  motionTooltips: boolean
  motionLists: boolean
  motionPanels: boolean
  motionScreen: boolean
}

export const UI_DEFAULTS: UiPrefs = {
  railTools: true,
  machines: true,
  sideToggle: true,
  chromeButton: true,
  chromeSetup: true,
  resourceHud: true,
  resourceTemps: true,
  groupMemory: true,
  gitChip: true,
  steps: true,
  lampMotion: true,
  shots: true,
  portChips: true,
  voiceButton: true,
  updateBanner: true,
  notifications: true,
  mentions: true,
  ...MOTION_DEFAULTS
}
const UI = 'sb.ui'
function loadUi(): UiPrefs {
  try {
    return { ...UI_DEFAULTS, ...JSON.parse(localStorage.getItem(UI) ?? '{}') }
  } catch {
    return { ...UI_DEFAULTS }
  }
}
export function setUi(p: Partial<UiPrefs>): void {
  const ui = { ...useStore.getState().ui, ...p }
  localStorage.setItem(UI, JSON.stringify(ui))
  useStore.setState({ ui })
  applyMotion(ui)
}

const RAIL = 'sb.railView'
function loadRailView(): RailView {
  try {
    return cleanRailView(JSON.parse(localStorage.getItem(RAIL) ?? '{}'))
  } catch {
    return cleanRailView({})
  }
}
export function setRailView(p: Partial<RailView>): void {
  const railView = { ...useStore.getState().railView, ...p }
  localStorage.setItem(RAIL, JSON.stringify(railView))
  useStore.setState({ railView })
}
/** Fold or unfold one sidebar group. */
export function toggleRailGroup(key: string): void {
  const c = useStore.getState().railView.collapsed
  setRailView({ collapsed: c.includes(key) ? c.filter((k) => k !== key) : [...c, key] })
}

const FONT = 'sb.fontSize'
const START = 'sb.start'
const VOICE = 'sb.voiceKey'
const loadVoice = (): VoiceKey => {
  const v = localStorage.getItem(VOICE)
  return v === 'ControlRight' || v === 'off' ? v : 'AltRight'
}

function loadStart(): StartIn {
  try {
    const v = JSON.parse(localStorage.getItem(START) ?? 'null')
    if (v?.kind === 'general') return v
    if (v?.kind === 'project' && typeof v.id === 'string') return v
    if (v?.kind === 'folder' && typeof v.path === 'string') return v
  } catch {
    /* ignore */
  }
  const legacy = localStorage.getItem('sb.startIn')
  return legacy ? { kind: 'folder', path: legacy } : { kind: 'default' }
}

export const useStore = create<State>(() => ({
  conn: 'connecting',
  hubId: 'local',
  hubName: '',
  hub: null,
  people: [],
  me: null,
  agents: [],
  profiles: [],
  defaultProfileId: '',
  sessions: {},
  approvals: [],
  usage: [],
  resources: null,
  levels: {},
  panes: [null],
  focused: 0,
  palette: null,
  help: false,
  settings: null,
  guide: null,
  projects: null,
  discovery: null,
  startIn: loadStart(),
  fontSize: Number(localStorage.getItem(FONT)) || null,
  windowFocused: document.hasFocus(),
  windowHidden: document.hidden,
  toasts: [],
  history: null,
  historyTab: (typeof localStorage !== 'undefined' && localStorage.getItem('sb.historyTab') === 'output' ? 'output' : 'chats') as 'chats' | 'output',
  branchPicker: null,
  childrenOf: null,
  deleteChatOf: null,
  removedOpen: false,
  drops: null,
  sends: [],
  sendTo: null,
  dropsOpen: false,
  dropsSeenAt: typeof localStorage !== 'undefined' ? Number(localStorage.getItem('sb.dropsSeen') ?? 0) || 0 : 0,
  picked: [],
  pickFrom: null,
  activity: null,
  shots: null,
  preview: null,
  pushDevices: null,
  filesOpen: {},
  screen: null,
  ui: loadUi(),
  railView: loadRailView(),
  update: null,
  pinError: null,
  passkeyOffer: null,
  voiceKey: loadVoice(),
  listening: false
}))

const set = useStore.setState
const get = useStore.getState

// ── Derived ───────────────────────────────────────────────────────────────────

export const sortedSessions = (s: Record<string, SessionInfo>): SessionInfo[] =>
  Object.values(s).sort((a, b) => a.createdAt - b.createdAt)

/** The sidebar's sections for this state: grouped and sorted the way this device chose. */
export const sectionsOf = (st: { sessions: Record<string, SessionInfo>; railView: RailView; agents: AgentDef[] }): RailSection[] =>
  railSections(Object.values(st.sessions), st.railView, (k) => kindMeta(k, st.agents).label)

/** Lines in sidebar order; with `visibleOnly`, not those in folded groups (what Ctrl+Alt+1–9 count). */
export const railLines = (visibleOnly = false): SessionInfo[] => {
  const st = useStore.getState()
  return railOrder(sectionsOf(st), st.railView.collapsed, visibleOnly)
}

export const enabledProfiles = (p: Profile[]): Profile[] => p.filter((x) => x.enabled)

// ── Panes ─────────────────────────────────────────────────────────────────────

const paneKey = (): string => `sb.panes.${get().hubId}.${get().me?.id ?? ''}`

function persistPanes(): void {
  const { panes, focused } = get()
  localStorage.setItem(paneKey(), JSON.stringify({ panes, focused }))
}

export function restorePanes(): void {
  const { sessions } = get()
  let panes: (string | null)[] = [null]
  let focused = 0
  try {
    const saved = JSON.parse(localStorage.getItem(paneKey()) ?? 'null')
    if (saved && Array.isArray(saved.panes) && saved.panes.length) {
      panes = saved.panes.slice(0, 4).map((id: string | null) => (id && sessions[id] ? id : null))
      focused = Math.min(saved.focused ?? 0, panes.length - 1)
    }
  } catch {
    /* ignore */
  }
  // Phones start on the list of lines, not inside one.
  if (isPhone()) {
    panes = [null]
    focused = 0
  } else if (panes.every((p) => !p)) {
    const latest = sortedSessions(sessions).filter((s) => s.state !== 'exited').at(-1)
    if (latest) panes[focused] = latest.id
  }
  set({ panes, focused })
}

export function showSession(id: string, paneIndex?: number): void {
  showLines()
  const { panes, focused } = get()
  const existing = panes.indexOf(id)
  if (existing >= 0) {
    set({ focused: existing })
  } else {
    const i = paneIndex ?? focused
    const next = [...panes]
    next[i] = id
    set({ panes: next, focused: i })
  }
  persistPanes()
}

export function focusPane(i: number): void {
  if (get().focused !== i) {
    set({ focused: i })
    persistPanes()
  }
}

export function splitPane(): void {
  const { panes } = get()
  if (panes.length >= 4) return
  showLines()
  set({ panes: [...panes, null], focused: panes.length })
  persistPanes()
}

export function closePane(i = get().focused): void {
  const { panes, focused } = get()
  if (panes.length === 1) set({ panes: [null] })
  else {
    const next = panes.filter((_, j) => j !== i)
    set({ panes: next, focused: Math.min(focused > i ? focused - 1 : focused, next.length - 1) })
  }
  persistPanes()
}

export function cycleSession(dir: 1 | -1): void {
  const list = railLines()
  if (!list.length) return
  const cur = get().panes[get().focused]
  const idx = list.findIndex((s) => s.id === cur)
  const next = list[(idx + dir + list.length) % list.length]
  if (next) showSession(next.id)
}

export function dropSession(id: string): void {
  const { sessions, levels, panes } = get()
  const s = { ...sessions }
  const l = { ...levels }
  delete s[id]
  delete l[id]
  const picked = get().picked
  set({ sessions: s, levels: l, panes: panes.map((p) => (p === id ? null : p)), ...(picked.includes(id) && { picked: picked.filter((p) => p !== id) }) })
  persistPanes()
}

export function setStartIn(v: StartIn): void {
  localStorage.setItem(START, JSON.stringify(v))
  set({ startIn: v })
}

// ── Preferences & toasts ──────────────────────────────────────────────────────

/** Font size in use: the user's choice, else 12px on phones and 13.5px elsewhere. */
export const effectiveFont = (compact = isPhone()): number => get().fontSize ?? (compact ? 12 : 13.5)

export function setFontSize(n: number): void {
  const v = Math.max(10, Math.min(22, Math.round(n * 2) / 2))
  localStorage.setItem(FONT, String(v))
  set({ fontSize: v })
}

export function setVoiceKey(v: VoiceKey): void {
  localStorage.setItem(VOICE, v)
  set({ voiceKey: v })
}

let toastId = 0
export function toast(text: string, tone: Toast['tone'] = 'info', action?: Toast['action']): void {
  const t = { id: ++toastId, text, tone, action }
  set({ toasts: [...get().toasts, t].slice(-3) })
  setTimeout(() => dismissToast(t.id), tone === 'error' ? 5200 : action ? 6000 : 3200)
}
export const dismissToast = (id: number): void => set({ toasts: get().toasts.filter((x) => x.id !== id) })

// Stable selectors (zustand v5 needs shallow equality for derived arrays).
import { useShallow } from 'zustand/react/shallow'
export const useSessions = (): SessionInfo[] => useStore(useShallow((s) => sortedSessions(s.sessions)))
export const useProfiles = (): Profile[] => useStore(useShallow((s) => enabledProfiles(s.profiles)))
