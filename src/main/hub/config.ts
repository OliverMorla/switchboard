import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import type { ApprovalRule, NotifyEvents, Profile, ProjectRoot, RemoteMode } from '../../shared/protocol'
import { defaultRules } from './approvals'
import { defaultResearch, type ResearchStored } from './research'
import { defaultSpeech, type SpeechStored } from './speech'
import { readSafe, writeSafe } from './safefile'
import type { PersonRecord } from './people'
import type { KnownMachine } from './power'
import type { StoredSchedule } from './schedule'

/** One person's own settings. */
export interface Space {
  profiles: Profile[]
  defaultProfileId: string
  /** Folders scanned for projects. Unset until the first scan picks defaults. */
  projectRoots?: ProjectRoot[]
  /** Project id → last time a line was opened in it. */
  projectsOpened?: Record<string, number>
  /** Prompts that open a line by themselves at a set time. */
  schedules?: StoredSchedule[]
  /** Lines added once by an update, so removing one keeps it gone. */
  offered?: string[]
}

export interface HubConfig {
  version: 2
  token: string
  port: number
  httpsPort: number
  remote: { enabled: boolean; mode: RemoteMode }
  people: PersonRecord[]
  spaces: Record<string, Space>
  /** Hand over to the next agent on its own when a line hits its usage limit. */
  autoContinue: boolean
  options: HubOptionsStored
  /** Ports published on the tailnet with `tailscale serve`. */
  sharedPorts: number[]
  /** PIN a device on your Tailscale account types to pair (hashed), instead of scanning the code. */
  pairPin?: { salt: string; hash: string }
  /** Your other machines' network cards (tailnet name → cards), learned while they were on, to wake them. */
  machines?: Record<string, KnownMachine>
  /** "Route through home" is on: keep this computer on an exit node (`prefer` first while it's online). */
  routeHome?: { on: boolean; prefer?: string }
  /**
   * Home-aware "Use Tailscale subnets": off at home, on away (hub/home-routes.ts). `lastSet`: what
   * Switchboard last set it to, so a change made by hand is noticed. `gateways`: each shared
   * network's home gateway MAC, to tell home from a café using the same addresses.
   */
  homeRoutes?: { on: boolean; lastSet?: boolean; gateways?: Record<string, string> }
  /** Pairing was reset while the desktop app was closed: it forgets every “Always allow” screen device when it connects. */
  screenForgetAll?: boolean
}

export interface HubOptionsStored {
  mcp: boolean
  handoffOnWarn: boolean
  catchMentions: boolean
  maxLive: number
  /**
   * Lines running when the hub went down unexpectedly start again on the next start, one at a time.
   * Off (the default since 0.5.3): they come back paused and start when opened or sent something.
   * Starting them all at boot is what WSL broke on (Wsl/Service/E_UNEXPECTED).
   */
  autoResume: boolean
  /** Someone picked autoResume since 0.5.3; before that it's off, whatever was stored. */
  autoResumeChosen?: boolean
  /** Pause a line nobody has used, and that has nothing running, after this many minutes (0 = never). */
  pauseIdleMinutes: number
  /** Before 0.5.3, in hours. Read once, to carry a choice over. */
  pauseIdleHours?: number
  desktopControl: boolean
  /** Agents may drive Chrome through Switchboard's extension, on sites the person allows (browser-bridge.ts). */
  browserControl: boolean
  /**
   * The owner's other computers (their Tailscale account, not tagged) may start lines here and
   * read those lines back (peer-open.ts). Off unless turned on at this computer.
   */
  peerOpen: boolean
  /**
   * The owner's own devices (their Tailscale account, not tagged) pair without a PIN and see the
   * screen without a prompt on this computer, like Parsec with one account. On unless turned off here.
   */
  trustOwnDevices: boolean
  /** Hand over once a sign-in has used this % of a usage window (0 = off). */
  handoffAt: number
  /**
   * Ask before a Claude Code line runs a risky command; denied by itself after `minutes`. Off unless
   * the user turned it on (`chosen`): the agents' own permission modes (Claude Code's auto mode)
   * already decide, and a line left overnight shouldn't stop on a question nobody is there to answer.
   */
  approvals: { enabled: boolean; rules: Record<ApprovalRule, boolean>; minutes: number; chosen?: boolean }
  /** Daily cap on paid API spend, US dollars (0 = none). */
  dailyBudget: number
  /**
   * Most memory every line on Windows may take together, GB (0 = none). Only there once someone
   * picked it; until then it's this computer's default (memory.ts, windowsDefaultFor). WSL's own
   * cap lives in .wslconfig.
   */
  memoryWindowsGb?: number
  /**
   * WSL's size has been settled: Switchboard gave it its default once (or found one already in
   * .wslconfig), or the user picked one. After that only the user changes it.
   */
  wslMemorySet?: boolean
  /**
   * Lines on Windows and WSL share one budget, GB (memory.ts, sharedWindowsLimit); 0: two caps of
   * their own, as above. Left out: this computer's default (sharedDefaultFor) on a PC with WSL.
   */
  memorySharedGb?: number
  /**
   * The shared budget has been written to .wslconfig once. Switching it on for everyone replaced a
   * WSL size people had picked before, on purpose (the owner asked for it, 2026-12-15).
   */
  memorySharedSet?: boolean
  research: ResearchStored
  /** Speech to text for voice mode; the key stays on this computer. */
  voice: SpeechStored
  /** Start lines with the agents' telemetry off (agents.yaml `quiet`). */
  quiet: boolean
  /** The bot token and chat stay on this computer; clients only learn whether it's linked. */
  telegram: { token?: string; chatId?: number; chat?: string; events: NotifyEvents; replies: boolean; offset?: number }
}

