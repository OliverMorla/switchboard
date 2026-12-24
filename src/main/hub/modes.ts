import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PerfApp, PerfItem, PerfMode, PerfOn, PerfState } from '../../shared/protocol'
import { spawnWinHelper, type WinHelper } from '../winhelper'
import { diag } from './diag'
import { encoded, psQuote } from './editors'
import { childEnv } from './env'
import { runningDistro } from './memory'

/**
 * Work, gaming and focus mode: a set of changes to this computer that stays until you pick another
 * mode, restarts included. Focus is coding and gaming at once: lines keep working behind the game,
 * and programs you don't need close, NordVPN and Parsec with their services.
 *
 * Every change is one Windows and macOS offer in their own settings, and each can be turned off.
 * What was there before is written to disk before it's changed, and put back when you leave the mode,
 * unless you've changed it yourself since. Security, updates and sound are never touched; networking
 * only by stopping NordVPN, which the owner asked for, and which is put back at once if the internet
 * goes with it.
 */

export interface Sys {
  platform: NodeJS.Platform
  /** This computer's memory, GB. */
  memGb: number
  run(cmd: string, args: string[], ms?: number): Promise<{ ok: boolean; out: string; late?: boolean }>
  /** Run a script as administrator, after the system's own prompt. `late`: nobody answered it in three minutes. */
  elevate(script: string): Promise<'yes' | 'no' | 'late'>
  /** Start a program on its own. */
  launch(file: string): Promise<boolean>
  wait(ms: number): Promise<void>
  /** Does the internet answer? */
  online(): Promise<boolean>
}

/** What modes do with lines; the hub does it. */
export interface Lines {
  /** Memory each line holds now, MB (with everything it started). Left out where it can't be read. */
  weigh?(): Promise<Record<string, number>>
  /** Pause every line that can be picked up again and isn't busy. Says which, and which were busy. */
  pauseIdle(): { paused: string[]; busy: string[] }
  /** Pause these as they become idle: the ones paused, and the ones still busy. */
  pauseDone(ids: string[]): { paused: string[]; busy: string[] }
  resume(ids: string[]): void
  /** Programs of lines on this computer's own side get the processor after everything else, or normally again. */
  calm(on: boolean): Promise<void>
  /** Lines running in WSL. */
  inWsl(): number
  /** Lines running at all. */
  live(): number
}

type On = PerfOn
interface Plan {
  /** What to put back later. Left out: there's nothing to do, and `note` says why. */
  saved?: unknown
  note?: string
}
interface Step {
  id: string
  label: string
  hint: string
  platforms: NodeJS.Platform[]
  /** The modes it belongs to, and whether it's on until you choose. */
  modes: Partial<Record<On, boolean>>
  /** Look first: what's there now, and is there anything to change? */
  plan(): Promise<Plan>
  /** Done once when a mode starts, with nothing to keep in effect. Returns what came of it. */
  once?: () => Promise<string | undefined>
  apply?: (saved: never) => Promise<void>
  undo?: (saved: never) => Promise<void>
  /** Needs an administrator: scripts run together behind one prompt, then `check` looks whether they worked. */
  admin?: {
    on: (saved: never) => string
    off: (saved: never) => string
    check: (saved: never, on: boolean) => Promise<boolean>
    /** After it took: a reason to put it back right away (behind a second prompt), or nothing. */
    after?: (saved: never) => Promise<string | undefined>
    /** After it was put back: anything left to do as you, not as administrator (open a program again). */
    reopen?: (saved: never) => Promise<void>
  }
}

// ── Reading what the tools say ──────────────────────────────────────────────

/** Power plans from `powercfg /list`. Their names are translated, so they're told apart by id first. */
export function parsePlans(out: string): { id: string; name: string; active: boolean }[] {
  return [...out.matchAll(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s+\(([^\r\n]*)\)[ \t]*(\*)?/gi)].map((m) => ({ id: m[1]!.toLowerCase(), name: m[2]!, active: !!m[3] }))
}
const BALANCED = '381b4222-f694-41f0-9685-ff5bb260df2e'
const HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
/** Night mode's own plan: a copy of Balanced, made when the mode starts and deleted when it ends. */
export const NIGHT_PLAN = '5b0a1d3e-9c2f-4e7a-8b61-2f4d6e8a1c09'
/** Processor settings, and "Processor performance boost mode" in them (hidden in Control Panel). */
const SUB_PROCESSOR = '54533251-82be-4824-96c1-47b60b740d00'
const BOOST_MODE = 'be337238-0d82-4146-a960-4f3749d470c7'

/**
 * The plugged-in value of one setting from `powercfg /query`. Its words are translated, so it's read
 * from the end: every answer closes with the plugged-in value, then the battery one.
 */
export function acIndex(out: string): number | null {
  const all = [...out.matchAll(/0x([0-9a-f]{8})\b/gi)]
  return all.length >= 2 ? parseInt(all[all.length - 2]![1]!, 16) : null
}

/**
 * The plan games run best on. Ryzen chips with two halves and 3D cache on only one (7900X3D to
 * 9950X3D) are the exception: Windows keeps a game on the right half only under Balanced.
 */
export function bestPlan(plans: ReturnType<typeof parsePlans>, cpu: string): { id?: string; note?: string } {
  const now = plans.find((p) => p.active)
  if (/\b(79[05]0|99[05]0)X3D/i.test(cpu)) {
    if (now?.id === BALANCED) return { note: 'Already on Balanced, which this processor needs: it keeps games on the half with the 3D cache.' }
    return plans.some((p) => p.id === BALANCED) ? { id: BALANCED } : { note: 'This processor needs the Balanced plan, and this computer doesn’t have it.' }
  }
  const fast = (p: { id: string; name: string }): boolean => p.id === HIGH || /ultimate|high perf/i.test(p.name)
  if (now && fast(now)) return { note: `Already on ${now.name}.` }
  const pick = plans.find((p) => p.id === HIGH) ?? plans.find(fast)
  return pick ? { id: pick.id } : { note: 'This computer has only its own plan, so it stays.' }
}

