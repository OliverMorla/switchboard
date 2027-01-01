import type { Openable } from './openables'
import type { Encoding, Eol, FileEntry, FileRead, FileSaved } from './files'
import type { RepoPage } from './repo'
import type { SnipRequest, SnipResult } from './snip'
import type { ProtectedWindow } from './win-integrity'
import type { CursorShape } from './cursor'
export type { ProtectedWindow, ProtectedKind } from './win-integrity'
// Wire protocol between the hub (a background process) and every client
// (the desktop window, a phone browser, another machine's app).
// JSON over one WebSocket per client; remote-screen frames travel as binary.

/** An agent id from agents.yaml (`claude`, `codex`…), or `shell`, `wsl`, `custom`. */
export type AgentKind = string

/** One entry of agents.yaml: everything Switchboard needs to know about an agent CLI. */
export interface AgentDef {
  id: string
  name: string
  command: string
  args?: string[]
  /** Arguments that resume the last conversation in the current folder. */
  resume?: string[]
  /** Variable that points the CLI at its config folder (per-person sign-ins). */
  configEnv?: string
  /**
   * More variables that give each profile (other than the computer owner) its own folders for this
   * agent: name → folder under `~/.switchboard/people/<id>/<agent>/`. For CLIs without one config variable.
   */
  personal?: Record<string, string>
  /** Environment that turns off this CLI's telemetry and crash reports for one launch (Settings → Privacy). */
  quiet?: Record<string, string>
  /** Arguments that do the same, for CLIs without a variable for it (Codex: `-c analytics.enabled=false`). */
  quietArgs?: string[]
  /** Text the CLI prints when its plan's usage limit is reached (case-insensitive regex). */
  limits?: string[]
  /** Agents to offer when this one runs out of quota, best first. */
  fallback?: string[]
  color: string
  /** A TUI agent: Shift+Enter sends a newline, and it can take handoffs. */
  agent: boolean
  /** How this CLI is handed Switchboard's MCP server at launch (see src/main/hub/mcp.ts). */
  mcp?: 'claude' | 'codex' | 'opencode' | 'gemini'
  /** Text the CLI prints when it is close to its usage limit (case-insensitive regex). */
  warn?: string[]
  /** How to sign in, as arguments to `command` (e.g. ["login"]); empty = sign in on first run. */
  login?: string[]
  /** Text that means it declined the task (case-insensitive regex); built-in phrases when unset. */
  declines?: string[]
  /** A question it asks before taking a prompt, like folder trust (case-insensitive regex); built-in phrases when unset. */
  gates?: string[]
  /** Agents to offer when it declines, best first (default: opencode, for open-weight and local models). */
  declineTo?: string[]
  /** Arguments that open one past conversation; `{id}` is replaced by its session id. */
  resumeId?: string[]
  /** Arguments that exit 0 when signed in (`claude auth status`). */
  status?: string[]
  /** Where to get it, for the Setup page. */
  install?: { win?: string; mac?: string; linux?: string; url?: string }
  /** Its own update command (`claude update`); without one, running `install` again updates it. */
  update?: string
  /** Arguments that start a new conversation with an id Switchboard picks (`{id}`, a UUID). */
  sessionId?: string[]
  /** Arguments that open a copy of conversation `{id}` (with `sessionId`, the copy gets its id too). */
  fork?: string[]
  /** Arguments that pick the model; `{model}` is replaced. */
  model?: string[]
  /** Arguments that set the reasoning effort; `{effort}` is replaced. */
  effort?: string[]
  /** The model and effort every line starts with unless the line or its profile picks one. */
  defaults?: { model?: string; effort?: string }
  /** What it's good at, shown on the Setup page and used to rank fallbacks. */
  strengths?: string[]
}

/** An MCP server shared with agent lines (image or video generation, browser control…). */
export interface SharedTool {
  id: string
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  /** Where the server runs. WSL servers reach Windows lines through wsl.exe. */
  where: 'local' | 'wsl'
  /** Agent ids that get it at launch. */
  agents: string[]
  enabled: boolean
}

/** Hub-wide switches the admin sets. */
export interface HubOptionsInfo {
  /** Give agent lines Switchboard's MCP server, so they can message and hand off natively. */
  mcp: boolean
  /** Hand over to the next agent on its own when a line hits its usage limit. */
  autoContinue: boolean
  /** Also offer (or, with autoContinue, do) the handover when an agent warns it's close to its limit. */
  handoffOnWarn: boolean
  /** Catch `@name …` typed at the start of a line's prompt and route it to that agent. */
  catchMentions: boolean
  /** Most lines that may run at once (0 = no limit); keeps a small PC responsive. */
  maxLive: number
  /** Lines that were running when the hub went down (a crash, a reboot) start again, one at a time. Off: they come back paused. */
  autoResume: boolean
  /** Pause a line nobody has used, with nothing running in it, after this many minutes (0 = never). It picks up again on Enter or a message. */
  pauseIdleMinutes: number
  /** Agents may take screenshots and use the mouse and keyboard (switchboard_desktop_* tools). */
  desktopControl: boolean
  /** Agents may drive Chrome through Switchboard's own extension (switchboard_browser_* tools), on sites you allow. */
  browserControl: boolean
  /** Your other computers (same Tailscale account) may start lines here, e.g. `sb open --on <this computer>`. */
  peerOpen: boolean
  /** Your own devices (same Tailscale account) pair without a PIN and see the screen without a prompt here. */
  trustOwnDevices: boolean
  /** Offer (or, with autoContinue, do) the handover once a sign-in has used this much of a window (0 = off). */
  handoffAt: number
  /** Ask you, on any device, before a Claude Code line runs a risky command. */
  approvals: { enabled: boolean; rules: Record<ApprovalRule, boolean>; minutes: number }
  /** Most that paid API use may cost per day, in US dollars (0 = no cap). */
  dailyBudget: number
  /** Today's paid API spend so far, in US dollars, and what it covers. */
  spentToday: number
  research: { servers: ResearchServerInfo[]; keys: Record<ResearchKey, boolean> }
  voice: VoiceInfo
  /** New lines start with each agent's telemetry and crash reporting off (agents.yaml `quiet`). */
  quiet: boolean
  telegram: {
    linked: boolean
    /** Chat name, once linked. */
    chat?: string
    events: NotifyEvents
    /** Let replies in Telegram be typed into the line they answer. Off by default. */
    replies: boolean
  }
}

/** Memory caps you can pick, GB (0 = none). */
export const MEMORY_STEPS = [0, 4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 56, 64, 96, 128]

/** Settings → Limits: how much memory agents may take, so the computer keeps room for other things. */
export interface MemoryInfo {
  /** False where Switchboard can't cap memory (it can on Windows). */
  supported: boolean
  /** This computer's memory, GB. */
  totalGb: number
  /** Cap on every line running on Windows itself, all together, GB (0 = none). */
  windowsGb: number
  /** What Switchboard starts with on this computer until you pick a size (WSL: 0 = WSL's own). */
  windowsDefaultGb?: number
  wslDefaultGb?: number
  /** What those lines have committed now, and the most they've had at once, GB (while a cap is on). */
  windowsUsedGb?: number
  windowsPeakGb?: number
  windowsProcesses?: number
  /** WSL's size from .wslconfig, GB (0 = WSL's default, half the computer's); null without WSL. */
  wslGb: number | null
  /** What WSL has now, GB, when it's running. */
  wslNowGb?: number
  /** WSL is still on its old size: the new one applies once WSL restarts. */
  wslPending?: boolean
  /** Why the Windows cap isn't working, when it isn't. */
  problem?: string
  /**
   * Windows lines and WSL share one budget, GB (hub API 10): WSL may grow to all of it, and lines on
   * Windows get what WSL leaves (`windowsGb` follows). 0: two caps of their own. Left out without WSL.
   */
  sharedGb?: number
  sharedDefaultGb?: number
  /** What WSL's virtual machine holds of this computer's memory now, GB, as Windows counts it. */
  wslHeldGb?: number
}

/** Is there memory for another line: yes, only just, or not really. */
export type Room = 'ok' | 'tight' | 'full'

/** One place lines run, and its memory: the computer itself, or WSL on a Windows hub. */
export interface ResourceEnv {
  id: 'local' | 'wsl'
  /** "Windows", "WSL", "macOS", "Linux". */
  name: string
  /** False for WSL while it's stopped. */
  running: boolean
  /** Memory used and there in all, GB. For WSL that's its virtual machine. */
  usedGb: number
  totalGb: number
  /** The cap on lines there, GB, when there is one, and what counts against it now. */
  capGb?: number
  capUsedGb?: number
  /** What a new line could still take, GB: the least of what the place, its cap and the computer have left. */
  freeGb: number
  /** Lines running there now (everyone's). */
  lines: number
  room: Room
  /** The same in a sentence, for people and agents. */
  note: string
}

export interface ResourceGpu {
  name: string
  pct?: number
  usedGb?: number
  totalGb?: number
  /** °C, where the card says. */
  temp?: number
}

export interface ResourceDisk {
  name: string
  usedGb: number
  totalGb: number
  /** °C, where the drive says. */
  temp?: number
}

/** How busy the hub's computer is now. What can't be read there is left out. */
export interface ResourceInfo {
  at: number
  /** The whole computer's processor, percent. */
  cpu?: number
  /** The processor's temperature, °C (on Apple chips the whole chip's). Windows doesn't give it to programs by itself. */
  cpuTemp?: number
  gpus: ResourceGpu[]
  /** Space on each local drive, the system's first. */
  disks: ResourceDisk[]
  /** The computer itself first, then WSL. */
  envs: ResourceEnv[]
  /** Memory of each of your running lines, with everything it started, MB. Left out where it can't be read. */
  lines?: Record<string, number>
  /** How much of the whole computer's processor each of your running lines uses, percent, for those that use any. */
  lineCpu?: Record<string, number>
  /** The processor's temperature can be set up here and isn't (Windows), or is. */
  cpuSensor?: 'off' | 'on'
}

/** What the computer is made of (Settings → Performance). */
export interface SpecGroup {
  title: string
  rows: { label: string; value: string }[]
}
export interface SystemSpecs {
  at: number
  groups: SpecGroup[]
  /** What holds games back that only you should change. */
  tips: { title: string; text: string }[]
}

/**
 * `normal`: the computer's own settings, as they were before a mode changed any. `focus`: coding and
 * gaming at once, so lines keep working while everything else you don't need closes (hub API 10).
 * `night`: cooler and quieter overnight, lines still working (hub API 11).
 */
export type PerfMode = 'normal' | 'work' | 'game' | 'focus' | 'night'
/** A mode that changes something. */
export type PerfOn = Exclude<PerfMode, 'normal'>