export const defaultOptions = (): HubOptionsStored => ({
  mcp: true,
  handoffOnWarn: true,
  catchMentions: true,
  maxLive: 0,
  autoResume: false,
  pauseIdleMinutes: 5,
  desktopControl: false,
  browserControl: false,
  peerOpen: false,
  trustOwnDevices: true,
  handoffAt: 90,
  approvals: { enabled: false, rules: defaultRules(), minutes: 10 },
  dailyBudget: 0,
  research: defaultResearch(),
  voice: defaultSpeech(),
  quiet: true,
  telegram: { events: { attention: true, done: true, limit: true, security: true }, replies: false }
})

/** Fill in options added since the config was written. */
export function withOptions(o: Partial<HubOptionsStored> | undefined): HubOptionsStored {
  const d = defaultOptions()
  const { pauseIdleHours: hours, ...rest } = o ?? {}
  return {
    ...d,
    ...rest,
    // 0.5.3 starts lines paused after a restart: an older "on" (the old default) doesn't carry over.
    autoResume: o?.autoResumeChosen === true && o.autoResume === true,
    // Hours became minutes; an older "never" (the old default) becomes the new 5 minutes.
    pauseIdleMinutes: typeof o?.pauseIdleMinutes === 'number' ? o.pauseIdleMinutes : hours ? hours * 60 : d.pauseIdleMinutes,
    // Before 0.2.3 approvals were on for everyone; only a choice the user made keeps them on.
    approvals: { ...d.approvals, ...o?.approvals, enabled: o?.approvals?.chosen === true && o.approvals.enabled === true, rules: { ...d.approvals.rules, ...o?.approvals?.rules } },
    research: { servers: { ...o?.research?.servers }, keys: { ...o?.research?.keys } },
    voice: { ...d.voice, ...o?.voice },
    telegram: { ...d.telegram, ...o?.telegram, events: { ...d.telegram.events, ...o?.telegram?.events } }
  }
}

export const newToken = (): string => crypto.randomBytes(24).toString('base64url')
export const newId = (): string => crypto.randomBytes(5).toString('hex')

const firstName = (): string => {
  const u = os.userInfo().username || 'You'
  return u.charAt(0).toUpperCase() + u.slice(1)
}

/** Bring an older config up to date. Version 1 had a single person. */
export function migrate(raw: Record<string, unknown> | null): { data: HubConfig; changed: boolean } {
  const base: HubConfig = {
    version: 2,
    token: newToken(),
    port: 47317,
    httpsPort: 7317,
    remote: { enabled: false, mode: 'serve' },
    people: [],
    spaces: {},
    autoContinue: false,
    options: defaultOptions(),
    sharedPorts: []
  }
  if (!raw) return { data: base, changed: true }
  if (raw.version === 2) {
    const r = raw as Partial<HubConfig>
    return { data: { ...base, ...r, options: withOptions(r.options), sharedPorts: Array.isArray(r.sharedPorts) ? r.sharedPorts : [] } as HubConfig, changed: false }
  }

  // v1 → v2: everything belonged to the one person who installed Switchboard.
  const v1 = raw as { token?: string; port?: number; httpsPort?: number; remote?: HubConfig['remote'] } & Partial<Space>
  const admin: PersonRecord = { id: newId(), name: firstName(), color: '#E8875D', admin: true, createdAt: Date.now() }
  return {
    data: {
      ...base,
      token: v1.token ?? base.token,
      port: v1.port ?? base.port,
      httpsPort: v1.httpsPort ?? base.httpsPort,
      remote: v1.remote ?? base.remote,
      people: [admin],
      spaces: {
        [admin.id]: {
          profiles: v1.profiles ?? [],
          defaultProfileId: v1.defaultProfileId ?? '',
          projectRoots: v1.projectRoots,
          projectsOpened: v1.projectsOpened
        }
      }
    },
    changed: true
  }
}

export class ConfigStore {
  readonly file: string
  data: HubConfig

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true })
    this.file = path.join(dataDir, 'switchboard.json')
    const { data, changed } = migrate(this.read())
    this.data = data
    if (!data.people.length) {
      const admin: PersonRecord = { id: newId(), name: firstName(), color: '#E8875D', admin: true, createdAt: Date.now() }
      data.people.push(admin)
      data.spaces[admin.id] = { profiles: [], defaultProfileId: '' }
    }
    if (changed) this.save()
  }

  private read(): Record<string, unknown> | null {
    return readSafe<Record<string, unknown>>(this.file, (v) => !!v && typeof v === 'object' && !Array.isArray(v)) ?? null
  }

  space(personId: string): Space {
    return (this.data.spaces[personId] ??= { profiles: [], defaultProfileId: '' })
  }

  get admin(): PersonRecord {
    return this.data.people.find((p) => p.admin) ?? this.data.people[0]!
  }

  save(): void {
    writeSafe(this.file, JSON.stringify(this.data, null, 2))
  }

  /**
   * Saves twice, so the last good copy (`.bak`) is this state too and doesn't keep what was just
   * taken away (a passkey, an old PIN, an old pairing token).
   */
  saveClean(): void {
    this.save()
    this.save()
  }
}