/** A DWORD in `reg query`'s answer; null when it isn't there. */
export function parseDword(out: string, name: string): number | null {
  const m = new RegExp(`^\\s+${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'im').exec(out)
  return m ? parseInt(m[1]!, 16) : null
}

/**
 * Services that are safe without: Windows works the same, only these do less. Nothing else belongs
 * here however often tweak lists name it: updates and downloads (wuauserv, DoSvc, which the Store and
 * Game Pass use), Xbox and Gaming Services, Program Compatibility Assistant (older games), Office,
 * diagnostics the network repair uses (DPS), printing, security.
 */
const SERVICES = [
  // Search indexing, preloading programs into memory, usage reporting, offline maps.
  'WSearch',
  'SysMain',
  'DiagTrack',
  'MapsBroker',
  // Scans your programs and drivers in the background and reports them to Microsoft.
  'InventorySvc'
] as const
/** SysMain also runs memory compression, which a game needs when memory is short. */
const SYSMAIN_MIN_GB = 15
interface Service {
  name: string
  start: number
  delayed: boolean
  running: boolean
}

/**
 * Programs that run services of their own, which focus mode stops and starts again afterwards. Their
 * windows and tray icons go with them. NordVPN's three keep the VPN, its threat protection and its
 * updates going; Parsec's starts its app for remote access, which Switchboard's own screen sharing
 * replaces. Nothing outside this list reaches the administrator's script.
 */
export const VENDORS = [
  { name: 'NordVPN', services: ['nordvpn-service', 'nordsec-threatprotection-service', 'NordUpdaterService'], apps: ['NordVPN'] },
  { name: 'Parsec', services: ['Parsec'], apps: ['parsecd'] }
] as const
const VENDOR_SERVICES: readonly string[] = VENDORS.flatMap((v) => v.services)
const VENDOR_APPS: readonly string[] = VENDORS.flatMap((v) => v.apps)

/** Only these services and Windows' own start types ever reach the administrator's script, whatever the saved file says. */
export function servicesScript(list: Service[], on: boolean, allowed: readonly string[] = SERVICES): string {
  return list
    .filter((s) => allowed.includes(s.name))
    .map((s) =>
      on
        ? `sc.exe config ${s.name} start= disabled | Out-Null; Stop-Service -Name ${s.name} -Force -NoWait`
        : `sc.exe config ${s.name} start= ${s.start === 3 ? 'demand' : s.delayed ? 'delayed-auto' : 'auto'} | Out-Null${s.running ? `; Start-Service -Name ${s.name}` : ''}`
    )
    .join('\n')
}

/** Stopping NordVPN and Parsec: their programs first (as clicking Quit would, they have nothing to save), then the services. */
export function vendorsScript(v: { services: Service[]; apps: string[] }, on: boolean): string {
  const apps = (v.apps ?? []).filter((a) => VENDOR_APPS.includes(a))
  const quit = on && apps.length ? [`Stop-Process -Name ${apps.join(',')} -Force -ErrorAction SilentlyContinue`] : []
  return [...quit, servicesScript(v.services ?? [], on, VENDOR_SERVICES)].filter(Boolean).join('\n')
}

// ── Programs to close ───────────────────────────────────────────────────────

interface App {
  id: string
  name: string
  path: string
  mb: number
  pids: number[]
  /** It has a window open; false: it's only in the tray. */
  window: boolean
}

/** Programs with no window that people still know they run. Chat apps keep running in the tray when you close them. */
const TRAY = /^(onedrive|dropbox|googledrivefs|ms-teams|teams|slack|discord|telegram|docker desktop|creative cloud|icloud(drive|home|services)?|steamwebhelper)$/i

/** What focus mode closes until you pick for yourself: the browser and chat apps (Windows ids, then the Mac's). */
export const FOCUS_APPS = ['chrome.exe', 'discord.exe', 'telegram.exe', 'com.google.Chrome', 'com.hnc.Discord', 'ru.keepcoder.Telegram', 'org.telegram.desktop']

const WIN_APPS = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$me = (Get-Process -Id $PID).SessionId
ConvertTo-Json -Compress -InputObject @(Get-Process | Where-Object { $_.SessionId -eq $me -and $_.Path } | Group-Object Path | ForEach-Object {
  $f = $_.Group[0]
  [ordered]@{ path = $f.Path; exe = $f.ProcessName; name = [string]$f.Description; window = [bool]($_.Group | Where-Object { $_.MainWindowHandle -ne 0 }); mb = [int](($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB); pids = @($_.Group.Id) }
})
`
/** Windows itself and Switchboard (with the agents in it) are never offered. */
export function windowsApps(json: string, self: string): App[] {
  let all: { path?: string; exe?: string; name?: string; window?: boolean; mb?: number; pids?: number[] }[]
  try {
    all = JSON.parse(json.slice(Math.max(0, json.indexOf('['))))
  } catch {
    return []
  }
  const skip = (p: string): boolean => /^[a-z]:\\windows\\/i.test(p) || /\\switchboard[^\\]*\.exe$/i.test(p) || p.toLowerCase() === self.toLowerCase()
  const by = new Map<string, App>()
  for (const a of all) {
    if (!a.path || !a.exe || skip(a.path) || !(a.window || TRAY.test(a.exe))) continue
    const id = `${a.exe.toLowerCase()}.exe`
    const was = by.get(id)
    if (was) {
      was.mb += a.mb ?? 0
      was.pids.push(...(a.pids ?? []))
      was.window ||= !!a.window
    } else by.set(id, { id, name: a.name?.trim() || a.exe, path: a.path, mb: a.mb ?? 0, pids: [...(a.pids ?? [])], window: !!a.window })
  }
  return [...by.values()].sort((a, b) => b.mb - a.mb)
}

/** `NSWorkspace` and `terminate` are what the Dock uses: no permission to control other apps is needed, and an app can still ask to save. */
const MAC_APPS = `ObjC.import('AppKit')
function run() {
  const l = $.NSWorkspace.sharedWorkspace.runningApplications
  const o = []
  for (let i = 0; i < l.count; i++) {
    const a = l.objectAtIndex(i)
    if (Number(a.activationPolicy) === 0 && !a.bundleURL.isNil()) o.push({ id: ObjC.unwrap(a.bundleIdentifier) || '', name: ObjC.unwrap(a.localizedName), path: ObjC.unwrap(a.bundleURL.path), pid: Number(a.processIdentifier) })
  }
  return JSON.stringify(o)
}`
const macQuit = (pids: number[]): string => `ObjC.import('AppKit')
function run() { for (const p of ${JSON.stringify(pids.map(Number))}) { const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(p); if (!a.isNil()) a.terminate } }`

/** `ps`: "<kB> <program's full path>" for every process, added up per app (its helpers live inside it). */
export function macApps(json: string, ps: string): App[] {
  let all: { id?: string; name?: string; path?: string; pid?: number }[]
  try {
    all = JSON.parse(json)
  } catch {
    return []
  }
  const procs = ps.split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\/.*)$/.exec(l)
    return m ? [{ kb: Number(m[1]), path: m[2]! }] : []
  })
  return all
    .flatMap((a) => {
      if (!a.id || !a.path || !a.pid || a.id === 'com.apple.finder' || /switchboard|electron/i.test(`${a.id} ${a.name}`)) return []
      const kb = procs.filter((p) => p.path.startsWith(`${a.path}/`)).reduce((n, p) => n + p.kb, 0)
      return [{ id: a.id, name: a.name || a.id, path: a.path, mb: Math.round(kb / 1024), pids: [a.pid], window: true }]
    })
    .sort((a, b) => b.mb - a.mb)
}

