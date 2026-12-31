import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import { which } from './env'
import { peerHealth, tailnetWarnings, type PeerHealth, type TailnetWarning } from './tailnet-health'
import { parseWhois, type WhoisInfo } from './tailnet-id'
import { deviceName, usefulHostName } from './device-name'
import { isRouter, parseBool, sharedSubnets } from './home-routes'

function binary(): string | null {
  if (process.env.SB_TAILSCALE) return process.env.SB_TAILSCALE
  const known =
    process.platform === 'win32'
      ? ['C:\\Program Files\\Tailscale\\tailscale.exe']
      : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']
  for (const k of known) if (fs.existsSync(k)) return k
  // Inside WSL, Tailscale usually runs on the Windows side.
  return which('tailscale') ?? (fs.existsSync('/mnt/c/Program Files/Tailscale/tailscale.exe') ? '/mnt/c/Program Files/Tailscale/tailscale.exe' : null)
}

/**
 * The environment to run the Tailscale CLI with. On macOS the Standalone app's CLI is the app's own
 * binary: started without a terminal (Switchboard from launchd, Finder or `open`), it tries to start
 * the GUI instead, prints "The Tailscale GUI failed to start…" and exits 0. TAILSCALE_BE_CLI=1 makes
 * it answer as the CLI. Every call to the binary goes through this.
 */
export function cliEnv(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return platform === 'darwin' ? { ...env, TAILSCALE_BE_CLI: '1' } : env
}

/** The open-source `tailscaled` daemon's socket on macOS (Homebrew or the standalone CLI install). */
export const DAEMON_SOCKET = '/var/run/tailscaled.socket'

/**
 * A Mac can have both the Tailscale app and the open-source `tailscaled` daemon. The CLI talks to the
 * app by default, so when the app is signed out but the daemon is the one connected (it is then what
 * puts this Mac on the tailnet), every call must name the daemon's socket. Only then: an app that's
 * running wins, and so does anything doubtful.
 */
export function useDaemonSocket(app: string | undefined, daemon: string | undefined): boolean {
  return app !== 'Running' && daemon === 'Running'
}

let socketPick: { at: number; use: boolean; ttl: number } | undefined
let socketProbe: Promise<boolean> | undefined

const backendState = (bin: string, extra: string[]): Promise<string | undefined> =>
  new Promise((resolve) =>
    execFile(bin, [...extra, 'status', '--json'], { timeout: 6000, windowsHide: true, env: cliEnv() }, (_e, stdout) => {
      try {
        resolve((JSON.parse(String(stdout)) as { BackendState?: string }).BackendState)
      } catch {
        resolve(undefined)
      }
    })
  )

/** `--socket=…` when this Mac's connected Tailscale is the daemon, not the app (checked every 5 minutes, or 15 s while neither is up). */
async function socketArgs(bin: string): Promise<string[]> {
  if (process.platform !== 'darwin' || process.env.SB_TAILSCALE || !fs.existsSync(DAEMON_SOCKET)) return []
  if (!socketPick || Date.now() - socketPick.at > socketPick.ttl) {
    socketProbe ??= (async () => {
      const app = await backendState(bin, [])
      const daemon = app === 'Running' ? undefined : await backendState(bin, [`--socket=${DAEMON_SOCKET}`])
      const use = useDaemonSocket(app, daemon)
      // Neither is up yet (the daemon still connecting at boot): look again soon, not in 5 minutes.
      socketPick = { at: Date.now(), use, ttl: app === 'Running' || daemon === 'Running' ? 5 * 60_000 : 15_000 }
      return use
    })().finally(() => (socketProbe = undefined))
    await socketProbe
  }
  return socketPick?.use ? [`--socket=${DAEMON_SOCKET}`] : []
}

/** The same, for a command that can't wait: what was last found (a call to `run` finds it first). */
const knownSocketArgs = (): string[] => (socketPick?.use ? [`--socket=${DAEMON_SOCKET}`] : [])

/**
 * `out` is everything the CLI said, for messages; `json` is stdout alone, for parsing, since the CLI
 * also writes warnings to stderr (a Mac's daemon one release apart says "client version … != …").
 */
