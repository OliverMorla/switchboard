import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { HostState } from '../shared/protocol'
import { tailnetStatus } from './hub/tailscale'

/**
 * Switchboard Host: a small Windows service that shows this PC's sign-in screen, lock screen and
 * admin prompts to your own devices (resources/host). The app turns it on and off through one UAC
 * prompt, and asks it whether a secure screen is up while the screen is shared.
 */

const DIR = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Switchboard Host')
/** Its own local port (outside the hub's 47317–47337), and the Tailscale HTTPS port in front of it. */
export const HOST_PORT = 47340
export const HOST_HTTPS_PORT = 7318

interface HostPublic {
  version: string
  port: number
  mode: 'serve' | 'direct'
  httpsPort: number
}

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T
  } catch {
    return null
  }
}

/** What the installed service says about itself (no secrets), or null when it isn't installed. */
export function hostPublic(): HostPublic | null {
  return process.platform === 'win32' ? readJson<HostPublic>(path.join(DIR, 'public.json')) : null
}

/** The service's live state, from its loopback-only status page. */
export function hostLive(port = hostPublic()?.port ?? HOST_PORT): Promise<{ secure: boolean; desktop: string; signedIn: boolean; helper: boolean; dismiss?: boolean } | null> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/status', timeout: 800 }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          resolve(res.statusCode === 200 ? JSON.parse(body) : null)
        } catch {
          resolve(null)
        }
      })
    })
    req.on('error', () => resolve(null))
    req.on('timeout', () => (req.destroy(), resolve(null)))
  })
}

/**
 * Has the service close Windows' passkey and sign-in dialogs ("Windows Security") on the normal
 * desktop. Its helper runs as the system, which Windows lets through; Switchboard's own input can't
 * reach those dialogs. Closing one cancels it. Only from this PC, and only Host 0.5.21 and later
 * (its status says `dismiss`).
 */
export function hostDismiss(port = hostPublic()?.port ?? HOST_PORT): Promise<{ found: number; closed: number; reason?: string } | { error: string }> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/dismiss-credentials', timeout: 8000, headers: { 'x-switchboard': 'dismiss' } }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          const j = JSON.parse(body) as { ok?: boolean; found?: number; closed?: number; reason?: string; error?: string }
          if (res.statusCode !== 200 || !j.ok) return resolve({ error: j.error === 'helper' ? 'Sign-in screen access isn’t ready on this computer.' : 'Sign-in screen access didn’t answer in time.' })
          resolve({ found: Number(j.found) || 0, closed: Number(j.closed) || 0, ...(j.reason ? { reason: String(j.reason) } : {}) })
        } catch {
          resolve({ error: res.statusCode === 404 ? 'Update Sign-in screen access in Settings → Devices to close Windows’ dialogs from here.' : 'Sign-in screen access didn’t answer.' })
        }
      })
    })
    req.on('error', () => resolve({ error: 'Sign-in screen access isn’t running on this computer.' }))
    req.on('timeout', () => (req.destroy(), resolve({ error: 'Sign-in screen access didn’t answer in time.' })))
  })
}

function run(file: string, args: string[], timeout = 15000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) =>
    execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() }))
  )
}

/** Tailscale's "Run unattended" (ForceDaemon): without it, nothing reaches this PC before you sign in. */
async function unattended(): Promise<boolean | undefined> {
  const exe = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')
  if (!fs.existsSync(exe)) return undefined
  const r = await run(exe, ['debug', 'prefs'], 8000)
  if (!r.ok) return undefined
  try {
    return JSON.parse(r.out).ForceDaemon === true
  } catch {
    return undefined
  }
}

export async function hostState(appVersion: string): Promise<HostState> {
  if (process.platform !== 'win32') return { supported: false }
  const pub = hostPublic()
  const [svc, live, ua] = await Promise.all([run('sc.exe', ['query', 'SwitchboardHost'], 5000), pub ? hostLive(pub.port) : null, unattended()])
  const running = /STATE\s*:\s*4\s+RUNNING/.test(svc.out)
  return {
    supported: true,
    installed: !!pub,
    running,
    version: pub?.version,
    outdated: !!pub && pub.version !== appVersion,
    mode: pub?.mode,
    signedIn: live?.signedIn,
    unattended: ua
  }
}