// ── Keeping the computer awake ──────────────────────────────────────────────

const AWAKE_CS = `
using System;
using System.Runtime.InteropServices;
public static class SbAwake {
  [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
  // Until this program ends (its input closes with the hub): no sleep. The screen may still turn off.
  public static void Run() { SetThreadExecutionState(0x80000001); while (Console.In.ReadLine() != null) { } }
}
`
export const AWAKE_HELPER: WinHelper = {
  file: 'Switchboard Awake',
  title: 'Switchboard keeping this PC awake',
  source: `${AWAKE_CS}public static class Program { public static void Main() { SbAwake.Run(); } }\n`,
  ps: `Add-Type -TypeDefinition @'\n${AWAKE_CS}\n'@\n[SbAwake]::Run()\n`
}

export class Awake {
  private proc?: ChildProcess
  private notBefore = 0
  constructor(private start: () => ChildProcess | null = () => (process.platform === 'win32' ? spawnWinHelper(AWAKE_HELPER) : process.platform === 'darwin' ? spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }) : null)) {}

  want(on: boolean): void {
    if (!on) {
      const p = this.proc
      this.proc = undefined
      p?.stdin?.end()
      p?.kill()
      return
    }
    if (this.proc || Date.now() < this.notBefore) return
    this.notBefore = Date.now() + 30_000
    const p = this.start()
    if (!p) return
    this.proc = p
    p.stdin?.on('error', () => {})
    const gone = (): void => void (this.proc === p && (this.proc = undefined))
    p.on('error', gone)
    p.on('exit', gone)
  }
}

// ── The real computer ───────────────────────────────────────────────────────

export const realSys = (): Sys => {
  const answer = (r: { ok: boolean; late?: boolean }): 'yes' | 'no' | 'late' => (r.ok ? 'yes' : r.late ? 'late' : 'no')
  const run: Sys['run'] = (cmd, args, ms = 15_000) =>
    new Promise((resolve) => execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => resolve({ ok: !e, ...(e?.killed ? { late: true } : {}), out: e ? `${out ?? ''}${err ?? ''}` : String(out ?? '') })))
  return {
    platform: process.platform,
    memGb: os.totalmem() / 1024 ** 3,
    run,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    // Windows' own check for "connected to the internet" (NCSI), answered by Microsoft.
    online: () =>
      fetch('http://www.msftconnecttest.com/connecttest.txt', { signal: AbortSignal.timeout(5000) })
        .then((r) => r.ok)
        .catch(() => false),
    elevate: async (what) => {
      if (process.platform === 'win32') {
        const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(`${ADMIN_START}\n$ErrorActionPreference='SilentlyContinue'\n${what}`)]
        const ask = `$ErrorActionPreference='Stop'; Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${args.map(psQuote).join(',')}`
        return answer(await run('powershell.exe', script(ask), 180_000))
      }
      if (process.platform === 'darwin') return answer(await run('/usr/bin/osascript', ['-e', `do shell script ${JSON.stringify(what)} with prompt "Switchboard wants to change settings for this mode." with administrator privileges`], 180_000))
      return 'no'
    },
    launch: (file) =>
      new Promise((resolve) => {
        const p = process.platform === 'darwin' ? spawn('/usr/bin/open', ['-g', file], { stdio: 'ignore' }) : spawn(file, [], { detached: true, stdio: 'ignore', env: childEnv() })
        p.on('error', () => resolve(false))
        p.on('spawn', () => resolve(true))
        p.unref()
      })
  }
}

/**
 * First line of everything that runs as administrator. PowerShell looks for modules in your Documents
 * folder first, where any program can put one that answers to a known name; this leaves only Windows' own.
 */
export const ADMIN_START = `$env:PSModulePath = "$PSHOME\\Modules"`

const script = (s: string): string[] => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(s)]

async function appsOpen(sys: Sys): Promise<App[]> {
  if (sys.platform === 'win32') return windowsApps((await sys.run('powershell.exe', script(WIN_APPS), 20_000)).out, process.execPath)
  if (sys.platform !== 'darwin') return []
  const [apps, ps] = await Promise.all([sys.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_APPS]), sys.run('/bin/ps', ['-axo', 'rss=,comm='])])
  return macApps(apps.out, ps.out)
}

/**
 * Ask these to close, as clicking their X would. One that asks about unsaved work keeps its window
 * and stays open. One left with no window at all is only in the tray (Discord, Telegram, Chrome with
 * background apps on), which a click can't reach: that one is ended.
 */
async function closeApps(sys: Sys, apps: App[]): Promise<{ closed: App[]; open: App[] }> {
  if (!apps.length) return { closed: [], open: [] }
  if (sys.platform === 'darwin') await sys.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macQuit(apps.flatMap((a) => a.pids))])
  else
    await Promise.all(
      // OneDrive has no window to close, and its own way to stop.
      apps.map((a) => (a.id === 'onedrive.exe' ? sys.run(a.path, ['/shutdown']) : sys.run('taskkill.exe', ['/IM', a.id])))
    )
  let open = apps
  let now: App[] = []
  const look = async (): Promise<void> => {
    now = await appsOpen(sys)
    const ids = new Set(now.map((a) => a.id))
    open = apps.filter((a) => ids.has(a.id))
  }
  for (let i = 0; i < 4 && open.length; i++) {
    await sys.wait(1500)
    await look()
  }
  if (sys.platform === 'win32') {
    const tray = open.filter((a) => a.id !== 'onedrive.exe' && now.some((n) => n.id === a.id && !n.window))
    if (tray.length) {
      await Promise.all(tray.map((a) => sys.run('taskkill.exe', ['/F', '/IM', a.id])))
      await sys.wait(800)
      await look()
    }
  }
  return { closed: apps.filter((a) => !open.includes(a)), open }
}

// ── What each mode does ─────────────────────────────────────────────────────