async function run(args: string[], timeout = 15000): Promise<{ ok: boolean; out: string; json: string }> {
  const bin = binary()
  if (!bin) return { ok: false, out: 'Tailscale isn’t installed on this computer.', json: '' }
  const sock = await socketArgs(bin)
  return new Promise((resolve) => {
    execFile(bin, [...sock, ...args], { timeout, windowsHide: true, env: cliEnv() }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() || (err?.message ?? ''), json: String(stdout ?? '') })
    })
  })
}

export interface TailnetSelf {
  dnsName: string
  ip?: string
  /** The Tailscale account this machine is signed in to (you@example.com). */
  login?: string
  peers: ({ name: string; hostName?: string; os: string; online: boolean; dnsName?: string; ips?: string[] } & PeerHealth)[]
  /** What's wrong or worth knowing (key expiring, update, Tailscale's own warnings), worst first. */
  warnings?: TailnetWarning[]
  /** This computer's own key expiry (ms), when it has one. */
  keyExpiry?: number
  /** This computer is an exit node for the others. */
  offersExit?: boolean
  /** The exit node this computer uses now, if any: online false means its traffic is stopped. */
  exitActive?: { name?: string; online: boolean }
  /** IPv4 networks your machines share through Tailscale (subnet routes). */
  sharedSubnets?: string[]
  /** This computer shares a network itself (a subnet router). */
  router?: boolean
}

export type TailnetProblem = { error: string; fix?: 'install' | 'login' | 'up'; actionUrl?: string }

/** The installed Tailscale's version (`tailscale version`), for Setup; null when it isn't installed. */
export async function tailscaleVersion(): Promise<string | null> {
  if (!binary()) return null
  const r = await run(['version'], 10000)
  return r.out.match(/\d+\.\d+\.\d+/)?.[0] ?? 'installed'
}

/** Tailscale's BackendState, said plainly, with what Switchboard can do about it. */
export function stateProblem(state: string): TailnetProblem {
  switch (state) {
    case 'NeedsLogin':
      return { error: 'Tailscale isn’t signed in on this computer.', fix: 'login' }
    case 'Stopped':
      return { error: 'Tailscale is turned off on this computer.', fix: 'up' }
    case 'NeedsMachineAuth':
      return { error: 'This computer is waiting for approval in your Tailscale admin console.', actionUrl: 'https://login.tailscale.com/admin/machines' }
    case 'Starting':
    case 'NoState':
      return { error: 'Tailscale is still starting. Try again in a moment.' }
    default:
      return { error: `Tailscale is ${state.toLowerCase()}.` }
  }
}