/** One thing a mode does, and whether you want it to. */
export interface PerfItem {
  id: string
  label: string
  hint: string
  on: boolean
  /** The system asks for permission on the computer itself. */
  admin?: boolean
  /** In effect now. */
  active?: boolean
  /** What came of it last time, when that needs saying: why it couldn't, or what it found. */
  note?: string
  failed?: boolean
}

/** A program open now that gaming or focus mode can close. */
export interface PerfApp {
  id: string
  name: string
  mb: number
  /** Gaming mode closes it. */
  on: boolean
  /** Focus mode closes it (hub API 10). */
  focus?: boolean
}

export interface PerfState {
  mode: PerfMode
  /** When this mode was switched on. */
  since?: number
  work: PerfItem[]
  game: PerfItem[]
  /** Hub API 10. */
  focus?: PerfItem[]
  /** Hub API 11. */
  night?: PerfItem[]
  apps: PerfApp[]
  /** Changes a mode made that couldn't be put back yet (permission was refused). */
  left: string[]
}

export type ResearchKey = 'exa' | 'tavily' | 'jina'

/** A device that gets notifications while Switchboard is closed. */
export interface PushDevice {
  id: string
  device: string
  at: number
  endpoint: string
}

/** One sign-in's chats on this computer (Settings → Privacy). */
export interface StorageRow {
  key: string
  agent: 'claude' | 'codex'
  label: string
  count: number
  bytes: number
  /** Unix ms of the oldest chat. */
  oldest?: number
  /** Caches its CLI documents as safe to delete. */
  caches: number
  /** Switchboard knows how to delete these chats safely. */
  canDelete: boolean
}

/** One MCP server Research lines can get (Settings → Research). */
export interface ResearchServerInfo {
  id: string
  name: string
  what: string
  docs?: string
  /** The free key it uses, if any. */
  key?: ResearchKey
  /** Only works with that key. */
  needs?: boolean
  enabled: boolean
  /** On and has what it needs: Research lines get it. */
  ready: boolean
}

/** Checks Switchboard makes before an agent runs a risky command (Claude Code lines). */
export type ApprovalRule = 'push' | 'destroy' | 'publish' | 'database'

/** What an approval is about: a risky command, or a site an agent wants to use in Chrome. */
export type ApprovalKind = ApprovalRule | 'browser' | 'forget'

/** A risky step waiting for your yes or no. */
export interface ApprovalInfo {
  id: string
  sessionId: string
  line: string
  project?: string
  rule: ApprovalKind
  /** What the agent wants to run (for `browser`, the site: https://shop.example; for `forget`, the chats or lines it wants gone). */
  command: string
  /** For `browser`: why it asks although all sites are allowed. */
  reason?: string
  /** For `browser`: this device may also allow every site, for this line. */
  wide?: boolean
  at: number
  /** When it's denied by itself. */
  until: number
}

/** One usage window of one sign-in, as the agent CLI reports it. */
export interface UsageWindow {
  usedPct: number
  /** Unix ms. */
  resetsAt?: number
}

/** What one sign-in (an agent on one side, or an extra account) has used. */
export interface UsageInfo {
  key: string
  agent: string
  label: string
  fiveHour?: UsageWindow
  week?: UsageWindow
  at: number
}

export interface NotifyEvents {
  /** A line is waiting for you (approval, a question). */
  attention: boolean
  /** A line finished a long piece of work. */
  done: boolean
  /** A line hit its usage limit, or handed over. */
  limit: boolean
  /** Someone started viewing the screen, or a new device paired. */
  security: boolean
}

/** One agent CLI on the Setup page. */
export interface SetupAgent {
  id: string
  name: string
  color: string
  /** Version found on this machine, null when missing. */
  local: string | null
  /** Version found in WSL (Windows hubs), null when missing, undefined when there's no WSL. */
  wsl?: string | null
  install?: { win?: string; mac?: string; linux?: string; url?: string }
  update?: string
  login?: string[]
  strengths?: string[]
  /** Signed in, by where it's installed; null when it couldn't tell, undefined when it can't be checked. */
  signedIn?: { local?: boolean | null; wsl?: boolean | null }
  /** Extra accounts set up as their own lines (`claude-2`…). */
  accounts: { profileId: string; name: string; signedIn?: boolean | null }[]
  configEnv?: string
  mcp: boolean
}

export interface SetupState {
  platform: string
  wslAvailable: boolean
  basics: { id: 'node' | 'git' | 'tailscale'; name: string; local: string | null; wsl?: string | null; install?: string; url: string }[]
  agents: SetupAgent[]
  local: { lmstudio: { installed: boolean; running: boolean; models: string[]; url: string }; ollama: { installed: boolean; running: boolean; models: string[] } }
  tools: SharedTool[]
  /** MCP servers found in your Claude Code config, ready to share. Env values are left out. */
  suggestions: SharedTool[]
}

export interface SharedPort {
  /** Port on this computer. */
  port: number
  /** https://pc.tailnet.ts.net:port */
  url: string
}

/** A saved way to open a line (shown as "Lines" in Settings). */
export interface Profile {
  id: string
  name: string
  kind: AgentKind
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
  color: string
  enabled: boolean
  /** Shift+Enter sends ESC+CR (newline in agent TUIs) instead of a plain Enter. */
  agentKeys?: boolean
  /** A second (third…) account of the same agent, with its own config folder: "work". */
  account?: string
  /** An OpenCode line that runs on a model served elsewhere (LM Studio on another machine). */
  remote?: RemoteModel
  /** A terminal on another computer, over ssh. `agents`: whether other agents may read it and type in it. */
  ssh?: { host: string; agents: boolean }
}

/** A computer named in `~/.ssh/config`, and which side's config that is (a Windows hub also has WSL's). */
/** Something sent to your Inbox from one of your devices, for another to pick up (hub API 14). */
export interface DropItem {
  id: string
  kind: 'text' | 'file'
  text?: string
  /** A file's name, size in bytes and type. */
  name?: string
  size?: number
  type?: string
  /** The device or Shortcut it came from. */
  from: string
  /** The sending browser's own id (device.ts), so it doesn't announce its own drop to itself. */
  device?: string
  at: number
  /** For agents (`sb`) only: the file as the hub reads it. */
  path?: string
}

/** A key an iPhone Shortcut (or a script) adds to your Inbox with, and nothing else. */
export interface DropKeyInfo {
  id: string
  label: string
  createdAt: number
  usedAt?: number
}

/** Where an agent's tool is set up: Windows itself (or this Mac or Linux box), or WSL. */
export type KitSide = 'local' | 'wsl'

/** An MCP server or a skill some agent on this computer has (hub API 13). */
export interface KitItem {
  kind: 'mcp' | 'skill'
  name: string
  /** Whose: Claude Code's, Codex's, or the shared ~/.agents skills. */
  agent: 'claude' | 'codex' | 'shared'
  side: KitSide
  /** A skill's description; for a server, the program it runs (`npx`, `http`), never its arguments. */
  about?: string
  /** A skill's SKILL.md, as the hub reads it. */
  path?: string
  /** Where it's set up: `user`, `plugin cloudflare`, `this project`… */
  from: string
}

export interface SshHost {
  host: string
  where: 'local' | 'wsl'
  /** Its `HostName`, when it has one. */
  address?: string
}

/**
 * A file on its way to another of your devices ("Send to <computer>"): to its Switchboard's Inbox
 * (resumable, SHA-256 checked), or with Taildrop to a device without Switchboard (a phone).
 */
export interface SendJob {
  id: string
  /** The device's name in Machines. */
  to: string
  via: 'switchboard' | 'taildrop'
  name: string
  size: number
  /** Bytes sent (or checked, while `checking`). Taildrop reports only what its CLI prints. */
  done: number
  state: 'checking' | 'sending' | 'retrying' | 'sent' | 'failed' | 'cancelled'
  error?: string
  /** While retrying, why. */
  why?: string
  at: number
  /** A line's call sign, when an agent sent it. */
  by?: string
}

/** A machine your traffic can go out through (a Tailscale exit node). */
export interface ExitNodeInfo {
  name: string
  os: string
  online: boolean
  /** This computer goes out through it now. */
  active: boolean
  /** Its tailnet address, for `tailscale set --exit-node`. */
  address?: string
}

/** "Route through home" on this computer (hub/exit-node.ts). */
export interface ExitState {
  nodes: ExitNodeInfo[]
  /** This computer is an exit node itself, so it doesn't route through another. */
  offers: boolean
  /** Switchboard is keeping this computer on an exit node (and moves it when that one goes offline). */
  routeHome: boolean
  prefer?: string
  /** The exit node in use now, wherever it was turned on. */
  active?: string
  /** The one in use is offline, so internet traffic is stopped. */
  stalled?: boolean
}

/** Home-aware "Use Tailscale subnets" on this computer (hub/home-routes.ts). */
export interface HomeRoutesState {
  /** Switchboard switches it with where this computer is. */
  enabled: boolean
  /** This computer shares a network itself, so it's left alone. */
  router: boolean
  subnets: string[]
  /** At home now (on one of the shared networks, behind the home gateway). */
  atHome?: boolean
  /** Tailscale's setting now. */
  acceptRoutes?: boolean
  /** What's happening, in a sentence. */
  why: string
}

/** Tailscale health, from `tailscale status --json` (hub/tailnet-health.ts). */
export type TailnetWarningLevel = 'error' | 'warn' | 'info'

export interface TailnetWarning {
  /** Stable, so the app can remember one was dismissed. */
  id: string
  level: TailnetWarningLevel
  text: string
  /** A page that fixes it (the admin console, the download page). */
  actionUrl?: string
  /** What the link to it says. */
  actionLabel?: string
}

/** How traffic reaches a peer right now; `idle` when nothing has been sent lately, so it isn't known. */
export type PeerPath = { via: 'direct' } | { via: 'relay'; region?: string } | { via: 'peer-relay' } | { via: 'idle' }

/** What a peer adds to the Machines list beyond its name. */
export interface PeerHealth {
  path?: PeerPath
  /** When its key expires (ms), when it does. */
  keyExpiry?: number
  expired?: boolean
  /** Files can be sent to it with Taildrop. */
  taildrop?: boolean
  /** It's offered as an exit node (`active`: this computer uses it now). */
  exitNode?: { active: boolean }
  /** ACL tags: a tagged machine isn't anyone's, so it never counts as yours. */
  tags?: string[]
  /** Tailscale SSH is on there (it published SSH host keys). */
  tailscaleSsh?: boolean
}