/** Where the hub publishes itself: the service follows the same route (and the same account). */
function remoteOf(dataDir: string): { enabled: boolean; mode: string } {
  const cfg = readJson<{ remote?: { enabled?: boolean; mode?: string } }>(path.join(dataDir, 'switchboard.json'))
  return { enabled: !!cfg?.remote?.enabled, mode: cfg?.remote?.mode ?? 'serve' }
}

/** A PIN for the service, hashed here: only the hash travels to the elevated installer. */
export function hashHostPin(pin: string): { salt: string; hash: string; iter: number } {
  const salt = crypto.randomBytes(16)
  const iter = 600_000
  return { salt: salt.toString('base64'), hash: crypto.pbkdf2Sync(pin, salt, iter, 32, 'sha256').toString('base64'), iter }
}

/** Runs install.ps1 elevated (one UAC prompt) and returns what it reported. */
function elevated(script: string, args: string[]): Promise<{ ok: boolean; error?: string; warnings?: string[] }> {
  const result = path.join(os.tmpdir(), `sb-host-${crypto.randomBytes(6).toString('hex')}.json`)
  // Start-Process joins its arguments with spaces, so every value is quoted, and single quotes doubled for PowerShell.
  const q = (s: string): string => `'"${s.replace(/'/g, "''")}"'`
  const list = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args, '-Result', result].map((a) => (a.startsWith('-') ? `'${a}'` : q(a)))
  const cmd = `Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @(${list.join(',')})`
  return run('powershell.exe', ['-NoProfile', '-Command', cmd], 180_000).then((r) => {
    const out = readJson<{ ok: boolean; error?: string; warnings?: string[] }>(result)
    fs.rmSync(result, { force: true })
    if (out) return { ...out, warnings: out.warnings?.filter(Boolean) }
    if (/cancel/i.test(r.out)) return { ok: false, error: 'You cancelled the Windows permission prompt, so nothing changed.' }
    return { ok: false, error: r.out.split('\n')[0] || 'The installer didn’t report back.' }
  })
}

export async function hostInstall(o: {
  resourcesDir: string
  dataDir: string
  version: string
  pin?: string
  unattended: boolean
  keepDevices: boolean
}): Promise<{ ok: boolean; error?: string; warnings?: string[] }> {
  if (process.platform !== 'win32') return { ok: false, error: 'Sign-in screen access is for Windows.' }
  if (o.pin !== undefined && !/^\d{6,12}$/.test(o.pin)) return { ok: false, error: 'The PIN is 6 to 12 digits.' }
  const remote = remoteOf(o.dataDir)
  if (!remote.enabled || (remote.mode !== 'serve' && remote.mode !== 'direct'))
    return { ok: false, error: 'Turn on remote access through Tailscale first (Settings → Devices).' }
  const ts = await tailnetStatus()
  if ('error' in ts) return { ok: false, error: ts.error }
  if (!ts.login) return { ok: false, error: 'Tailscale doesn’t say which account this computer is on, so access can’t be limited to you.' }
  // Where the page may be shown inside Switchboard: its own pages on the tailnet, and the desktop app.
  const ancestors = ["'self'", 'file:', `https://${ts.dnsName}:*`, ...(ts.ip ? [`http://${ts.ip}:*`] : [])].join(' ')
  const config = path.join(os.tmpdir(), `sb-host-cfg-${crypto.randomBytes(6).toString('hex')}.json`)
  fs.writeFileSync(
    config,
    JSON.stringify({
      version: o.version,
      port: HOST_PORT,
      httpsPort: HOST_HTTPS_PORT,
      mode: remote.mode,
      owner: ts.login,
      ancestors,
      pin: o.pin ? hashHostPin(o.pin) : null,
      unattended: o.unattended,
      keepDevices: o.keepDevices
    }),
    { mode: 0o600 }
  )
  const src = path.join(o.resourcesDir, 'host')
  const r = await elevated(path.join(src, 'install.ps1'), ['-Action', 'install', '-Source', src, '-Icon', path.join(o.resourcesDir, 'icon.png'), '-Config', config])
  fs.rmSync(config, { force: true })
  return r
}

export function hostUninstall(resourcesDir: string): Promise<{ ok: boolean; error?: string; warnings?: string[] }> {
  if (process.platform !== 'win32') return Promise.resolve({ ok: true })
  return elevated(path.join(resourcesDir, 'host', 'install.ps1'), ['-Action', 'uninstall'])
}