export async function tailnetStatus(): Promise<TailnetSelf | TailnetProblem> {
  if (!binary()) return { error: 'Tailscale isn’t installed on this computer.', fix: 'install' }
  const r = await run(['status', '--json'], 8000)
  if (!r.ok) {
    // `status` fails outright when the Tailscale service isn't running at all.
    if (/not running|failed to connect|connection refused|NeedsLogin|Logged out/i.test(r.out)) {
      return /NeedsLogin|Logged out/i.test(r.out) ? stateProblem('NeedsLogin') : { error: 'Tailscale isn’t running on this computer.', fix: 'up' }
    }
    return { error: r.out.split('\n')[0] || 'Tailscale isn’t running.' }
  }
  try {
    const j = JSON.parse(r.json)
    if (j.BackendState && j.BackendState !== 'Running') return stateProblem(String(j.BackendState))
    const self = j.Self ?? {}
    return {
      dnsName: String(self.DNSName ?? '').replace(/\.$/, ''),
      ip: (self.TailscaleIPs as string[] | undefined)?.find((ip) => ip.includes('.')),
      login: (j.User?.[String(self.UserID)]?.LoginName as string | undefined) || undefined,
      peers: Object.values((j.Peer ?? {}) as Record<string, { HostName: string; OS: string; Online: boolean; DNSName?: string; TailscaleIPs?: string[] }>).map((p) => ({
        // Its MagicDNS name, as the admin console shows it (see device-name.ts); its own name too, to match on.
        name: deviceName(p),
        hostName: usefulHostName(p.HostName),
        os: p.OS,
        online: !!p.Online,
        dnsName: p.DNSName ? String(p.DNSName).replace(/\.$/, '') : undefined,
        ips: Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs.map(String) : undefined,
        ...peerHealth(p as unknown as Record<string, unknown>)
      })),
      warnings: tailnetWarnings(j),
      sharedSubnets: sharedSubnets(j),
      router: isRouter(j),
      offersExit: Array.isArray(self.AllowedIPs) && (self.AllowedIPs as unknown[]).includes('0.0.0.0/0'),
      exitActive: j.ExitNodeStatus
        ? {
            online: !!j.ExitNodeStatus.Online,
            name: (() => {
              const p = Object.values((j.Peer ?? {}) as Record<string, { ID?: string; ExitNode?: boolean; HostName?: string; DNSName?: string }>).find((x) => x.ExitNode || x.ID === j.ExitNodeStatus.ID)
              return p ? (p.DNSName ? String(p.DNSName).split('.')[0] : p.HostName) : undefined
            })()
          }
        : undefined,
      keyExpiry: typeof self.KeyExpiry === 'string' && Date.parse(self.KeyExpiry) > 0 ? Date.parse(self.KeyExpiry) : undefined
    }
  } catch {
    // Not JSON: say what it said instead (the first line), which is what someone can act on.
    const first = r.out.split('\n').find((l) => l.trim())?.trim().slice(0, 200)
    if (first && /GUI failed to start/i.test(first)) return { error: `Tailscale answered as its app instead of its command line: ${first}` }
    return { error: first ? `Tailscale said: ${first}` : 'Tailscale said nothing about its status.' }
  }
}

/** Tailscale's sign-in page in what `tailscale login` / `up` printed. */
export function findLoginUrl(out: string): string | undefined {
  return out.match(/https:\/\/login\.tailscale\.com\/a\/[\w-]+/)?.[0]
}

let signing: Promise<{ ok: boolean; url?: string; error?: string }> | null = null

/**
 * Sign this computer in to Tailscale (`login`), or turn it back on (`up`). Resolves with the
 * sign-in page as soon as Tailscale prints it, or when the command ends. The command keeps
 * running in the background until you finish in the browser (`done` then fires), five minutes at
 * most.
 */
export function tailscaleSignIn(step: 'login' | 'up', done: (ok: boolean) => void): Promise<{ ok: boolean; url?: string; error?: string }> {
  const bin = binary()
  if (!bin) return Promise.resolve({ ok: false, error: 'Tailscale isn’t installed on this computer.' })
  if (signing) return signing
  signing = new Promise((resolve) => {
    let out = ''
    let answered = false
    const answer = (r: { ok: boolean; url?: string; error?: string }): void => {
      if (!answered) (answered = true), resolve(r)
    }
    const p = spawn(bin, [...knownSocketArgs(), step], { windowsHide: true, env: cliEnv() })
    const kill = setTimeout(() => p.kill(), 5 * 60_000)
    const read = (d: Buffer): void => {
      out += d.toString()
      const url = findLoginUrl(out)
      if (url) answer({ ok: true, url })
    }
    p.stdout.on('data', read)
    p.stderr.on('data', read)
    p.on('error', (e) => answer({ ok: false, error: e.message }))
    p.on('close', (code) => {
      clearTimeout(kill)
      signing = null
      const ok = code === 0
      const why = out.trim().split('\n').find((l) => /error|requires|denied|access/i.test(l)) ?? out.trim().split('\n')[0]
      answer(ok ? { ok: true } : { ok: false, error: why ? `Tailscale said: ${why.slice(0, 200)}` : 'Tailscale didn’t start. Open the Tailscale app instead.' })
      done(ok)
    })
  })
  return signing
}

/** Who a tailnet address is: its account (none for tagged machines), tags and machine name. */
export async function whois(ip: string): Promise<WhoisInfo | undefined> {
  if (!/^[0-9a-fA-F:.]{2,45}$/.test(ip)) return undefined
  const r = await run(['whois', '--json', ip], 5000)
  if (!r.ok) return undefined
  try {
    return parseWhois(JSON.parse(r.json))
  } catch {
    return undefined
  }
}