/** Another computer on your tailnet, and whether Switchboard runs there. */
export interface MachineInfo extends PeerHealth {
  /** Its MagicDNS name (adas-mac-studio), as the admin console shows it; else its HostName or address. */
  name: string
  /** The name it gives itself ("Ada’s Mac Studio"), when that says something (not an iPhone's "localhost"). */
  hostName?: string
  os: string
  online: boolean
  dnsName?: string
  ips?: string[]
  /** How this computer signs in to it over ssh, when its ssh config names it. */
  ssh?: SshHost
  /** Its Switchboard, when one answered on the tailnet. */
  switchboard?: { url: string; version?: string; live?: number }
  /**
   * Waking it while it sleeps (Wake-on-LAN), once its Switchboard has told us its network cards.
   * `via` is the computer that would send the packet (this one, or another Switchboard on that
   * network); without one, `why` says what's missing.
   */
  wake?: { via?: string; why?: string; seenAt: number }
  /**
   * A Mac with FileVault that may be waiting for its password after a restart: `via` is the
   * computer on its home network that would type it in over ssh; without one, `why` says what's missing.
   */
  unlock?: { via?: string; why?: string }
  /** A Mac with FileVault on, as its Switchboard last said: restarting it can bring it back signed in. */
  fileVault?: boolean
}

/** How often a scheduled line runs: once, every day, or Monday to Friday. */
export type ScheduleRepeat = 'once' | 'daily' | 'weekdays'

/** A prompt that opens a line by itself at a set time (Settings → Schedules, `sb schedule`). */
export interface ScheduleInfo {
  id: string
  prompt: string
  /** Which line (agent and account) runs it. */
  profileId: string
  /** A project from the list; unset runs it in General. */
  projectId?: string
  projectName?: string
  repeat: ScheduleRepeat
  /** Local time on the hub's computer, `HH:MM`. */
  time: string
  /** `YYYY-MM-DD`, for `once`. */
  date?: string
  paused: boolean
  createdAt: number
  /** When it runs next (ms), unless paused or done. */
  nextAt?: number
  lastRunAt?: number
  /** The line its last run opened. */
  lastLineId?: string
  /** A `once` schedule that already ran. */
  done?: boolean
}

/** What "Send my setup to…" would send from this machine. */
export interface SetupSummary {
  skills: number
  plugins: string[]
  mcp: { name: string; agent: 'claude' | 'codex'; keyLeftOut?: boolean }[]
  /** What can't go, and why (e.g. a server that runs a file only this computer has). */
  skipped: { name: string; why: string }[]
}

/** What the other machine did with it. */
export interface SetupReport {
  skills: { added: number; updated: number; kept: number }
  plugins: { installed: string[]; had: string[]; failed: { id: string; error: string }[] }
  mcp: { added: string[]; had: string[]; skipped: { name: string; why: string }[] }
  /** Servers added without a key: sign in there once (/mcp in Claude Code). */
  signIn: string[]
  /** Where replaced skills were kept. */
  backup?: string
}

/** A model behind an OpenAI-compatible server, e.g. LM Studio on the Mac Studio over Tailscale. */
export interface RemoteModel {
  /** Base URL ending in /v1. */
  url: string
  /** Model id on that server. */
  model: string
  /** Context window to tell the agent about (tokens). */
  context?: number
  /** Where it runs, shown in the app: "Mac Studio". */
  label?: string
  /** The model's own name, as its server gives it: "Qwen4 35B A3B". */
  title?: string
}

/** A chat model on another machine. `loaded`: in memory there now; unset when the server doesn't say. */
export interface ServedModel {
  id: string
  name: string
  context?: number
  loaded?: boolean
  /** What to ask the server for when that isn't `id`: LM Studio lets a loaded model have a nickname. */
  as?: string
}

/** Where a project lives: on this machine's own filesystem, or inside WSL (Windows hubs). */
export type ProjectWhere = 'local' | 'wsl'

export interface ProjectRoot {
  where: ProjectWhere
  /** Folder whose children are projects. `~` is that filesystem's home. */
  path: string
}

export interface Project {
  /** `where:path`, stable across scans. */
  id: string
  name: string
  /** Absolute path in its own filesystem (POSIX for WSL). */
  path: string
  /** Short form for display, e.g. `~/projects/quip`. */
  display: string
  where: ProjectWhere
  /** WSL distro name, for WSL projects. */
  distro?: string
  branch?: string
  /** Framework or language, e.g. "Next.js", "Rust". */
  stack?: string
  /** Last git or folder activity (ms). */
  changedAt: number
  /** Last time a line was opened in it from Switchboard (ms). */
  openedAt?: number
}

/** A project found by searching this computer (Settings → Projects → Find projects). */
export interface FoundProject extends Project {
  /** It's under git: the strongest sign that it's a real project. */
  git: boolean
  /** Already in the project list. */
  added: boolean
}

export interface DiscoveryState {
  running: boolean
  /** Folders looked in so far. */
  scanned: number
  /** Where it looks: drives, home folders, WSL. */
  places: string[]
  /** Most recently changed first. */
  found: FoundProject[]
  startedAt: number
  /** Stopped by the user or the time limit before it looked everywhere. */
  partial?: boolean
  error?: string
}

export interface ProjectsState {
  roots: ProjectRoot[]
  list: Project[]
  scanning: boolean
  scannedAt: number
  /** Roots that could not be read. */
  missing: ProjectRoot[]
  /** WSL didn't answer, in its own words: its projects in `list` are from the last time it did. */
  wslError?: string
  /** Code editors installed on the hub machine, most popular first. */
  editors: EditorInfo[]
}

/** One Linux in WSL, from `wsl --list --verbose` (its state in Windows' language). */
export interface WslDistro {
  name: string
  state: string
  version: number
  default?: boolean
}

/** What the WSL menu knows (Settings → Projects): `unknown` until wsl.exe was asked. */
export interface WslStatus {
  state: 'ok' | 'stopped' | 'broken' | 'missing' | 'unknown'
  /** What wsl.exe said when it failed. */
  said?: string
  distros: WslDistro[]
  /** WSL's own version, e.g. 2.7.3.0. */
  version?: string
  /** `wsl --version`, line by line. */
  details: string[]
  /** Switchboard lines running in WSL now, and how many of them can pause and resume. */
  lines: number
  resumable: number
  checkedAt: number
  /** How long asking took. */
  ms?: number
  /** A restart or shutdown is under way. */
  busy?: 'restart' | 'shutdown'
  /** Everything above plus WSL's recent log lines, as text for a bug report (when asked for). */
  report?: string
}

export interface EditorInfo {
  id: string
  name: string
}

export type SessionState = 'starting' | 'working' | 'idle' | 'waiting' | 'exited'

export interface GitWorktree {
  path: string
  branch?: string
  /** Short commit, for a detached HEAD. */
  head?: string
  detached?: boolean
  locked?: boolean
  prunable?: boolean
  /** The repository's first (original) folder. */
  main: boolean
  /** The worktree this line is in. */
  here: boolean
  /** Call signs of your live lines working in it. */
  lines: string[]
  /** What's uncommitted there; missing when git couldn't read it in time. */
  status?: GitStatusInfo
}

export interface GitBranch {
  name: string
  /** Last commit (ms). */
  at: number
  /** `origin/name` for a branch that only exists on a remote. */
  remote?: string
  /** Path of the worktree it's checked out in, if any. */
  worktree?: string
}

export interface GitRefs {
  branch?: string
  worktrees: GitWorktree[]
  branches: GitBranch[]
  /** Uncommitted changes in this line's worktree. */
  dirty: number
  /** Other live agent lines in this same folder. */
  sharing: string[]
}

/** One entry in the activity timeline (and the audit log behind it). */
export interface ActivityEntry {
  at: number
  /** e.g. `line.start`, `handoff`, `message`, `git.switch`, `stop.all`. */
  kind: string
  text: string
  sessionId?: string
  /** Device or Tailscale identity that did it, when not this computer. */
  by?: string
}

export type ChatAgent = 'claude' | 'codex' | 'opencode'

/** A past Claude Code or Codex conversation, read from the agent's own files. */
export interface ChatInfo {
  /** The agent's session id (what `claude --resume` / `codex resume` take). */
  id: string
  agent: ChatAgent
  /** The agent's own title for it, else the first thing you asked. */
  title: string
  /** First prompt. */
  prompt?: string
  /** Last prompt, when it differs. */
  last?: string
  /** Folder it ran in, in its own filesystem. */
  cwd: string
  where: 'local' | 'wsl'
  branch?: string
  /** Last activity (ms). */
  at: number
  /** When it started (ms), when known. */
  started?: number
  /** Transcript size in bytes. */
  size: number
  /** The extra account (line profile id) it belongs to; none for the default sign-in. */
  account?: string
  /** Started by a script or tool (`codex exec`, the SDK), not typed by a person. */
  auto?: boolean
  /** Prompts seen near the start (a rough size). */
  messages?: number
  /** Where a search matched inside the conversation. */
  snippet?: string
}

/** One of your chats, by what the hub needs to find it. Never a path. */
export interface ChatRef {
  agent: ChatAgent
  where: 'local' | 'wsl'
  id: string
}

/** What to delete for good: a chat, or every chat that ran in the same folder as it. */
export interface DeleteChats extends ChatRef {
  project?: boolean
  /** With `project`: the chats in folders inside it too. */
  inside?: boolean
  /** With `project`: only this agent's. */
  only?: ChatAgent
}

export interface DeleteEntry extends ChatRef {
  title: string
  /** Folder it ran in. */
  folder: string
  /** The agent, with its account and side. */
  label: string
  at: number
  size: number
  /** Why it stays, couldn't be deleted, or is related. */
  why?: string
}

/** What a deletion would take, and what stays. Deleting names this plan, so what was shown is what goes. */
export interface DeletePlan {
  id: string
  folder: string
  count: number
  bytes: number
  oldest?: number
  /** The newest ones. */
  chats: DeleteEntry[]
  kept: DeleteEntry[]
  /** Ended and removed lines that were on them: they go too, with their last screens and saved output. */
  lines: { id: string; name: string; title: string; removed?: true }[]
  /** With `project`: chats in folders inside it, which stay unless asked for. */
  inside?: { count: number; bytes: number }
  /** Other chats about the same work, to pick from. */
  related: DeleteEntry[]
  /** What stays whatever Switchboard does. */
  notes: string[]
}

export interface DeleteResult {
  message: string
  count: number
  bytes: number
  lines: number
  /** Prompts taken out of Claude Code's recall; missing when that couldn't be done. */
  prompts?: number
  kept: DeleteEntry[]
  failed: DeleteEntry[]
  notes: string[]
}

