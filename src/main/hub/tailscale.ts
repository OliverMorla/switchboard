import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { which } from './env'

function binary(): string | null {
  const known =
    process.platform === 'win32'
      ? ['C:\\Program Files\\Tailscale\\tailscale.exe']
      : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']
  for (const k of known) if (fs.existsSync(k)) return k
  // Inside WSL, Tailscale usually runs on the Windows side.
  return which('tailscale') ?? (fs.existsSync('/mnt/c/Program Files/Tailscale/tailscale.exe') ? '/mnt/c/Program Files/Tailscale/tailscale.exe' : null)
}

function run(args: string[], timeout = 15000): Promise<{ ok: boolean; out: string }> {
  const bin = binary()
  if (!bin) return Promise.resolve({ ok: false, out: 'Tailscale is not installed on this machine.' })
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() || (err?.message ?? '') })
    })
  })
}

export interface TailnetSelf {
  dnsName: string
  ip?: string
  /** The Tailscale account this machine is signed in to (you@example.com). */
  login?: string
  peers: { name: string; os: string; online: boolean; dnsName?: string }[]
}

export async function tailnetStatus(): Promise<TailnetSelf | { error: string }> {
  const r = await run(['status', '--json'], 8000)
  if (!r.ok) return { error: r.out.split('\n')[0] || 'Tailscale is not running.' }
  try {
    const j = JSON.parse(r.out)
    if (j.BackendState && j.BackendState !== 'Running') return { error: `Tailscale is ${String(j.BackendState).toLowerCase()}.` }
    const self = j.Self ?? {}
    return {
      dnsName: String(self.DNSName ?? '').replace(/\.$/, ''),
      ip: (self.TailscaleIPs as string[] | undefined)?.find((ip) => ip.includes('.')),
      login: (j.User?.[String(self.UserID)]?.LoginName as string | undefined) || undefined,
      peers: Object.values((j.Peer ?? {}) as Record<string, { HostName: string; OS: string; Online: boolean; DNSName?: string }>).map((p) => ({
        // Windows' automatic names (WIN-8C3K1XZ7Q2M, DESKTOP-…) say nothing; the tailnet name does.
        name: /^(WIN|DESKTOP|LAPTOP)-[A-Z0-9]{5,}$/i.test(p.HostName) && p.DNSName ? String(p.DNSName).split('.')[0]! : p.HostName,
        os: p.OS,
        online: !!p.Online,
        dnsName: p.DNSName ? String(p.DNSName).replace(/\.$/, '') : undefined
      }))
    }
  } catch {
    return { error: 'Could not read Tailscale status.' }
  }
}

/** The Tailscale account behind a tailnet address (the device calling the hub directly). */
export async function whoisLogin(ip: string): Promise<string | undefined> {
  const r = await run(['whois', '--json', ip], 5000)
  if (!r.ok) return undefined
  try {
    return (JSON.parse(r.out).UserProfile?.LoginName as string | undefined) || undefined
  } catch {
    return undefined
  }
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
export async function probeSwitchboard(dnsName: string, port: number): Promise<{ url: string; version?: string; live?: number } | null> {
  for (const base of [`https://${dnsName}:${port}`, `http://${dnsName}:${port}`]) {
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3500) })
      if (!r.ok) continue
      const j = (await r.json()) as { app?: string; version?: string; live?: number }
      if (j.app === 'switchboard') return { url: base, version: j.version, live: typeof j.live === 'number' ? j.live : undefined }
    } catch {
      /* not there */
    }
  }
  return null
}