/** The Tailscale account behind a tailnet address (the device calling the hub directly). */
export async function whoisLogin(ip: string): Promise<string | undefined> {
  return (await whois(ip))?.login
}

/** A path the Tailscale CLI can open: Windows' tailscale.exe, called from WSL, needs a Windows path. */
function cliPath(bin: string, file: string): string {
  if (process.platform !== 'linux' || !/\.exe$/i.test(bin) || !file.startsWith('/')) return file
  try {
    return execFileSync('wslpath', ['-w', file], { encoding: 'utf8', timeout: 5000 }).trim() || file
  } catch {
    return file
  }
}

/**
 * Send files with Taildrop (`tailscale file cp`) to one of your devices, for those without
 * Switchboard (a phone). `target` is its tailnet address or name. Tailscale resumes on its own
 * where it can (not into a Mac or an iPhone). `onPercent` gets what the CLI reports, if anything.
 */
export function taildropSend(files: string[], target: string, o: { signal?: AbortSignal; onPercent?: (p: number) => void } = {}): Promise<{ ok: boolean; error?: string }> {
  const bin = binary()
  if (!bin) return Promise.resolve({ ok: false, error: 'Tailscale isn’t installed on this computer.' })
  if (!/^[\w.:-]{1,253}$/.test(target)) return Promise.resolve({ ok: false, error: 'That isn’t a device on your tailnet.' })
  return new Promise((resolve) => {
    let out = ''
    const p = spawn(bin, [...knownSocketArgs(), 'file', 'cp', '--update-interval=1s', ...files.map((f) => cliPath(bin, f)), `${target}:`], { windowsHide: true, env: cliEnv() })
    const stop = (): void => void p.kill()
    o.signal?.addEventListener('abort', stop, { once: true })
    const read = (d: Buffer): void => {
      const s = d.toString()
      out = (out + s).slice(-4000)
      const pct = [...s.matchAll(/(\d{1,3}(?:\.\d+)?)%/g)].pop()?.[1]
      if (pct) o.onPercent?.(Math.min(100, Number(pct)))
    }
    p.stdout.on('data', read)
    p.stderr.on('data', read)
    p.on('error', (e) => resolve({ ok: false, error: e.message }))
    p.on('close', (code) => {
      o.signal?.removeEventListener('abort', stop)
      if (o.signal?.aborted) return resolve({ ok: false, error: 'Cancelled.' })
      if (code === 0) return resolve({ ok: true })
      const why = out.trim().split('\n').filter((l) => !/%/.test(l)).pop()
      resolve({ ok: false, error: why ? `Tailscale said: ${why.slice(0, 200)}` : 'Taildrop didn’t send it.' })
    })
  })
}

/**
 * Send this computer's internet traffic through an exit node (its tailnet address), keeping the
 * local network reachable; `null` stops. Changes Tailscale's settings on this computer.
 */
export async function setExitNode(address: string | null): Promise<{ ok: boolean; error?: string }> {
  if (address !== null && !/^[0-9a-fA-F:.]{2,45}$/.test(address)) return { ok: false, error: 'That isn’t an exit node on your tailnet.' }
  const r = await run(address ? ['set', `--exit-node=${address}`, '--exit-node-allow-lan-access=true'] : ['set', '--exit-node='], 15000)
  return r.ok ? { ok: true } : { ok: false, error: r.out.split('\n')[0]?.slice(0, 200) || 'Tailscale said no.' }
}

/** "Use Tailscale subnets" (accept-routes) on this computer: true, false, or undefined when unknown. */
export async function acceptRoutes(): Promise<boolean | undefined> {
  const r = await run(['get', 'accept-routes'], 8000)
  return r.ok ? parseBool(r.out) : undefined
}

export async function setAcceptRoutes(on: boolean): Promise<{ ok: boolean; error?: string }> {
  const r = await run(['set', `--accept-routes=${on}`], 15000)
  return r.ok ? { ok: true } : { ok: false, error: r.out.split('\n')[0]?.slice(0, 200) || 'Tailscale said no.' }
}