/** A line another line opened. */
export interface ChildLine {
  id: string
  name: string
  kind: string
  title: string
  where: 'local' | 'wsl'
  /** Its conversation, when the agent keeps one that can be opened again. */
  chat?: string
  project?: string
  at: number
  /** When it was removed from the sidebar (unknown for lines removed before this was kept). */
  closedAt?: number
  /** Still in the sidebar, and what it's doing. Left out once it's gone from there. */
  state?: SessionState
  /** Paused: its program ended to free memory; a message starts it again with its conversation. */
  paused?: true
  /** The line that opened it; its call sign when known. */
  parent: { id: string; name?: string }
}

/** One thing said in a past conversation. */
export interface ChatTurn {
  /** Position in the conversation (0 = first). */
  i: number
  /** You, the agent, or a summary the agent wrote when it compacted the conversation. */
  who: 'you' | 'agent' | 'summary'
  text: string
  at?: number
}

/** What kind of thing an agent did, for its icon in the chat view. */
export type ToolKind = 'run' | 'edit' | 'read' | 'search' | 'web' | 'agent' | 'ask' | 'plan' | 'other'

/** One entry of a line's live conversation (the chat view on phones). */
export interface ChatItem {
  /** Position in this feed; an entry that changes (a command that finished) comes again with its id. */
  id: number
  /** You, the agent, something the agent did, or a note (`/compact`, "Interrupted"). */
  k: 'you' | 'agent' | 'tool' | 'note'
  /** What was said (Markdown), or a short label for what was done. */
  text: string
  at?: number
  /** Spoken in voice mode. */
  voice?: boolean
  /** Files sent with a message. `id` is set for ones this line received (`/upload/<line>/<id>`). */
  files?: { name: string; image: boolean; id?: string }[]
  tool?: ToolKind
  state?: 'running' | 'done' | 'failed'
  /** The command, path, query or address. */
  detail?: string
  /** The end of what it printed. */
  out?: string
  /** Changed lines of an edit, each starting with `+`, `-` or a space. */
  diff?: string[]
  added?: number
  removed?: number
}

/**
 * Where a conversation left off, for a paused line: the last thing you said and the agent's last
 * reply, read from the end of its transcript (hub API 12). `answered`: the reply came after your
 * message (otherwise it stopped before answering). `tools`: what it did in between.
 */
export interface ChatGlance {
  you?: { text: string; at?: number }
  agent?: { text: string; at?: number }
  answered: boolean
  tools: number
}

/** A question an agent is showing as a menu on its screen, to answer with a tap or by voice. */
export interface ScreenMenu {
  question: string
  /** What it's about: the command it wants to run, the file it wants to change. */
  context?: string
  options: { label: string; desc?: string }[]
  /** The option the cursor is on. */
  at: number
  /** Options have numbers, so pressing one picks it. */
  numbered: boolean
  /** Several can be ticked: answer in the terminal. */
  multi?: boolean
}

/** Speech to text on the hub, for phones that can't do it themselves: an OpenAI-compatible server. */
export interface VoiceInfo {
  url: string
  hasKey: boolean
  /** It can be used: there's a key, or the server is your own. */
  ready: boolean
  model: string
}

/** A file a past conversation changed or read, as that agent's filesystem names it. */
export interface ChatFile {
  path: string
  changed: number
  read: number
}

/** A past conversation, read back. */
export interface ChatRead {
  chat: ChatInfo
  /** Turns in the whole conversation. */
  total: number
  turns: ChatTurn[]
  /** With a search: how many turns matched. */
  matches?: number
  files: ChatFile[]
  /** Shell commands it ran, oldest first (the last few hundred). */
  commands: string[]
}

/** `git status` for a folder: counts per group, and the first files. */
export interface GitStatusInfo {
  branch?: string
  /** The first files (up to a cap); `count` is the real total. */
  changes: GitChange[]
  count: number
  /** Added to the index (`git add`), ready to commit. */
  staged: number
  /** Edited but not staged. */
  unstaged: number
  /** New files git isn't tracking yet. */
  untracked: number
  /** Merge conflicts to resolve. */
  conflicts: number
  upstream?: string
  /** Commits not pushed / not pulled yet. */
  ahead?: number
  behind?: number
  /** The upstream branch was deleted. */
  gone?: boolean
}

export interface GitChange {
  /** Two-letter porcelain status, e.g. ` M`, `??`, `A `. */
  s: string
  path: string
}

export interface Shot {
  id: string
  at: number
  caption?: string
  /** `screen` when the hub captured the screen, else the file the agent attached. */
  source: string
}

/** Sent by `sb` running inside a line: which line asks, with its key (SWITCHBOARD_SESSION/KEY). */
export interface LineProof {
  id: string
  key: string
}

/** A line that left the list and can be put back there. */
export interface RemovedLine {
  id: string
  name: string
  kind: AgentKind
  title: string
  /** Its project's name, or the folder it ran in. */
  place: string
  side?: 'local' | 'wsl'
  /** When it was last used, and when it was removed. */
  at: number
  removedAt: number
  /** The line that opened it. */
  parent?: { id: string; name?: string }
}

export interface SessionInfo {
  id: string
  /** Call sign, unique in its project: `claude`, `codex-2`, `atlas`. */
  name: string
  profileId: string
  kind: AgentKind
  color: string
  title: string
  /** You gave it that title: the agent's own no longer replace it. */
  titled?: boolean
  cwd: string
  state: SessionState
  exitCode: number | null
  createdAt: number
  lastActiveAt: number
  /** When a person last typed into it: the sidebar's Recent order, so agent work doesn't reshuffle it. */
  usedAt?: number
  agentKeys: boolean
  /** Message from the agent when it asked for attention (bell / OSC 9 / OSC 777). */
  note?: string
  /** Set when the line was opened in a scanned project. */
  project?: { id: string; name: string; where: ProjectWhere; display: string }
  /** The agent's id for the conversation in this line, when Switchboard knows it. */
  chatId?: string
  /** On a Windows hub: whether the line runs inside WSL or on Windows itself. */
  side?: 'local' | 'wsl'
  /** A terminal on another computer. `agents`: whether other agents may read it and type in it. */
  ssh?: { host: string; agents: boolean }
  /** What the agent is doing right now, e.g. "Running npm test". */
  step?: string
  git?: GitStatusInfo
  /** Set after `/continue`: who took the work over. */
  handedTo?: { id: string; name: string; at: number }
  /** The line that opened this one (an agent starting a helper): its id and call sign then. */
  parent?: { id: string; name: string }
  /** Set when the agent printed its usage-limit message (or, with `warn`, that it's close). */
  limit?: {
    text: string
    at: number
    warn?: boolean
    next?: { profileId: string; name: string }
    /** Only this model is used up (the plan has room left): its name, e.g. "Claude Fable 5.2". */
    model?: string
    /** The best model left for the line's task: switching keeps the conversation. */
    switchTo?: { model: string; name: string }
  }
  /** The fuller usage window of this line's sign-in (Claude Code and Codex report it). */
  usage?: { pct: number; window: '5h' | 'week'; resetsAt?: number }
  /** Paid API cost of this line today, in US dollars (Claude Code on an API key). */
  spent?: number
  /** The agent declined the last request: offer another agent (never switches by itself). */
  declined?: { text: string; at: number; next?: { profileId: string; name: string } }
  /** A question the agent asks before it takes a prompt (folder trust): prompts wait until it's answered. */
  gate?: string
  /** The question on its screen right now, with the answers it offers. */
  menu?: ScreenMenu
  /** Local web servers this line printed (`http://localhost:5173`), for sharing on the tailnet. */
  ports?: number[]
  /** Sign-in links the CLI printed, to open or scan on a phone. */
  links?: string[]
  /** The agent can pick its last conversation back up (`claude --continue`…). */
  resumable: boolean
  /** Brought back after the hub restarted; the process isn't running. */
  restored?: boolean
  /** You paused it: its program was ended to free its memory, and it waits to be resumed. */
  paused?: boolean
  /** When you pinned it: it stays in the sidebar's Pinned section at the top, in pinning order (hub API 13). */
  pinned?: number
  shots: Shot[]
}

/** A person using this computer (shown as "Profiles"). */
export interface PersonInfo {
  id: string
  name: string
  color: string
  hasPin: boolean
  admin: boolean
  /** Opted in to a combined history search with others who opted in. */
  shareHistory: boolean
  /** How many devices can open it with a passkey (Face ID, Touch ID…) instead of the PIN. */
  passkeys: number
  /** Your own profile only: those devices. */
  passkeyList?: MyPasskey[]
}

/** A passkey on your profile, as Settings lists it. */
export interface MyPasskey {
  id: string
  device: string
  addedAt: number
  usedAt?: number
  /** Copied to your other devices by their password manager (iCloud Keychain…). */
  synced: boolean
}

/** What `navigator.credentials` needs, from the hub. Binary values are base64url. */
export interface PasskeyOptions {
  challenge: string
  rpId: string
  /** Milliseconds the hub will wait for the answer. */
  timeout: number
  /** Signing in: the profile's own passkeys. Adding: the ones not to make again. */
  credentials: string[]
  /** Adding only. */
  user?: { id: string; name: string; displayName: string }
  rpName?: string
}

/** What the browser's answer carries back, base64url. */
export interface PasskeyAssertion {
  id: string
  authenticatorData: string
  clientDataJSON: string
  signature: string
  userHandle?: string
}

/** Tailscale HTTPS, the tailnet address over HTTP, or the local network (no Tailscale). */
export type RemoteMode = 'serve' | 'direct' | 'lan'

/** A step Switchboard can take when Tailscale isn't ready. */
export type TailscaleFix = 'install' | 'login' | 'up'

export interface RemoteStatus {
  enabled: boolean
  mode: RemoteMode
  busy?: boolean
  url?: string
  /** Pairing link with the token. Only ever sent to the admin on the hub machine. */
  pairUrl?: string
  qrSvg?: string
  error?: string
  /** A Tailscale page the user must visit (e.g. to enable HTTPS certificates). */
  actionUrl?: string
  /** What Switchboard can do about the error: install Tailscale, sign in, or turn it on. */
  fix?: TailscaleFix
  tailnet?: { dnsName: string; ip?: string; peers: { name: string; os: string; online: boolean; dnsName?: string }[] }
}

/**
 * How a browser takes agents' input: `direct` is real browser input (Chrome's DevTools protocol) or
 * nothing, `compatible` is page scripts only, `auto` is direct where Chrome allows it, else compatible.
 */
export type BrowserMode = 'auto' | 'direct' | 'compatible'

/** `ask`: a line asks for each site. `all`: it may use any site without asking, except the always-ask list. */
export type BrowserSites = 'ask' | 'all'

/** The last page where Chrome refused real input, and whose extensions were in the way. */
export interface BrowserBlocked {
  site: string
  by: { id: string; name?: string }[]
}