interface VendorSaved {
  services: Service[]
  /** Programs to end first (process names), and where the open ones live, to open them again. */
  apps: string[]
  open?: { name: string; path: string }[]
  /** The internet answered before. */
  online?: boolean
}
const VENDOR_LOOK = `$ErrorActionPreference = 'SilentlyContinue'
$me = (Get-Process -Id $PID).SessionId
ConvertTo-Json -Compress -InputObject @(Get-Process -Name ${VENDORS.flatMap((v) => v.apps).join(',')} | Where-Object { $_.SessionId -eq $me -and $_.Path } | ForEach-Object { [ordered]@{ name = $_.ProcessName; path = $_.Path } })
`

const GAMEBAR = 'HKCU\\Software\\Microsoft\\GameBar'
const GAMEDVR = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR'

/** A step that sets a registry value of yours, and puts back what was there. */
function setting(sys: Sys, key: string, name: string, value: number, already: string, missing = NaN): Pick<Step, 'plan' | 'apply' | 'undo'> {
  const read = async (): Promise<number | null> => parseDword((await sys.run('reg.exe', ['query', key, '/v', name])).out, name)
  const write = async (v: number): Promise<void> => {
    if (!(await sys.run('reg.exe', ['add', key, '/v', name, '/t', 'REG_DWORD', '/d', String(v), '/f'])).ok) throw new Error('Windows didn’t accept the change.')
  }
  return {
    plan: async () => {
      const was = await read()
      return (was ?? missing) === value ? { note: already } : { saved: { was } }
    },
    apply: () => write(value),
    undo: async (saved: { was: number | null }) => {
      // Changed since by you or Windows: that's the newer wish.
      if ((await read()) !== value) return
      if (typeof saved?.was === 'number') await write(saved.was)
      else await sys.run('reg.exe', ['delete', key, '/v', name, '/f'])
    }
  }
}