/** Publish the hub on the tailnet only (never Funnel) with Tailscale's HTTPS certificate. */
export async function serveOn(httpsPort: number, localPort: number): Promise<{ ok: boolean; error?: string; actionUrl?: string }> {
  const r = await run(['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${localPort}`], 20000)
  if (r.ok) return { ok: true }
  const url = r.out.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0]
  return {
    ok: false,
    actionUrl: url,
    error: url ? 'Turn on HTTPS certificates for your tailnet, then try again.' : r.out.split('\n')[0]
  }
}

export async function serveOff(httpsPort: number): Promise<void> {
  await run(['serve', `--https=${httpsPort}`, 'off'], 10000)
}

/** Publish a local web server (a dev server on :5173…) on the tailnet only, at the same port. */
export async function sharePort(port: number): Promise<{ ok: boolean; error?: string; actionUrl?: string }> {
  return serveOn(port, port)
}

export async function unsharePort(port: number): Promise<void> {
  await serveOff(port)
}

/** Local web server URLs a terminal printed: `http://localhost:5173/`, `http://127.0.0.1:3000`. */
export function findPorts(lines: string[]): number[] {
  const out: number[] = []
  const re = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/g
  for (const l of lines) {
    for (const m of l.matchAll(re)) {
      const p = Number(m[1])
      if (p >= 80 && p <= 65535 && !out.includes(p)) out.push(p)
    }
  }
  return out.slice(-6)
}

/**
 * Sign-in links a CLI printed (`claude.ai/oauth/authorize…`, `auth.openai.com/…/device`), so
 * they can be opened or scanned on a phone. `lines` must already have wrapped rows joined.
 */
export function findAuthLinks(lines: string[]): string[] {
  const out: string[] = []
  for (const l of lines) {
    for (const m of l.matchAll(/\bhttps:\/\/[^\s"'<>()\[\]{}]+/g)) {
      const url = m[0].replace(/[.,;:!?]+$/, '')
      if (url.length > 2000 || /localhost|127\.0\.0\.1/.test(url)) continue
      if (!/oauth|authoriz|\/login|\/device|sign-?in|\/activate|\/auth\b|auth\.|accounts\.google/i.test(url)) continue
      if (!out.includes(url)) out.push(url)
    }
  }
  return out.slice(-3)
}

/** What a peer's Switchboard says at /health over the tailnet, or null when there's none. */
export async function probeSwitchboard(dnsName: string, port: number): Promise<PeerSwitchboard | null> {
  const ask = async (base: string): Promise<PeerSwitchboard | null> => {
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3500) })
      if (!r.ok) return null
      const j = (await r.json()) as { app?: string; version?: string; live?: number }
      return j.app === 'switchboard' ? { url: base, version: j.version, live: typeof j.live === 'number' ? j.live : undefined } : null
    } catch {
      return null
    }
  }
  // Both at once: a computer that answers neither would be waited for twice. HTTPS wins when both do.
  const plain = ask(`http://${dnsName}:${port}`)
  return (await ask(`https://${dnsName}:${port}`)) ?? (await plain)
}

export interface PeerSwitchboard {
  url: string
  version?: string
  live?: number
}

/**
 * Asks your other computers for their Switchboard, and doesn't wait long for one it asked before:
 * a computer that's on without one answers nothing at all, every time. Its last answer stands in,
 * and what it says later counts the next time.
 */
export class PeerProbe {
  private last = new Map<string, PeerSwitchboard | null>()

  constructor(
    private probe: typeof probeSwitchboard = probeSwitchboard,
    private patience = 800
  ) {}

  async ask(dnsName: string, port: number, fresh = false): Promise<PeerSwitchboard | null> {
    const now = this.probe(dnsName, port).then((r) => (this.last.set(dnsName, r), r))
    const before = this.last.get(dnsName)
    if (fresh || before === undefined) return now
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = new Promise<PeerSwitchboard | null>((r) => (timer = setTimeout(() => r(before), this.patience)))
    return Promise.race([now, soon]).finally(() => clearTimeout(timer))
  }
}