/** Switchboard's Chrome extension, as Settings shows it. */
export interface BrowserInfo {
  /** A paired extension is connected now. */
  connected: boolean
  browsers: {
    id: string
    name: string
    at: number
    connected: boolean
    /** Known while it's connected: the extension keeps it. Missing from an extension older than modes. */
    mode?: BrowserMode
    blocked?: BrowserBlocked
    sites: BrowserSites
    /** Connected, with an extension new enough to check the always-ask list. */
    canAllowAll: boolean
    /** The Google account signed in to Chrome in that profile, as Chrome reports it. */
    email?: string
    /** The Chrome profile's folder (`Profile 16`), once Switchboard knows it. */
    dir?: string
    /** Last connected. */
    seen?: number
    /** Not connected: why, and what happens next. */
    reason?: string
    /** The extension's version, while it's connected (missing from one older than 0.4). */
    ext?: string
  }[]
  /** What still asks when all sites are allowed (resources/browser-extension/lib/always.js has the rules' forms). */
  alwaysAsk: string[]
  /** It differs from the default. */
  alwaysAskEdited: boolean
  /** The code to type into the extension's popup, while pairing is open. */
  pairing?: { code: string; until: number }
  /** Where the extension's folder is on this computer, for Load unpacked. */
  folder?: string
  /** The extension's version in that folder: a connected one older than this is due a Reload. */
  latest?: string
  /** The folder as Chrome's Load unpacked takes it: the same, or its \\wsl.localhost path when the hub runs in WSL. */
  chromeFolder?: string
  /** Extensions loaded in Chrome and connected now that aren't paired with this hub: each waits for a code. */
  waiting?: number
  /** Chrome profiles on this computer that aren't paired; `has`: the extension is already loaded in it. */
  unpaired?: { name: string; dir: string; email?: string; has: boolean }[]
}

export interface HubInfo {
  /** What the hub understands, for the `sb` command: 2 adds read and type, 3 resources, 4 pause and memory per line, 5 modes, specs and temperatures, 6 terminals over SSH, 7 putting removed lines back, 8 resync on request, 9 resuming several lines in turn (resumeMany), 10 focus mode and a memory budget Windows lines and WSL share, 11 night mode, 12 where a paused line's conversation left off (chatGlance), 13 pinned lines, 14 the Chrome extension (browser bridge), 20 Chrome profiles (browser tools take `profile`, switchboard_chrome a profile). */
  api?: number
  /** Work, gaming or focus mode, when one is on; `modeSetUp` once someone has looked at what they do. */
  mode?: PerfMode
  modeSetUp?: boolean
  hostname: string
  platform: NodeJS.Platform | string
  version: string
  /** True when this client runs on the hub machine itself. */
  local: boolean
  remoteClients: number
  /** Your scheduled lines, soonest first. */
  schedules?: ScheduleInfo[]
  /** This computer can be restarted from Switchboard (Windows, macOS, Linux). */
  canRestart?: boolean
  /** A Mac with FileVault on: a restart can come back signed in, given the account's password (admin). */
  fileVault?: boolean
  /** Devices connected over the tailnet right now (admin, on the hub machine only). */
  devices?: { device: string; who?: string; since: number }[]
  /** Switchboard's Chrome extension: paired browsers and the pairing code, for the managing profile on this computer. */
  browser?: BrowserInfo
  remote: RemoteStatus
  homeDir: string
  /** Set when lines run through Windows ConPTY: terminals showing them pass it to xterm.js. */
  windowsPty?: { backend: 'conpty'; buildNumber: number }
  /** Web Push: the key phones subscribe with (VAPID). */
  push?: { publicKey: string }
  /** Devices on your Tailscale account can pair by typing a PIN. */
  pairPin?: boolean
  /** This client is one of the owner's own devices, let in without a prompt (trustOwnDevices). */
  ownDevice?: boolean
  /**
   * The host passkeys work on (the hub's Tailscale HTTPS name), when they do. A page opened at
   * another address, or over plain HTTP, can't use them.
   */
  passkeyRp?: string
  /** The desktop app is running on the hub machine (screen sharing, screenshots). */
  desktop: boolean
  /** The hub passes screenshots on to the desktop app (`sb screenshot`). */
  snip?: boolean
  /** Remote control of the screen works on this OS (view-only otherwise). */
  screenControl: boolean
  autoContinue: boolean
  options: HubOptionsInfo
  /** Local ports published on the tailnet. */
  ports: SharedPort[]
  /** Lines running on the hub, across every profile. */
  live: number
  /** Problems in agents.yaml, for the Agents settings. */
  catalogErrors: string[]
  /** Ticket for image URLs (`/shot/...?k=`), bound to the signed-in person. */
  ticket?: string
  /** This PC's sign-in screen page (Switchboard Host, Windows): reachable before anyone signs in. */
  signin?: string
}

/** Switchboard Host on this PC, for its settings (desktop app only). */
export interface HostState {
  /** Windows only. */
  supported: boolean
  installed?: boolean
  running?: boolean
  version?: string
  /** Installed from another version of the app: update it to match. */
  outdated?: boolean
  mode?: 'serve' | 'direct'
  /** Someone is signed in to the PC right now. */
  signedIn?: boolean
  /** Tailscale's "Run unattended": needed for anything to reach the PC before sign-in. */
  unattended?: boolean
}

/** A file copied on the computer being shared, offered to the viewer for download. */
export interface ClipFile {
  name: string
  size: number
  /** Download path on the hub (`/clip/<id>/<name>`), good for a few minutes. */
  url: string
}

export interface HistoryHit {
  sessionId: string
  personId: string
  title: string
  name: string
  kind: AgentKind
  project?: string
  at: number
  line: number
  text: string
  /** Character ranges of the match in `text`. */
  marks: [number, number][]
}

export interface HistoryPage {
  sessionId: string
  title: string
  from: number
  lines: string[]
  total: number
}

/** How a scaled screenshot maps back to the screen: physical = origin + point × scale. */
export interface ShotMeta {
  w: number
  h: number
  ox: number
  oy: number
  sx: number
  sy: number
}

/**
 * A page in a paired Chrome waiting on a passkey (WebAuthn) prompt. Windows shows that prompt in a
 * dialog remote input can't reach; the page's request can still be cancelled from Switchboard.
 */
export interface PasskeyPrompt {
  /** Switchboard's id for it, for `screenPasskeyCancel`. */
  id: string
  /** The site asking, e.g. `https://example.com`. */
  site: string
  /** `get`: signing in with a passkey; `create`: making one. */
  kind: 'get' | 'create'
  /** The Chrome profile, when more than one is paired. */
  browser?: string
  /** The line whose tab it is, when an agent's. */
  line?: string
  /** When the page asked. */
  at: number
}

/** A monitor on the hub computer. */
export interface ScreenDisplay {
  id: string
  label: string
  width: number
  height: number
  primary: boolean
  /** Where it sits on the virtual screen (Windows), as fractions: for Switchboard Host's input (shared/host-input.ts). */
  virt?: { x: number; y: number; w: number; h: number }
}

/** Input from a remote-screen viewer. Moves are relative, like a trackpad. */
export type ScreenInput =
  | { k: 'move'; dx: number; dy: number }
  /** Put the pointer at a point on the shared monitor, as fractions of its width and height (0–1). */
  | { k: 'to'; x: number; y: number }
  | { k: 'button'; b: 'left' | 'right' | 'middle' | 'back' | 'forward'; down: boolean }
  | { k: 'click'; b: 'left' | 'right'; double?: boolean }
  /** In thirds of a wheel notch; fractions scroll smoothly. */
  | { k: 'scroll'; dy: number; dx?: number }
  | { k: 'text'; s: string }
  | { k: 'key'; key: string; mods?: ('ctrl' | 'alt' | 'shift' | 'win')[] }
  /** A physical key going down or up, by set-1 scancode (`ext` for the E0 keys): what games read. */
  | { k: 'kb'; sc: number; ext?: boolean; down: boolean }
  /** Let go of every mouse button and key the viewer still holds down (after a dropped connection, or Reconnect). */
  | { k: 'release' }
  /**
   * Direct mouse mode: keep this computer's own pointer out of the picture while the viewer drives it
   * (`hide`), or show it again. The viewer's own pointer takes its shape instead (see shared/cursor.ts).
   */
  | { k: 'cursor'; hide: boolean }

/** How the remote screen is streamed. Chosen on the viewer, applied on the computer being shared. */
export interface StreamSettings {
  /** balanced: desktop work; gaming: frame rate first, with sound, and a click captures the mouse. */
  mode: 'balanced' | 'gaming'
  /** Chroma: 420 is hardware-encoded WebRTC video; 444 is full color (crisp text), encoded on the CPU. */
  color: '420' | '444'
  /** Height to stream at: 0 = the monitor's own, -1 = fit this device's screen, else 2160, 1440, 1080 or 720 (never upscaled). */
  res: number
  fps: number
  /** Megabits a second; 0 = automatic. */
  mbps: number
  codec: 'auto' | 'h264' | 'av1' | 'vp9'
  /** Send the computer's sound too (Windows). */
  audio: boolean
  /** This device's screen in physical pixels, for res = -1. */
  fit?: { w: number; h: number }
}

/** What a viewer that can take a peer-to-peer stream sends when it starts viewing. */
export interface StreamStart {
  settings: StreamSettings
  /** Video codecs this device can decode (`video/H264`, `video/AV1`…). */
  recv: string[]
  /** It can decode 4:4:4 (VP9 profile 1 or AV1 High) for Sharp text. */
  sharp: boolean
}

/** Setting up the peer-to-peer stream, relayed by the hub between the viewer and the computer. */
export type StreamSignal =
  | { kind: 'offer' | 'answer'; sdp: string }
  | { kind: 'ice'; c: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null }
  /** The direct connection didn't work: go back to pictures over the hub. */
  | { kind: 'fallback'; reason?: string }

/** Whether the computer can take controllers: ok, needs the ViGEmBus driver installed, or not on this OS. */
export type PadSupport = 'ok' | 'driver' | 'unsupported'

/** One controller as an Xbox 360 pad report: XInput button bits, triggers 0–255, sticks ±32767 (Y up). */
export interface PadState {
  i: number
  b: number
  lt: number
  rt: number
  lx: number
  ly: number
  rx: number
  ry: number
}