function steps(sys: Sys, lines: Lines, cpu: string): Step[] {
  const win = sys.platform === 'win32'
  const services = async (names: readonly string[] = SERVICES): Promise<Service[]> =>
    (
      await Promise.all(
        names.map(async (name): Promise<Service | null> => {
          const key = (await sys.run('reg.exe', ['query', `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${name}`])).out
          const start = parseDword(key, 'Start')
          if (start === null) return null
          return { name, start, delayed: parseDword(key, 'DelayedAutostart') === 1, running: /\bSTATE\s*:\s*4\b/.test((await sys.run('sc.exe', ['query', name])).out) }
        })
      )
    ).filter((s): s is Service => !!s)
  const plans = async (): Promise<ReturnType<typeof parsePlans>> => parsePlans((await sys.run('powercfg.exe', ['/list'])).out)
  const usePlan = async (id: string): Promise<void> => {
    if (!(await sys.run('powercfg.exe', ['/setactive', id])).ok) throw new Error('Windows didn’t switch the power plan.')
  }
  const pmset = async (): Promise<Record<string, number>> => Object.fromEntries([...(await sys.run('/usr/bin/pmset', ['-g'])).out.matchAll(/^\s*(lowpowermode|powermode)\s+(\d)/gm)].map((m) => [m[1]!, Number(m[2])]))
  const policy = async (): Promise<string | null> => {
    const r = await sys.run('/usr/bin/xcrun', ['-f', 'gamepolicyctl'])
    return r.ok && r.out.trim().startsWith('/') ? r.out.trim() : null
  }

  const all: Step[] = [
    {
      id: 'lines',
      label: 'Pause agent lines',
      hint: 'Idle ones pause now and busy ones when they finish, with anything they started. They carry on where they were when you leave the mode.',
      platforms: ['win32', 'darwin', 'linux'],
      modes: { game: true, focus: false },
      plan: async () => ({ saved: [] }),
      undo: async (ids: string[]) => lines.resume(Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [])
    },
    {
      id: 'agents',
      label: 'Let games go first',
      hint: win ? 'Lines still working on Windows get the processor only when the game leaves some. Lines in WSL aren’t affected.' : 'Lines still working move to the Mac’s smaller cores.',
      platforms: ['win32', 'darwin'],
      modes: { game: true, focus: true },
      plan: async () => ({ saved: {} }),
      apply: () => lines.calm(true),
      undo: () => lines.calm(false)
    },
    {
      id: 'power',
      label: 'Fastest power plan',
      hint: 'So the processor doesn’t slow down between frames or builds. Uses more electricity.',
      platforms: ['win32'],
      modes: { game: true, focus: true, work: false },
      plan: async () => {
        const list = await plans()
        const best = bestPlan(list, cpu)
        const was = list.find((p) => p.active)?.id
        return best.id && was ? { saved: { was, set: best.id } } : { note: best.note ?? 'Windows didn’t say which plans there are.' }
      },
      apply: (s: { set: string }) => usePlan(s.set),
      undo: async (s: { was: string; set: string }) => {
        if ((await plans()).find((p) => p.active)?.id === s.set) await usePlan(s.was)
      }
    },
    {
      id: 'quiet',
      label: 'Quiet power plan',
      hint: 'The processor stops boosting past its normal top speed. On a Ryzen 7 9800X3D at full load that was 61 °C instead of 85 °C, about 8% slower, so the fans stay low. Agents keep working. The computer doesn’t sleep while plugged in, and the screens turn off as they do now.',
      platforms: ['win32'],
      modes: { night: true },
      plan: async () => {
        const was = (await plans()).find((p) => p.active)?.id
        if (!was) return { note: 'Windows didn’t say which power plan is on.' }
        if (was === NIGHT_PLAN) return { note: 'Already on.' }
        return { saved: { was, video: acIndex((await sys.run('powercfg.exe', ['/query', was, 'SUB_VIDEO', 'VIDEOIDLE'])).out) } }
      },
      apply: async (s: { was: string; video: number | null }) => {
        const pc = async (...args: string[]): Promise<void> => {
          if (!(await sys.run('powercfg.exe', args)).ok) throw new Error('Windows didn’t accept the quiet power plan.')
        }
        const list = await plans()
        if (!list.some((p) => p.id === NIGHT_PLAN)) await pc('/duplicatescheme', list.some((p) => p.id === BALANCED) ? BALANCED : s.was, NIGHT_PLAN)
        await pc('/changename', NIGHT_PLAN, 'Switchboard Night', 'Cooler and quieter: no processor boost. Switchboard deletes it when night mode ends.')
        await pc('/setacvalueindex', NIGHT_PLAN, SUB_PROCESSOR, BOOST_MODE, '0')
        await pc('/setdcvalueindex', NIGHT_PLAN, SUB_PROCESSOR, BOOST_MODE, '0')
        await pc('/setacvalueindex', NIGHT_PLAN, 'SUB_SLEEP', 'STANDBYIDLE', '0')
        await pc('/setacvalueindex', NIGHT_PLAN, 'SUB_SLEEP', 'HIBERNATEIDLE', '0')
        if (typeof s.video === 'number') await pc('/setacvalueindex', NIGHT_PLAN, 'SUB_VIDEO', 'VIDEOIDLE', String(s.video))
        await usePlan(NIGHT_PLAN)
      },
      undo: async (s: { was: string }) => {
        const list = await plans()
        // Switched to another plan since: that's the newer wish, and only ours goes.
        if (list.find((p) => p.active)?.id === NIGHT_PLAN) await usePlan(list.some((p) => p.id === s?.was) ? s.was : BALANCED)
        if (list.some((p) => p.id === NIGHT_PLAN)) await sys.run('powercfg.exe', ['/delete', NIGHT_PLAN])
      }
    },
    {
      id: 'gamemode',
      label: 'Windows Game Mode',
      hint: 'Windows puts the game first, and holds back driver installs and restart prompts while it runs.',
      platforms: ['win32'],
      modes: { game: true, focus: true },
      ...setting(sys, GAMEBAR, 'AutoGameModeEnabled', 1, 'Already on.', 1)
    },
    {
      id: 'capture',
      label: 'No background recording',
      hint: 'Turns off “Record what happened”, which films every game all the time. Starting a recording yourself still works.',
      platforms: ['win32'],
      modes: { game: true, focus: true },
      ...setting(sys, GAMEDVR, 'HistoricalCaptureEnabled', 0, 'Already off.', 0)
    },
    {
      id: 'services',
      label: 'Stop background services',
      hint: 'Only Microsoft ones that are safe to do without: file indexing, preloading programs (with 16 GB or more), usage reporting, compatibility scans and offline maps. They stay off until you leave the mode, also after a restart. Mostly fewer stutters; searching for files is slower meanwhile.',
      platforms: ['win32'],
      modes: { game: true, focus: true },
      plan: async () => {
        const list = (await services()).filter((s) => (s.start === 2 || s.start === 3) && (s.name !== 'SysMain' || sys.memGb >= SYSMAIN_MIN_GB))
        return list.length ? { saved: list } : { note: 'Already off.' }
      },
      admin: {
        on: (s: Service[]) => servicesScript(s, true),
        off: (s: Service[]) => servicesScript(s, false),
        check: async (s: Service[], on) => {
          const now = await services()
          return s.every((x) => !(SERVICES as readonly string[]).includes(x.name) || (now.find((n) => n.name === x.name)?.start === 4) === on)
        }
      }
    },
    {
      id: 'vendors',
      label: 'Close NordVPN and Parsec',
      hint: 'Their apps close and their services stop, NordVPN’s threat protection and updates included, until you leave the mode, also after a restart. Then they start again. If the internet goes with NordVPN (its kill switch), it’s put back at once.',
      platforms: ['win32'],
      modes: { focus: true, game: false },
      plan: async () => {
        const list = (await services(VENDOR_SERVICES)).filter((x) => x.start === 2 || x.start === 3 || x.running)
        const r = await sys.run('powershell.exe', script(VENDOR_LOOK), 15_000)
        let open: { name: string; path: string }[] = []
        try {
          open = (JSON.parse(r.out.slice(Math.max(0, r.out.indexOf('[')))) as { name?: string; path?: string }[]).flatMap((a) => (a.name && a.path && VENDOR_APPS.includes(a.name) ? [{ name: a.name, path: a.path }] : []))
        } catch {
          /* none open */
        }
        if (!list.length && !open.length) return { note: (await services(VENDOR_SERVICES)).length ? 'Already off.' : 'Neither is on this computer.' }
        return { saved: { services: list, apps: [...new Set(open.map((a) => a.name))], open, online: await sys.online() } }
      },
      admin: {
        on: (v: VendorSaved) => vendorsScript(v, true),
        off: (v: VendorSaved) => vendorsScript(v, false),
        check: async (v: VendorSaved, on) => {
          const now = await services(VENDOR_SERVICES)
          return (v.services ?? []).every((x) => !VENDOR_SERVICES.includes(x.name) || (now.find((n) => n.name === x.name)?.start === 4) === on)
        },
        after: async (v: VendorSaved) => {
          if (!v.online || !(v.services ?? []).some((x) => x.name === 'nordvpn-service')) return undefined
          for (let i = 0; i < 3; i++) {
            if (await sys.online()) return undefined
            await sys.wait(2000)
          }
          return 'Without NordVPN this computer lost the internet, so it’s back on. Turn off its kill switch in NordVPN’s settings to use this.'
        },
        reopen: async (v: VendorSaved) => {
          // Parsec's service opens its app by itself; NordVPN's window has to be opened again.
          await sys.wait(1500)
          const r = await sys.run('powershell.exe', script(VENDOR_LOOK), 15_000)
          for (const a of v.open ?? []) if (a.name === 'NordVPN' && !r.out.includes(`"${a.name}"`)) await sys.launch(a.path)
        }
      }
    },
    {
      id: 'wsl',
      label: 'Shut down WSL',
      hint: 'Gives back all the memory it holds. Ends everything running in it, Docker included; it starts again when something needs it.',
      platforms: ['win32'],
      modes: { game: false },
      plan: async () => ({}),
      once: async () => {
        if (!(await runningDistro())) return 'WSL wasn’t running.'
        // Lines paused a moment ago take a little to close.
        for (let i = 0; i < 10 && lines.inWsl(); i++) await sys.wait(800)
        const n = lines.inWsl()
        if (n) throw new Error(`Left on: ${n === 1 ? 'a line is' : `${n} lines are`} still working in it.`)
        if (!(await sys.run('wsl.exe', ['--shutdown'], 60_000)).ok) throw new Error('WSL didn’t shut down.')
        return 'Shut down.'
      }
    },
    {
      id: 'gamemode',
      label: 'Game Mode for every game',
      hint: 'macOS turns Game Mode on by itself for full-screen games. This keeps it on in a window too. Needs Xcode.',
      platforms: ['darwin'],
      modes: { game: true, focus: true },
      plan: async () => ((await policy()) ? { saved: {} } : { note: 'Xcode isn’t installed, so macOS decides: play in full screen.' }),
      apply: async () => {
        const tool = await policy()
        if (!tool || !(await sys.run(tool, ['game-mode', 'set', 'on'])).ok) throw new Error('macOS didn’t turn Game Mode on.')
      },
      undo: async () => {
        const tool = await policy()
        if (tool && !(await sys.run(tool, ['game-mode', 'set', 'auto'])).ok) throw new Error('macOS didn’t put Game Mode back to automatic.')
      }
    },
    {
      id: 'power',
      label: 'Full power',
      hint: 'Low Power Mode off, and High Power Mode on where the Mac has it.',
      platforms: ['darwin'],
      modes: { game: true, focus: true, work: false },
      plan: async () => {
        const now = await pmset()
        // Macs with High Power Mode have `powermode` (0 automatic, 1 low, 2 high) instead.
        if (now.powermode !== undefined) return now.powermode === 2 ? { note: 'Already on High Power.' } : { saved: { key: 'powermode', was: now.powermode, set: 2 } }
        return now.lowpowermode === 1 ? { saved: { key: 'lowpowermode', was: 1, set: 0 } } : { note: 'Already at full power.' }
      },
      admin: {
        on: (s: { key: string; set: number }) => `/usr/bin/pmset -a ${s.key === 'powermode' ? 'powermode' : 'lowpowermode'} ${Number(s.set)}`,
        off: (s: { key: string; was: number }) => `/usr/bin/pmset -a ${s.key === 'powermode' ? 'powermode' : 'lowpowermode'} ${Number(s.was)}`,
        check: async (s: { key: string; was: number; set: number }, on) => (await pmset())[s.key] === (on ? s.set : s.was)
      }
    },
    {
      id: 'lowpower',
      label: 'Low Power Mode',
      hint: 'The Mac runs cooler and its fans quieter. Agents keep working, a little slower.',
      platforms: ['darwin'],
      modes: { night: true },
      plan: async () => {
        const now = await pmset()
        if (now.powermode !== undefined) return now.powermode === 1 ? { note: 'Already on Low Power.' } : { saved: { key: 'powermode', was: now.powermode, set: 1 } }
        if (now.lowpowermode !== undefined) return now.lowpowermode === 1 ? { note: 'Already on.' } : { saved: { key: 'lowpowermode', was: now.lowpowermode, set: 1 } }
        return { note: 'This Mac has no Low Power Mode.' }
      },
      admin: {
        on: (s: { key: string; set: number }) => `/usr/bin/pmset -a ${s.key === 'powermode' ? 'powermode' : 'lowpowermode'} ${Number(s.set)}`,
        off: (s: { key: string; was: number }) => `/usr/bin/pmset -a ${s.key === 'powermode' ? 'powermode' : 'lowpowermode'} ${Number(s.was)}`,
        check: async (s: { key: string; was: number; set: number }, on) => (await pmset())[s.key] === (on ? s.set : s.was)
      }
    },
    {
      id: 'awake',
      label: 'Keep the computer awake',
      hint: 'While lines are running it doesn’t go to sleep, so agents finish and you can reach them from your phone. The screen still turns off.',
      platforms: ['win32', 'darwin'],
      modes: { work: true, focus: false, night: true },
      plan: async () => ({ saved: {} })
    }
  ]
  return all.filter((s) => s.platforms.includes(sys.platform))
}