export type ClientMsg =
  /** `ticket` (from an earlier sign-in on this device) skips the PIN after a reconnect. */
  /** `line`: `sb` inside a line signs in as that line's owner, with the line's own key. */
  | { t: 'signIn'; personId: string; pin?: string; ticket?: string; line?: { id: string; key: string }; passkey?: PasskeyAssertion }
  /** A challenge for signing in to this profile with a passkey, asked for before the tap (Safari needs the tap to call Face ID directly). */
  | { t: 'passkeyChallenge'; personId: string }
  /** Adding a passkey on this device: the profile's PIN, typed now. Answered with `passkeyCreate`. */
  | { t: 'passkeyStart'; rid: number; pin: string }
  | { t: 'passkeyAdd'; rid: number; credential: { id: string; attestationObject: string; clientDataJSON: string } }
  | { t: 'passkeyRemove'; id: string; /** The profile's PIN: a session a passkey opened mustn't clear the way to the PIN. */ pin?: string }
  | { t: 'signOut' }
  /**
   * `model` / `effort` are passed to agents that take them at start (agents.yaml `model`, `effort`);
   * `worktree` (a branch, with `projectId`) opens it in that branch's worktree, made if needed.
   * `general` opens it in General, a folder for questions that aren't about a project; `research` in Research,
   * with the research MCP servers. `prompt` is typed in once the agent is ready.
   */
  | { t: 'create'; rid: number; profileId?: string; cwd?: string; projectId?: string; general?: boolean; research?: boolean; prompt?: string; cols: number; rows: number; model?: string; effort?: string; worktree?: string; parent?: LineProof
      /** `local`: a WSL project's line on Windows itself, in the same folder (hub API 13). */
      side?: 'local'
      /** Windows Claude Code with Claude in Chrome on, in the project's folder as Windows sees it (hub API 13). */
      chrome?: boolean
      /** With `chrome`: the Chrome profile (name or account) to work in, through Switchboard's own extension there. Hub API 20. */
      browserProfile?: string }
  /** Another line like this one: same agent, same folder; `fork` starts it with a copy of this line's conversation. */
  | { t: 'duplicate'; rid: number; id: string; fork?: boolean; parent?: LineProof }
  | { t: 'attach'; id: string; cols: number; rows: number }
  | { t: 'detach'; id: string }
  | { t: 'input'; id: string; data: string }
  | { t: 'resize'; id: string; cols: number; rows: number }
  | { t: 'kill'; id: string }
  /** End it to free its memory, keeping it marked as paused; `resume` brings its conversation back. */
  | { t: 'pause'; id: string }
  /** Pause every line of yours that has nothing running and no question open. Answered with `done`, saying what it freed. */
  | { t: 'pauseIdle'; rid: number }
  /** The WSL menu, admin at the hub's computer only. `check` asks wsl.exe (else only line counts); `report` adds text for a bug report. */
  | { t: 'wslStatus'; rid: number; check?: boolean; report?: boolean }
  /** `wsl --shutdown`, pausing the lines that can resume first; `start` wakes it again. Answered with `done`. */
  | { t: 'wslRestart'; rid: number; start: boolean }
  | { t: 'restart'; id: string }
  /** Start an ended line again, picking its conversation back up. */
  | { t: 'resume'; id: string }
  /** Start these ended or paused lines again one at a time (a burst of WSL starts is what WSL falls over on). */
  | { t: 'resumeMany'; ids: string[] }
  | { t: 'remove'; id: string }
  | { t: 'rename'; id: string; title: string }
  /** Keep a line at the top of the sidebar, or let it go back to its group (hub API 13). */
  | { t: 'pin'; id: string; pinned: boolean }
  | { t: 'setName'; id: string; name: string; rid?: number }
  /** What this window has in front: `visible` when it also has the keyboard, `hidden` when nobody can see it (minimised, behind a game). */
  | { t: 'focus'; id: string | null; visible: boolean; hidden?: boolean }
  /** Hand a line's work to another agent in the same project. */
  | { t: 'continue'; id: string; to: string }
  /** `@name message`: send text to another line in the project, starting it if needed. */
  | { t: 'send'; rid: number; to: string; text: string; from?: string; projectId?: string; attach?: boolean; as?: string }
  /** Plain text of a line's last `lines` lines (the `sb read` command). */
  | { t: 'read'; rid: number; id: string; lines?: number }
  /**
   * Type into a line (`sb type`, `sb send` from outside Switchboard). `submit` presses Enter after it
   * once the line is ready; `as` names an outside agent, so the line is told the text isn't from the user.
   */
  | { t: 'type'; rid: number; id: string; text: string; submit?: boolean; as?: string; task?: boolean }
  /**
   * Follow a line's conversation as it happens (the chat view). Answered with `chatFeed`, then again
   * on each change. `earlier` asks for a longer stretch of it.
   */
  | { t: 'chatWatch'; id: string; earlier?: boolean }
  | { t: 'chatUnwatch'; id: string }
  /**
   * Send a message from the chat view: typed into the agent right away, even while it works. `files`
   * are ids from `/upload`; `voice` marks it as spoken, `brief` asks for an answer that's short enough to hear.
   */
  | { t: 'say'; rid: number; id: string; text: string; files?: string[]; voice?: boolean; brief?: boolean }
  /** Pick option `n` (1-based) of the question on a line's screen; `label` proves it's the one you saw. */
  | { t: 'answer'; rid: number; id: string; n: number; label: string }
  | { t: 'dismissLimit'; id: string }
  /** Switch a line whose model ran out to the model its limit bar offers (`/model`), and carry on. */
  | { t: 'switchModel'; id: string }
  | { t: 'historySearch'; rid: number; q: string; everyone?: boolean }
  /** Past conversations; with `projectId` or `sessionId`, only those in that project's (or line's) folder. */
  | { t: 'chats'; rid: number; q?: string; deep?: boolean; projectId?: string; sessionId?: string }
  | { t: 'remoteProbe'; rid: number; url: string }
  | { t: 'machines'; rid: number; fresh?: boolean }
  /**
   * A line on another of your computers (hub API 21): its Switchboard starts it and types the
   * prompt. `sendIds` are `sends` jobs to that computer whose files go with it (waited for first).
   * Answered with `peerOpened`.
   */
  | { t: 'peerOpen'; rid: number; to: string; prompt: string; agent?: string; project?: string; name?: string; model?: string; effort?: string; sendIds?: string[]; parent?: LineProof }
  /** The screen of a line opened with `peerOpen` (answered with `peerScreen`). */
  | { t: 'peerRead'; rid: number; to: string; id: string; lines?: number }
  /** The computers this one's ssh config names, and a terminal on one of them (answered with `created`). Only from the hub's own computer. */
  | { t: 'sshHosts'; rid: number }
  /** Your Inbox of drops: what's in it, text to add, items to remove (hub API 14). Files go over HTTP (POST /drops). */
  | { t: 'drops'; rid?: number }
  | { t: 'dropAdd'; rid?: number; text: string; from?: string; device?: string }
  | { t: 'dropRemove'; ids: string[] }
  /** Keys for an iPhone Shortcut that sends to your Inbox (POST /drop); a new one is shown once. */
  | { t: 'dropKeys'; rid: number }
  | { t: 'dropKeyCreate'; rid: number; label: string }
  | { t: 'dropKeyRemove'; rid: number; id: string }
  /** Files on their way to your other devices; answered with `sends`, which also comes on every change. */
  | { t: 'sends'; rid: number }
  /** Send Inbox items to another of your devices by its name in Machines. Answered with `done`. */
  | { t: 'sendDrops'; rid: number; to: string; ids: string[] }
  | { t: 'sendCancel'; id: string }
  | { t: 'sendResume'; id: string }
  | { t: 'sendDismiss'; id: string }
  /** Route this computer's internet through home (an exit node), or stop. `prefer`: the one to use while it's online. Answered with `done`. */
  | { t: 'routeHome'; rid: number; on: boolean; prefer?: string }
  /** Switch "Use Tailscale subnets" with where this computer is (off at home, on away), or stop. Answered with `done`. */
  | { t: 'homeRoutes'; rid: number; on: boolean }
  /** MCP servers and skills on both sides of this computer, all or matching `query` (hub API 13). */
  | { t: 'toolSearch'; rid: number; query?: string; projectId?: string }
  | { t: 'openSsh'; rid: number; host: string; where: 'local' | 'wsl'; cols: number; rows: number }
  /** Whether other agents may read a terminal on another computer and type in it. */
  | { t: 'sshAgents'; id: string; on: boolean }
  /** Load a model on an LM Studio server, in place of the one loaded there now. Only the user, never `sb`. */
  | { t: 'remoteLoad'; rid: number; url: string; model: string }
  | { t: 'remoteAdd'; rid: number; url: string; model: string; name: string; context?: number; label?: string }
  /** Open a past chat in a new line; with `into`, switch that line to it when it can (same agent, side and folder). */
  | { t: 'chatResume'; rid: number; agent: string; where: string; id: string; into?: string }
  /** `fresh`: start the agent there without the conversation or a brief. */
  | { t: 'switchSide'; rid: number; id: string; fresh?: boolean }
  /** The lines this line opened, also ones no longer in the sidebar. Without an id: every line's. */
  | { t: 'children'; rid: number; id?: string }
  /** Lines that were taken off the list, newest first. */
  | { t: 'removed'; rid: number }
  /** Put these back in the list, ended: nothing starts until you resume one. */
  | { t: 'bringBack'; rid: number; ids: string[] }
  /** Forget every removed line. Their conversations stay with the agents. */
  | { t: 'forgetRemoved'; rid: number }
  /** Open PowerShell as administrator in a window of its own on the computer (Windows asks first). */
  | { t: 'adminShell'; rid: number; id?: string }
  | { t: 'runInChrome'; rid: number; id: string }
  | { t: 'historyRead'; rid: number; sessionId: string; line: number }
  | { t: 'removeShot'; id: string; shotId: string }
  /** Links, files and folders in a line's output (the Files and links panel). */
  | { t: 'openables'; rid: number; id: string }
  /** One path or link the user clicked in a line's terminal: resolved and checked. */
  | { t: 'openPath'; rid: number; id: string; text: string }
  /** Your lines again, as they are now; the answer also proves the connection still works. `sessions`, then `done`. */
  | { t: 'refresh'; rid: number }
  /** What the computer is made of, and the modes (Settings → Performance). */
  | { t: 'specs'; rid: number }
  /** The newest entries of Switchboard's own logs (the hub's and the desktop app's). Answered with `logs`. */
  | { t: 'logs'; rid: number; lines?: number; problems?: boolean }
  /** Something went wrong in a window or on a phone: into the hub's log, so there's one place to look. */
  | { t: 'clientLog'; text: string; level?: 'warn' }
  /** Set up or remove the processor's temperature sensor (Windows). Its administrator prompt shows on that computer. */
  | { t: 'cpuSensor'; rid: number; on: boolean }
  | { t: 'perf'; rid: number }
  /** Switch modes, or change what one does: `items` by id, `apps` the programs to close. */
  | { t: 'setPerf'; rid: number; mode?: PerfMode; which?: PerfOn; items?: Record<string, boolean>; apps?: string[] }
  /** The web page of the git remote a line's folder has. */
  | { t: 'repo'; rid: number; id: string }
  /** A line's folder, as a path programs on the hub computer can open (WSL's through its Windows share). */
  | { t: 'folder'; rid: number; id: string }
  /** The file editor. `path` is below the line's own folder, with `/` between names ('' is the folder itself). */
  | { t: 'files'; rid: number; id: string; path: string }
  | { t: 'fileIndex'; rid: number; id: string }
  /** `known`: the version this device has; the answer is `same` when it's still that. */
  | { t: 'fileRead'; rid: number; id: string; path: string; known?: string }
  /** `base`: the version the edit started from; null creates the file. */
  | { t: 'fileSave'; rid: number; id: string; path: string; text: string; eol: Eol; enc: Encoding; base: string | null }
  | { t: 'saveProfiles'; profiles: Profile[]; defaultProfileId: string }
  | { t: 'rescan' }
  | { t: 'setRemote'; enabled: boolean; mode?: RemoteMode }
  | { t: 'resetPairing' }
  | { t: 'scanProjects'; ifOlderThan?: number }
  | { t: 'saveProjectRoots'; roots: ProjectRoot[] }
  | { t: 'discoverProjects' }
  | { t: 'stopDiscovery' }
  | { t: 'addFoundProjects'; rid: number; items: { where: ProjectWhere; path: string }[] }
  /** Open a project, or the folder a line runs in, in a code editor on the hub machine. */
  | { t: 'openEditor'; projectId?: string; sessionId?: string; editorId?: string }
  | { t: 'savePerson'; person: { id?: string; name: string; color: string; shareHistory?: boolean } }
  | { t: 'removePerson'; personId: string }
  | { t: 'setPin'; pin: string | null; /** Asked for when the profile has passkeys. */ current?: string }
  | { t: 'setPairPin'; pin: string | null }
  /** No `pin`: pair as one of your own devices, which that machine lets in without one (trustOwnDevices). */
  | { t: 'pairRemote'; rid: number; url: string; pin?: string }
  /** Count what "Send my setup to…" would send. */
  | { t: 'setupPreview'; rid: number; keys: boolean }
  /** Send this machine's skills, plugins and MCP servers to another paired Switchboard. */
  | { t: 'sendSetup'; rid: number; url: string; token: string; keys: boolean; pin?: string }
  | { t: 'setAutoContinue'; on: boolean }
  | { t: 'installSkills' }
  | { t: 'shutdown' }
  /** Restart the computer this hub runs on, or (with url and token, admin) a paired one. Answered with `done`. */
  | { t: 'restartComputer'; rid: number; url?: string; token?: string; pin?: string; authPassword?: string }
  /** Wake a sleeping machine from the Machines list by its tailnet name. Answered with `done`. */
  | { t: 'wake'; rid: number; name: string }
  /**
   * Unlock a Mac's FileVault disk after a restart (macOS 26+), typed in over ssh by a computer on
   * its home network. The password isn't stored or logged anywhere. Answered with `done`.
   */
  | { t: 'unlockMachine'; rid: number; name: string; password: string }
  /** Add or change a schedule (no id: a new one). Answered with `done`. */
  | { t: 'saveSchedule'; rid: number; schedule: Omit<ScheduleInfo, 'id' | 'createdAt' | 'nextAt' | 'lastRunAt' | 'lastLineId' | 'done' | 'projectName'> & { id?: string } }
  | { t: 'pauseSchedule'; rid: number; id: string; paused: boolean }
  | { t: 'deleteSchedule'; rid: number; id: string }
  /** Run a schedule now, once, without changing when it runs next. Answered with `done` and the line's id. */
  | { t: 'runSchedule'; rid: number; id: string }
  /** `resume`: the same device asking again by itself (after its connection dropped), not a new request. */
  | { t: 'screen'; action: 'start' | 'stop'; device?: { id: string; name: string }; stream?: StreamStart; resume?: boolean }
  /** Peer-to-peer stream setup: from the viewer to the computer, or (desktop app) back. */
  | { t: 'screenSignal'; s: StreamSignal }
  | { t: 'gitRefs'; rid: number; id: string }
  | { t: 'gitSwitch'; rid: number; id: string; branch: string; create?: boolean; remote?: string }
  | { t: 'gitWorktree'; rid: number; id: string; path?: string; branch?: string; mode: 'move' | 'new' }
  | { t: 'activity'; rid: number }
  | { t: 'stopAll'; everyone?: boolean }
  | { t: 'screenAck' }
  | { t: 'screenInput'; e: ScreenInput }
  /** Clipboard text from the viewer for the computer; `paste` also presses Ctrl+V there once it's set. */
  | { t: 'screenClip'; text: string; paste?: boolean }
  /** Pick which monitor the remote screen shows. */
  | { t: 'screenPick'; display: string }
  /** Cancel a page's passkey request (a `PasskeyPrompt` the screen message listed). Windows may leave its dialog open. */
  | { t: 'screenPasskeyCancel'; id: string }
  /** Close Windows' passkey or sign-in dialog in front, through Switchboard Host (when the screen message says `dismiss`). */
  | { t: 'screenDismiss' }
  /** The viewer started or stopped sending input through Switchboard Host (an admin window or the secure screen in front), for Activity. */
  | { t: 'screenHost'; on: boolean; why?: 'guarded' | 'secure' }
  | { t: 'setup'; rid: number }
  /** Open a line that installs an agent (`install`) or signs in to it (`login`). */
  | { t: 'setupRun'; rid: number; action: 'install' | 'login' | 'basic' | 'update'; id: string; where?: 'local' | 'wsl'; profileId?: string; cols: number; rows: number; ids?: string[] }
  /** Add another account for an agent: a new line with its own config folder. */
  | { t: 'addAccount'; rid: number; agent: string; label?: string }
  | { t: 'saveTools'; tools: SharedTool[] }
  | { t: 'adoptTool'; id: string; agents: string[] }
  | {
      t: 'setOptions'
      options: Partial<Omit<HubOptionsInfo, 'telegram' | 'research' | 'spentToday' | 'approvals' | 'voice'>> & {
        telegram?: Partial<Pick<HubOptionsInfo['telegram'], 'events' | 'replies'>>
        approvals?: Partial<Omit<HubOptionsInfo['approvals'], 'rules'>> & { rules?: Partial<Record<ApprovalRule, boolean>> }
        /** Server id → on/off; a key of '' removes it. */
        research?: { servers?: Record<string, boolean>; keys?: Partial<Record<ResearchKey, string>> }
        /** A key of '' removes it. */
        voice?: { url?: string; key?: string; model?: string }
      }
    }
  /** Your answer to a risky step (from any of your devices). */
  /** `scope: 'line'` (a site in Chrome, where `wide` was offered): every site, until the line ends. */
  | { t: 'approve'; id: string; allow: boolean; scope?: 'line' }
  /** Chrome extension: show a pairing code, take it back, or forget a paired browser (managing profile, this computer). */
  | { t: 'browserPair'; action: 'start' | 'cancel' }
  | { t: 'browserForget'; id: string }
  /** How a connected browser takes agents' input (managing profile, this computer). */
  | { t: 'browserMode'; id: string; mode: BrowserMode }
  /** Whether lines ask for each site there, and the list that always asks (`null`: the default). Managing profile, this computer, PIN. */
  | { t: 'browserSites'; id: string; sites: BrowserSites }
  | { t: 'browserAlwaysAsk'; rid: number; list: string[] | null }
  /** Notifications on this device while Switchboard is closed (Web Push). */
  | { t: 'pushSubscribe'; rid: number; sub: { endpoint: string; keys: { p256dh: string; auth: string } }; device: string }
  | { t: 'pushDevices'; rid: number }
  | { t: 'pushRemove'; rid: number; id: string }
  | { t: 'pushTest' }
  /** How much your agents' chats and caches take on this computer. */
  | { t: 'storage'; rid: number }
  /** Delete one sign-in's chats older than `days` (0: all of them). */
  | { t: 'purgeChats'; rid: number; key: string; days: number }
  | { t: 'clearCaches'; rid: number }
  /** What deleting a chat, or a project's chats, would take (hub API 18). Changes nothing. */
  | { t: 'deletePlan'; rid: number; what: DeleteChats }
  /**
   * Delete what a plan showed, with the related chats picked from it. From a line, it waits for your
   * OK. `typed`: `sb` outside any line, where a person (or their own script) said yes; refused without it.
   */
  | { t: 'deleteChats'; rid: number; plan: string; also?: ChatRef[]; typed?: boolean }
  /** Forget these removed lines for good: last screens and saved output too (hub API 18). From a line, it waits for your OK. */
  | { t: 'forgetLines'; rid: number; ids: string[]; typed?: boolean }
  /** The memory caps on agents, and what they use now. */
  | { t: 'memory'; rid: number }
  /** Change a memory cap, in GB (0 = none). Answers with the new state. */
  | { t: 'setMemory'; rid: number; windowsGb?: number; wslGb?: number; sharedGb?: number }
  /** How busy the computer is now (hub API 3). */
  | { t: 'resources'; rid: number; busy?: boolean }
  /** Keep sending it every few seconds (`resources` without a rid), until turned off or disconnected. */
  | { t: 'watchResources'; on: boolean }
  | { t: 'telegramLink'; rid: number; token: string }
  | { t: 'telegramUnlink' }
  | { t: 'telegramTest'; rid: number }
  | { t: 'pairInviteTelegram'; rid: number }
  | { t: 'tailscaleFix'; rid: number; step: 'login' | 'up' }
  | { t: 'chatGlance'; rid: number; id: string }
  | {
      t: 'chatRead'
      rid: number
      /** The chat (as in the list), or a line whose conversation to read. */
      agent?: string
      where?: string
      id?: string
      sessionId?: string
      q?: string
      from?: number
      count?: number
      around?: number
      chars?: number
    }
  | { t: 'localServer'; rid: number; action: 'start' | 'stop' }
  /** `sb screenshot`: take one through the desktop app, or (`list`) name the screens. `line`: run inside that line (an agent). */
  | { t: 'snip'; rid: number; req?: SnipRequest; list?: boolean; line?: { id: string; key: string } }
  | { t: 'sharePort'; rid: number; port: number; on: boolean }
  // ── From the desktop app on the hub machine ──
  | { t: 'desktopShot'; rid: number; data?: string; error?: string; meta?: ShotMeta }
  /** `control`: the viewer can drive this computer (a Mac once Accessibility allows it); left out by older apps, which meant Windows. */
  | { t: 'screenState'; viewing: boolean; error?: string; displays?: ScreenDisplay[]; display?: string; rtc?: boolean; audio?: boolean; pads?: PadSupport; secure?: boolean; guarded?: ProtectedWindow; dismiss?: boolean; control?: boolean }
  /** What closing Windows' dialog through Switchboard Host did. */
  | { t: 'screenDismissed'; closed?: number; error?: string }
  /** The computer's clipboard changed while shared: its text, or the files copied in Explorer (full paths). */
  | { t: 'screenClipOut'; text?: string; files?: string[] }
  /**
   * Where the pointer is on the shared monitor (fractions; outside 0–1 when it's on another one), its
   * shape, and whether it's blanked for a Direct-mode viewer (sent by apps that can blank it).
   */
  | { t: 'screenCursor'; x: number; y: number; shape?: CursorShape; hidden?: boolean }
  /** A screenshot the hub asked for (`snipRun`), or the screens. */
  | { t: 'snipDone'; rid: number; result?: SnipResult; displays?: SnipScreen[] }

/** A screen as `sb screenshot --list` shows it: `n` counts from the left, from 1. */
export interface SnipScreen {
  n: number
  id: string
  label: string
  w: number
  h: number
  primary?: boolean
}

export type HubMsg =
  | { t: 'welcome'; hub: HubInfo; people: PersonInfo[]; me: PersonInfo | null; agents: AgentDef[]; profiles: Profile[]; defaultProfileId: string; sessions: SessionInfo[] }
  | { t: 'hub'; hub: HubInfo }
  | { t: 'people'; people: PersonInfo[]; me: PersonInfo | null }
  | { t: 'profiles'; profiles: Profile[]; defaultProfileId: string; agents: AgentDef[] }
  | { t: 'sessions'; sessions: SessionInfo[] }
  /** Your risky steps waiting for an answer (the whole list, each time it changes). */
  | { t: 'approvals'; list: ApprovalInfo[] }
  /** Usage of each of your sign-ins (the whole list, each time it changes). */
  | { t: 'usage'; list: UsageInfo[] }
  | { t: 'storage'; rid: number; rows: StorageRow[]; message?: string }
  | { t: 'memory'; rid: number; info: MemoryInfo }
  | { t: 'resources'; rid?: number; info: ResourceInfo }
  | { t: 'openables'; rid: number; items: Openable[] }
  | { t: 'repo'; rid: number; page: RepoPage | null }
  | { t: 'files'; rid: number; entries: FileEntry[] }
  | { t: 'fileIndex'; rid: number; paths: string[] }
  | { t: 'fileRead'; rid: number; file: FileRead }
  | { t: 'fileSaved'; rid: number; result: FileSaved }
  | { t: 'pushDevices'; rid: number; list: PushDevice[] }
  | { t: 'session'; session: SessionInfo }
  | { t: 'gone'; id: string }
  /** Lamp levels, 0..1, for sessions whose level changed. */
  | { t: 'pulse'; levels: Record<string, number> }
  | { t: 'snapshot'; id: string; data: string; cols: number; rows: number }
  /** Another device resized this line: draw at its size until you use it here again. */
  | { t: 'size'; id: string; cols: number; rows: number }
  | { t: 'out'; id: string; data: string }
  | { t: 'created'; rid: number; id: string }
  | { t: 'sent'; rid: number; id: string; name: string }
  | { t: 'text'; rid: number; id: string; lines: string[]; state: SessionState }
  | { t: 'gitRefs'; rid: number; refs: GitRefs }
  | { t: 'gitDone'; rid: number; message: string; id?: string }
  /** Without a `rid`: new entries, or with `all` the whole list again (some were redacted). */
  | { t: 'activity'; rid?: number; entries: ActivityEntry[]; all?: boolean }
  | { t: 'projects'; projects: ProjectsState }
  | { t: 'attention'; id: string; title: string; note?: string }
  | { t: 'shot'; id: string; name: string; shot: Shot }
  | { t: 'history'; rid: number; hits: HistoryHit[]; more: boolean }
  | ({ t: 'chatRead'; rid: number } & ChatRead)
  | { t: 'chatGlance'; rid: number; id: string; glance: ChatGlance | null }
  /**
   * A line's conversation: everything with `reset`, else only new and changed entries. `status` says
   * why it's empty: nothing said yet, or an agent that keeps no conversation Switchboard can read.
   */
  | { t: 'chatFeed'; id: string; status: 'ok' | 'empty' | 'unsupported'; reset: boolean; items: ChatItem[]; more: boolean }
  | { t: 'children'; rid: number; children: ChildLine[] }
  | { t: 'removed'; rid: number; lines: RemovedLine[] }
  /** `missed`: how many couldn't come back, because their conversation is gone. */
  | { t: 'broughtBack'; rid: number; ids: string[]; missed: number }
  | { t: 'folder'; rid: number; path: string }
  | { t: 'specs'; rid: number; specs: SystemSpecs }
  | { t: 'logs'; rid: number; lines: string[]; dir?: string }
  | { t: 'perf'; rid: number; state: PerfState; message?: string }
  | { t: 'chats'; rid: number; chats: ChatInfo[]; partial?: boolean }
  | { t: 'deletePlan'; rid: number; plan: DeletePlan }
  | { t: 'chatsDeleted'; rid: number; result: DeleteResult }
  | { t: 'linesForgotten'; rid: number; count: number; lines: RemovedLine[] }
  | { t: 'machines'; rid: number; machines: MachineInfo[]; error?: string; warnings?: TailnetWarning[]; exit?: ExitState; homeRoutes?: HomeRoutesState }
  | { t: 'sshHosts'; rid: number; hosts: SshHost[] }
  | { t: 'peerOpened'; rid: number; machine: string; id: string; name: string; agent: string; where: string; woke?: boolean }
  | { t: 'peerScreen'; rid: number; machine: string; id: string; name: string; state: string; lines: string[] }
  | { t: 'toolSearch'; rid: number; items: KitItem[]; sides: KitSide[] }
  /** The whole Inbox, after any change (newest first); `added`, what just arrived. */
  | { t: 'drops'; rid?: number; items: DropItem[]; added?: DropItem }
  | { t: 'sends'; rid?: number; jobs: SendJob[] }
  | { t: 'dropKeys'; rid: number; keys: DropKeyInfo[]; created?: { id: string; key: string } }
  | { t: 'wslStatus'; rid: number; status: WslStatus }
  /** `needsPin`: asked without a PIN, and that machine wants one (or its pairing link). */
  | { t: 'pairRemote'; rid: number; token?: string; error?: string; needsPin?: boolean }
  | { t: 'setupPreview'; rid: number; summary?: SetupSummary; error?: string }
  | { t: 'setupProgress'; rid: number; text: string }
  | { t: 'sendSetup'; rid: number; report?: SetupReport; error?: string; needsPin?: boolean }
  | { t: 'remoteModels'; rid: number; url: string; label?: string; models: ServedModel[] }
  | { t: 'historyPage'; rid: number; page: HistoryPage | null }
  /** `action: 'wsl'`: WSL stopped answering; the window offers to restart it. */
  | { t: 'notice'; message: string; action?: 'wsl' }
  | { t: 'error'; message: string; rid?: number }
  /** The PIN was wrong, or too many tries. */
  | { t: 'signInFailed'; message: string; wait?: number; passkey?: boolean }
  | { t: 'passkeyChallenge'; personId: string; options?: PasskeyOptions; error?: string }
  | { t: 'passkeyCreate'; rid: number; options?: PasskeyOptions; error?: string }
  | {
      t: 'screen'
      viewing: boolean
      error?: string
      control: boolean
      displays?: ScreenDisplay[]
      display?: string
      rtc?: boolean
      audio?: boolean
      pads?: PadSupport
      secure?: boolean
      /** The window in front is out of remote input's reach (Windows drops it): what it is. */
      guarded?: ProtectedWindow
      /** Pages in paired Chrome profiles waiting on a passkey prompt, which can be cancelled from here. */
      passkeys?: PasskeyPrompt[]
      /** Switchboard Host can close the window in front (Windows' passkey or sign-in dialog). */
      dismiss?: boolean
    }
  /** What closing Windows' dialog did: how many closed, or why it couldn't. */
  | { t: 'screenDismissed'; closed?: number; error?: string }
  /** The shared computer's clipboard: text, or files to download. */
  | { t: 'screenClip'; text?: string; files?: ClipFile[] }
  | { t: 'screenSignal'; s: StreamSignal }
  | { t: 'screenCursor'; x: number; y: number; shape?: CursorShape; hidden?: boolean }
  | { t: 'setup'; rid: number; setup: SetupState }
  /** `needsPin`: nothing was done; the other machine asks for the PIN of its admin's profile. */
  | { t: 'done'; rid: number; message?: string; id?: string; held?: string; needsPin?: boolean }
  | { t: 'discovery'; state: DiscoveryState }
  | { t: 'snip'; rid: number; result?: SnipResult; displays?: SnipScreen[] }
  // ── To the desktop app on the hub machine ──
  | { t: 'desktopShot'; rid: number; maxWidth?: number }
  /** Take a screenshot (`sb screenshot`), or list the screens. */
  | { t: 'snipRun'; rid: number; req?: SnipRequest; list?: boolean }
  /** Agent desktop control: move to a point in physical pixels, then do `e`. */
  | { t: 'desktopInput'; x?: number; y?: number; e?: ScreenInput }
  /** `trusted`: one of the owner's own devices (trustOwnDevices), shown the screen without asking. */
  | { t: 'screenStart'; device: { id: string; name: string }; stream?: StreamStart; trusted?: boolean }
  /** `byViewer`: Stop was pressed there, so it asks again next time (not a dropped connection). */
  | { t: 'screenStop'; byViewer?: boolean }
  /** Stop always allowing this device: its passkey was removed, or the PIN changed. */
  | { t: 'screenForget'; id: string }
  /** Pairing was reset: always allow no device. */
  | { t: 'screenForgetAll' }
  | { t: 'screenPick'; display: string }
  /** The viewer asked to close Windows' passkey or sign-in dialog in front (through Switchboard Host). */
  | { t: 'screenDismiss' }
  | { t: 'screenInput'; e: ScreenInput }
  | { t: 'screenAck' }
  /** Clipboard text from the viewer: set it here (and press Ctrl+V when `paste`). */
  | { t: 'screenClipIn'; text: string; paste?: boolean }
  /** A file from the viewer was saved here. */
  | { t: 'screenFile'; name: string; path: string; from: string }

export const CLOSE_UNAUTHORIZED = 4401