// ── The engine ──────────────────────────────────────────────────────────────

interface Stored {
  mode: PerfMode
  since?: number
  /** Someone has looked at what the modes do. */
  seen: boolean
  picks: Record<On, Record<string, boolean>>
  /** Programs gaming mode closes. */
  apps: string[]
  /** Programs focus mode closes; left out, FOCUS_APPS. */
  focusApps?: string[]
  /** Changes in effect, with what was there before. */
  saved: Record<string, unknown>
  /** Programs a mode closed, to open again. */
  closed: { id?: string; name: string; path: string }[]
  notes: Record<string, { text: string; failed?: boolean }>
  /** Busy lines to pause once they're done, and what the paused ones held (MB). */
  later?: string[]
  freed?: number
}
const EMPTY = (): Stored => ({ mode: 'normal', seen: false, picks: { work: {}, game: {}, focus: {}, night: {} }, apps: [], saved: {}, closed: [], notes: {} })
const NAMES: Record<PerfMode, string> = { normal: 'Standard', work: 'Work mode', game: 'Gaming mode', focus: 'Focus mode', night: 'Night mode' }
/** Modes that close programs. */
const CLOSES = (m: PerfMode): m is 'game' | 'focus' => m === 'game' || m === 'focus'

/** ", 4.1 GB freed", once it's enough to mention. */
export const gained = (mb = 0): string => (mb >= 100 ? `, about ${mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb / 10) * 10} MB`} freed` : '')

function load(file: string): Stored {
  const e = EMPTY()
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Stored>
    const obj = <T extends object>(x: T | undefined, or: T): T => (x && typeof x === 'object' && !Array.isArray(x) ? x : or)
    return {
      mode: v.mode === 'work' || v.mode === 'game' || v.mode === 'focus' || v.mode === 'night' ? v.mode : 'normal',
      ...(typeof v.since === 'number' ? { since: v.since } : {}),
      seen: v.seen === true,
      picks: { work: obj(v.picks?.work, {}), game: obj(v.picks?.game, {}), focus: obj(v.picks?.focus, {}), night: obj(v.picks?.night, {}) },
      apps: Array.isArray(v.apps) ? v.apps.filter((x): x is string => typeof x === 'string') : [],
      ...(Array.isArray(v.focusApps) ? { focusApps: v.focusApps.filter((x): x is string => typeof x === 'string') } : {}),
      saved: obj(v.saved, {}),
      closed: Array.isArray(v.closed) ? v.closed.filter((x) => typeof x?.path === 'string' && typeof x.name === 'string' && (x.id === undefined || typeof x.id === 'string')) : [],
      notes: obj(v.notes, {}),
      ...(Array.isArray(v.later) ? { later: v.later.filter((x): x is string => typeof x === 'string') } : {}),
      ...(typeof v.freed === 'number' ? { freed: v.freed } : {})
    }
  } catch {
    return e
  }
}

export interface PerfChange {
  mode?: PerfMode
  which?: On
  items?: Record<string, boolean>
  apps?: string[]
}

export class Modes {
  private s: Stored
  private all: Step[]
  private turn: Promise<unknown> = Promise.resolve()
  /** What each line held when gaming started, MB, for the ones that pause later. */
  private held: Record<string, number> = {}
  private awake: Awake

  constructor(
    private file: string,
    private lines: Lines,
    cpu: string,
    private changed: () => void,
    private sys: Sys = realSys(),
    awake?: Awake
  ) {
    this.s = load(file)
    this.all = steps(sys, lines, cpu)
    this.awake = awake ?? new Awake()
  }

  get mode(): PerfMode {
    return this.s.mode
  }
  get seen(): boolean {
    return this.s.seen
  }
  /** New lines start behind a game too. */
  get calm(): boolean {
    return 'agents' in this.s.saved
  }

  /** Every few seconds: pause lines that have finished, and stay awake only while lines run. */
  tick(): void {
    if (this.s.later?.length && 'lines' in this.s.saved) {
      const before = this.s.later.length
      const r = this.lines.pauseDone(this.s.later)
      this.s.later = r.busy
      if (r.paused.length || r.busy.length !== before) {
        this.notePaused(r.paused)
        this.save()
        this.changed()
      }
    }
    this.awake.want('awake' in this.s.saved && this.lines.live() > 0)
  }

  stop(): void {
    this.awake.want(false)
  }

  /** Remember these as paused by gaming mode, and say what that came to. */
  private notePaused(ids: string[]): void {
    const all = [...new Set([...(this.s.saved.lines as string[]), ...ids])]
    this.s.saved.lines = all
    this.s.freed = (this.s.freed ?? 0) + ids.reduce((n, id) => n + (this.held[id] ?? 0), 0)
    const n = this.s.later?.length ?? 0
    this.s.notes.lines = {
      text: `${all.length ? `Paused ${all.length}${gained(this.s.freed)}.` : 'None were idle.'}${n ? ` ${n} still busy; ${n === 1 ? 'it pauses' : 'they pause'} when done.` : ''}`
    }
  }

  private save(): void {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s, null, 2), { mode: 0o600 })
    fs.renameSync(`${this.file}.tmp`, this.file)
  }

  private wants(step: Step, mode: PerfMode): boolean {
    return mode !== 'normal' && step.modes[mode] !== undefined && (this.s.picks[mode][step.id] ?? step.modes[mode]!)
  }

  /** The programs a mode closes. */
  private appsOf(mode: PerfMode): string[] {
    return mode === 'game' ? this.s.apps : mode === 'focus' ? (this.s.focusApps ?? FOCUS_APPS) : []
  }

  /** Open again what a mode closed (these, or all of them), unless it's open already. Says which couldn't. */
  private async reopen(which = this.s.closed): Promise<string[]> {
    if (!which.length) return []
    const open = new Set((await appsOpen(this.sys)).map((a) => a.path))
    const lost: string[] = []
    for (const a of which) if (!open.has(a.path) && !(await this.sys.launch(a.path))) lost.push(a.name)
    this.s.closed = this.s.closed.filter((x) => !which.includes(x))
    return lost
  }

  async state(): Promise<PerfState> {
    const items = (mode: On): PerfItem[] =>
      this.all.flatMap((s) => {
        if (s.modes[mode] === undefined) return []
        const note = this.s.mode === mode ? this.s.notes[s.id] : undefined
        return [{ id: s.id, label: s.label, hint: s.hint, on: this.wants(s, mode), ...(s.admin ? { admin: true } : {}), ...(this.s.mode === mode && s.id in this.s.saved ? { active: true } : {}), ...(note ? { note: note.text, ...(note.failed ? { failed: true } : {}) } : {}) }]
      })
    const open = await appsOpen(this.sys)
    const focus = this.appsOf('focus')
    const apps: PerfApp[] = open.map(({ id, name, mb }) => ({ id, name, mb, on: this.s.apps.includes(id), focus: focus.includes(id) }))
    return {
      mode: this.s.mode,
      ...(this.s.since ? { since: this.s.since } : {}),
      work: items('work'),
      game: items('game'),
      focus: items('focus'),
      night: items('night'),
      apps,
      left: this.all.filter((s) => s.id in this.s.saved && !this.wants(s, this.s.mode)).map((s) => s.label)
    }
  }

  /**
   * Run a long PowerShell script as administrator, after Windows' own prompt. Too long for a command
   * line, so it goes through a file; its checksum is on the command line, and what was checked is what
   * runs: another program can't swap the file while the prompt is up.
   */
  async asAdmin(text: string): Promise<'yes' | 'no' | 'late'> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'switchboard-'))
    const file = path.join(dir, 'run.txt')
    try {
      await fs.promises.writeFile(file, text)
      const sum = createHash('sha256').update(text).digest('hex')
      const r = await this.sys.elevate(
        `$b = [IO.File]::ReadAllBytes(${psQuote(file)})
if (([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)) -replace '-') -ne '${sum}') { exit 1 }
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($b)))`
      )
      diag.info('admin', `asked to run something as administrator: ${r}`)
      return r
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** One change at a time: a second click waits for the first. */
  set(c: PerfChange): Promise<string | undefined> {
    const next = this.turn.then(() => this.change(c))
    this.turn = next.catch(() => {})
    return next
  }

  private async change(c: PerfChange): Promise<string | undefined> {
    const before = this.s.mode
    const had = new Set(this.all.filter((s) => this.wants(s, before)).map((s) => s.id))
    // Programs: a list comes from a client without `which` only from gaming mode's (older apps).
    const appsFor = c.apps ? (c.which === 'focus' ? 'focus' : 'game') : undefined
    const hadApps = new Set(this.appsOf(before))
    this.s.seen = true
    if (c.which && c.items) for (const step of this.all) if (step.modes[c.which] !== undefined && typeof c.items[step.id] === 'boolean') this.s.picks[c.which][step.id] = c.items[step.id]!
    if (c.apps && appsFor) {
      // The list holds what was open when it was shown: a pick that wasn't open then stays.
      const shown = new Set((await appsOpen(this.sys)).map((a) => a.id))
      const kept = this.appsOf(appsFor).filter((id) => !shown.has(id))
      const list = [...new Set([...c.apps.filter((x) => typeof x === 'string'), ...kept])].slice(0, 100)
      if (appsFor === 'focus') this.s.focusApps = list
      else this.s.apps = list
    }
    const entering = c.mode !== undefined && c.mode !== before
    if (c.mode !== undefined) this.s.mode = c.mode
    if (entering) {
      this.s.since = this.s.mode === 'normal' ? undefined : Date.now()
      this.s.notes = {}
    }
    const mode = this.s.mode
    this.save()
    this.changed()
    // Changing what a mode that's off would do changes nothing now.
    if (c.mode === undefined && (c.which ?? appsFor) !== mode) return undefined

    const done: string[] = []
    const failed: string[] = []
    const back = this.all.filter((s) => s.id in this.s.saved && !this.wants(s, mode)).reverse()
    const add = this.all.filter((s) => this.wants(s, mode) && !s.once && !(s.id in this.s.saved))
    const prompt: { step: Step; on: boolean; text: string }[] = []

    for (const step of back) {
      const saved = this.s.saved[step.id] as never
      if (step.admin) {
        // Put back already, by you or an answer that came late: no prompt for nothing.
        if (await step.admin.check(saved, false)) delete this.s.saved[step.id]
        else prompt.push({ step, on: false, text: step.admin.off(saved) })
      } else
        try {
          if (step.id === 'lines') this.s.later = this.s.freed = undefined
          await step.undo?.(saved)
          delete this.s.saved[step.id]
          delete this.s.notes[step.id]
          this.save()
        } catch (e) {
          failed.push(`${step.label}: ${(e as Error).message}`)
        }
    }
    for (const step of add) {
      try {
        const p = await step.plan()
        if (p.note) this.s.notes[step.id] = { text: p.note }
        else delete this.s.notes[step.id]
        if (p.saved === undefined) continue
        if (step.admin) {
          prompt.push({ step, on: true, text: step.admin.on(p.saved as never) })
          // On disk before anything changes: a crash halfway can still be put right.
          this.s.saved[step.id] = p.saved
          this.save()
          continue
        }
        this.s.saved[step.id] = p.saved
        this.save()
        try {
          await step.apply?.(p.saved as never)
        } catch (e) {
          await Promise.resolve(step.undo?.(p.saved as never)).catch(() => {})
          delete this.s.saved[step.id]
          throw e
        }
        if (step.id === 'lines') {
          // Weighed before they go; a slow reading doesn't hold up the game.
          this.held = (await Promise.race([this.lines.weigh?.().catch(() => undefined), this.sys.wait(4000)])) || {}
          const r = this.lines.pauseIdle()
          this.s.later = r.busy
          this.s.freed = 0
          this.notePaused(r.paused)
          if (r.paused.length) done.push(`paused ${r.paused.length} line${r.paused.length === 1 ? '' : 's'}${gained(this.s.freed)}`)
        }
      } catch (e) {
        this.s.notes[step.id] = { text: (e as Error).message, failed: true }
        failed.push(`${step.label}: ${(e as Error).message}`)
      }
      this.save()
    }
    // Everything that needs an administrator, behind one prompt.
    if (prompt.length) {
      const asked = await this.sys.elevate(prompt.map((p) => p.text).join(this.sys.platform === 'darwin' ? '; ' : '\n'))
      for (const { step, on } of prompt) {
        const saved = this.s.saved[step.id] as never
        // Services take a moment to show their new state.
        let ok = false
        for (let i = 0; asked === 'yes' && !ok && i < 5; i++) {
          if (i) await this.sys.wait(600)
          ok = await step.admin!.check(saved, on)
        }
        const why = asked === 'yes' ? 'not everything changed' : asked === 'late' ? 'nobody answered the prompt on the computer' : 'permission wasn’t given'
        // Put back, or refused before anything changed: nothing left to remember. Otherwise keep what was there.
        if (on ? asked === 'no' : ok) delete this.s.saved[step.id]
        if (ok && !on) await step.admin!.reopen?.(saved)?.catch(() => {})
        if (ok && on) {
          // It took, but broke something it shouldn't: put it straight back.
          const wrong = await step.admin!.after?.(saved)
          if (wrong) {
            const back = await this.sys.elevate(step.admin!.off(saved))
            const undone = back === 'yes' && (await step.admin!.check(saved, false))
            if (undone) {
              delete this.s.saved[step.id]
              await step.admin!.reopen?.(saved)?.catch(() => {})
            }
            const text = undone ? wrong : `${wrong} Putting it back needs permission: switch modes again to try.`
            this.s.notes[step.id] = { text, failed: true }
            failed.push(`${step.label}: ${text}`)
          }
        }
        if (ok) continue
        if (on) this.s.notes[step.id] = { text: `${why[0]!.toUpperCase()}${why.slice(1)}.`, failed: true }
        failed.push(on ? `${step.label}: ${why}` : `${step.label} couldn’t be put back: ${why}`)
      }
      this.save()
    }
    // Programs: closed when gaming or focus starts (or when you tick one while it's on), opened again after.
    if (CLOSES(mode)) {
      const list = this.appsOf(mode)
      // From one of the two straight to the other: what this one leaves open opens again.
      const lost = entering ? await this.reopen(this.s.closed.filter((x) => x.id && !list.includes(x.id))) : []
      if (lost.length) failed.push(`couldn’t reopen ${lost.join(', ')}`)
      const want = list.filter((id) => entering || !hadApps.has(id))
      if (want.length) {
        const r = await closeApps(this.sys, (await appsOpen(this.sys)).filter((a) => want.includes(a.id)))
        this.s.closed = [...this.s.closed.filter((x) => !r.closed.some((a) => a.path === x.path)), ...r.closed.map(({ id, name, path }) => ({ id, name, path }))]
        if (r.closed.length) done.push(`closed ${r.closed.map((a) => a.name).join(', ')}`)
        if (r.open.length) failed.push(`${r.open.map((a) => a.name).join(', ')} stayed open (it may be asking to save)`)
      }
    } else if (this.s.closed.length) {
      const lost = await this.reopen()
      if (lost.length) failed.push(`couldn’t reopen ${lost.join(', ')}`)
    }
    for (const step of this.all) {
      if (!step.once || !this.wants(step, mode) || !(entering || !had.has(step.id))) continue
      try {
        const note = await step.once()
        if (note) this.s.notes[step.id] = { text: note }
      } catch (e) {
        this.s.notes[step.id] = { text: (e as Error).message, failed: true }
        failed.push(`${step.label}: ${(e as Error).message}`)
      }
    }
    this.save()
    this.tick()
    this.changed()
    const head = entering ? (mode === 'normal' ? 'Back to your own settings' : `${NAMES[mode]} is on`) : undefined
    const what = done.length ? `: ${done.join(', ')}` : ''
    return [head && `${head}${what}.`, ...failed.map((f) => `${f[0]!.toUpperCase()}${f.slice(1).replace(/\.$/, '')}.`)].filter(Boolean).join(' ') || undefined
  }
}

export const modesFile = (dataDir: string): string => path.join(dataDir, 'modes.json')
