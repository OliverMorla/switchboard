import { execFile, execFileSync } from 'node:child_process'
import type { AgentDef, Profile, SetupState } from '../../shared/protocol'
import { expandHome, which } from './env'
import { shellQuote } from './mcp'
import { tailscaleVersion } from './tailscale'

const isWin = process.platform === 'win32'

const firstVersion = (s: string): string | null => {
  const m = /\bv?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)\b/.exec(s)
  return m ? m[1]! : s.trim() ? s.trim().split('\n')[0]!.slice(0, 30) : null
}

/** `<cmd> --version` on this machine, or null when it isn't installed. */
export function localVersion(cmd: string): Promise<string | null> {
  const found = which(cmd)
  if (!found) return Promise.resolve(null)
  return new Promise((resolve) => {
    const shell = isWin && /\.(cmd|bat)$/i.test(found)
    execFile(shell ? `"${found}"` : found, ['--version'], { timeout: 10_000, windowsHide: true, shell }, (err, out, errOut) => {
      const text = `${out ?? ''}${errOut ?? ''}`
      resolve(firstVersion(text) ?? (err ? 'installed' : 'installed'))
    })
  })
}

/**
 * `<cmd> --version` now, waiting at most `ms`: for a launch whose arguments depend on it before the
 * hub's own check has answered. Null: not installed. Undefined: no answer in time.
 */
export function versionNow(cmd: string, wsl: boolean, ms: number): string | null | undefined {
  if (wsl && !/^[\w.-]+$/.test(cmd)) return undefined
  const found = wsl ? 'wsl.exe' : which(cmd)
  if (!found) return null
  const shell = !wsl && isWin && /\.(cmd|bat)$/i.test(found)
  const args = wsl ? ['-e', 'bash', '-lic', `command -v ${cmd} >/dev/null 2>&1 && ${cmd} --version 2>&1 | head -n1`] : ['--version']
  try {
    const out = execFileSync(shell ? `"${found}"` : found, args, { timeout: ms, windowsHide: true, shell, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return firstVersion(out) ?? (wsl && !out.trim() ? null : 'installed')
  } catch (e) {
    const err = e as { code?: string; signal?: string; status?: number | null; stdout?: string; stderr?: string }
    if (err.code === 'ETIMEDOUT' || err.signal) return undefined
    // WSL: `command -v` failed, so it isn't installed there. Here: it ran, and said something.
    if (wsl) return err.status === 1 && !String(err.stdout ?? '').trim() ? null : undefined
    return firstVersion(`${err.stdout ?? ''}${err.stderr ?? ''}`) ?? 'installed'
  }
}

/** Versions of several commands inside the default WSL distro, in one round trip. */
export function wslVersions(cmds: string[]): Promise<Record<string, string | null>> {
  const safe = cmds.filter((c) => /^[\w.-]+$/.test(c))
  const script = safe.map((c) => `if command -v ${c} >/dev/null 2>&1; then printf '%s=%s\\n' ${c} "$(timeout 8 ${c} --version 2>&1 | head -n1)"; else printf '%s=\\n' ${c}; fi`).join('; ')
  return new Promise((resolve) => {
    execFile('wsl.exe', ['-e', 'bash', '-lic', script], { timeout: 40_000, windowsHide: true, maxBuffer: 1 << 20 }, (_err, out) => {
      const r: Record<string, string | null> = {}
      for (const c of safe) r[c] = null
      for (const line of String(out ?? '').split('\n')) {
        const i = line.indexOf('=')
        if (i <= 0) continue
        const c = line.slice(0, i).trim()
        const v = line.slice(i + 1).trim()
        if (c in r) r[c] = v ? (firstVersion(v) ?? 'installed') : null
      }
      resolve(r)
    })
  })
}

/** What a status command printed that means "not signed in", even with exit code 0. */
const SIGNED_OUT = /not (logged|signed) in|logged out|not authenticated|unauthenticated|no credentials|please (log|sign) in/i

/** Run `<cmd> <status args>`: true when signed in, false when not, null when it couldn't tell. */
export function localSignedIn(cmd: string, args: string[], env?: Record<string, string>): Promise<boolean | null> {
  const found = which(cmd)
  if (!found) return Promise.resolve(null)
  return new Promise((resolve) => {
    const shell = isWin && /\.(cmd|bat)$/i.test(found)
    execFile(shell ? `"${found}"` : found, args, { timeout: 15_000, windowsHide: true, shell, env: env ? { ...process.env, ...env } : undefined }, (err, out, errOut) => {
      if (err && (err as { killed?: boolean }).killed) return resolve(null)
      resolve(!err && !SIGNED_OUT.test(`${out ?? ''}${errOut ?? ''}`))
    })
  })
}

/** The same inside WSL, for several checks in one round trip. Keys are free-form ids. */
export function wslSignedIn(checks: { key: string; cmd: string; args: string[]; home?: string; envVar?: string }[]): Promise<Record<string, boolean | null>> {
  const safe = checks.filter((c) => /^[\w.-]+$/.test(c.cmd) && c.args.every((a) => /^[\w.-]+$/.test(a)) && (!c.home || /^[\w./-]+$/.test(c.home)) && (!c.envVar || /^\w+$/.test(c.envVar)) && /^[\w.-]+$/.test(c.key))
  if (!safe.length) return Promise.resolve({})
  const pat = SIGNED_OUT.source.replace(/'/g, '')
  const script = safe
    .map((c) => {
      const env = c.home && c.envVar ? `${c.envVar}="$HOME/${c.home}" ` : ''
      return `if command -v ${c.cmd} >/dev/null 2>&1; then out=$(${env}timeout 12 ${c.cmd} ${c.args.join(' ')} 2>&1); rc=$?; if [ $rc -eq 0 ] && ! printf '%s' "$out" | grep -qiE '${pat}'; then echo ${c.key}=1; elif [ $rc -eq 124 ]; then echo ${c.key}=?; else echo ${c.key}=0; fi; fi`
    })
    .join('; ')
  return new Promise((resolve) => {
    execFile('wsl.exe', ['-e', 'bash', '-lic', script], { timeout: 60_000, windowsHide: true, maxBuffer: 1 << 20 }, (_err, out) => {
      const r: Record<string, boolean | null> = {}
      for (const line of String(out ?? '').split('\n')) {
        const m = /^([\w.-]+)=([01?])\s*$/.exec(line.trim())
        if (m) r[m[1]!] = m[2] === '?' ? null : m[2] === '1'
      }
      resolve(r)
    })
  })
}

export const isWslProfile = (p: Profile): boolean => /(^|[\\/])wsl(\.exe)?$/i.test(p.command)

/** Where an extra account keeps its sign-in: `~/.switchboard/accounts/claude-work`. */
export function accountHome(p: Profile, envVar: string): string | undefined {
  const v = p.env?.[envVar]
  if (v?.startsWith('~/')) return v.slice(2)
  const m = new RegExp(`export ${envVar}="\\$HOME/([^"]+)"`).exec(p.args.at(-1) ?? '')
  return m?.[1]
}

async function probe(url: string, pick: (j: unknown) => string[]): Promise<{ running: boolean; models: string[] }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return { running: true, models: [] }
    return { running: true, models: pick(await res.json()).slice(0, 40) }
  } catch {
    return { running: false, models: [] }
  }
}

export const LMSTUDIO_URL = 'http://127.0.0.1:1234/v1'
export const OLLAMA_URL = 'http://127.0.0.1:11434'

/** Local model servers, for OpenCode lines that run on your own GPU. */
export async function localModels(): Promise<SetupState['local']> {
  const [lm, ol] = await Promise.all([
    probe(`${LMSTUDIO_URL}/models`, (j) => ((j as { data?: { id: string }[] }).data ?? []).map((m) => m.id).filter((id) => !/embed/i.test(id))),
    probe(`${OLLAMA_URL}/api/tags`, (j) => ((j as { models?: { name: string }[] }).models ?? []).map((m) => m.name))
  ])
  return {
    lmstudio: { installed: !!which('lms') || lm.running, running: lm.running, models: lm.models, url: LMSTUDIO_URL },
    ollama: { installed: !!which('ollama') || ol.running, running: ol.running, models: ol.models }
  }
}

const BASICS: { id: 'node' | 'git' | 'tailscale'; name: string; win: string; mac: string; linux: string; url: string }[] = [
  {
    id: 'node',
    name: 'Node.js',
    win: 'winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements',
    mac: 'brew install node',
    linux: 'curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - && sudo apt-get install -y nodejs',
    url: 'https://nodejs.org'
  },
  {
    id: 'git',
    name: 'Git',
    win: 'winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements',
    mac: 'xcode-select --install',
    linux: 'sudo apt-get install -y git',
    url: 'https://git-scm.com'
  },
  {
    id: 'tailscale',
    name: 'Tailscale',
    win: 'winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements',
    mac: 'brew install --cask tailscale',
    linux: 'curl -fsSL https://tailscale.com/install.sh | sh',
    url: 'https://tailscale.com/download'
  }
]

export const basicInstall = (id: string, where: 'local' | 'wsl'): string | undefined => {
  const b = BASICS.find((x) => x.id === id)
  if (!b) return undefined
  if (where === 'wsl') return b.linux
  return isWin ? b.win : process.platform === 'darwin' ? b.mac : b.linux
}

export function installFor(a: AgentDef, where: 'local' | 'wsl'): string | undefined {
  if (where === 'wsl') return a.install?.linux
  return isWin ? a.install?.win : process.platform === 'darwin' ? (a.install?.mac ?? a.install?.linux) : a.install?.linux
}

/** How to bring an agent up to date here: its own updater, else its installer again (they fetch the latest). */
export function updateFor(a: AgentDef, where: 'local' | 'wsl'): string | undefined {
  return a.update ?? installFor(a, where)
}

/** One script that updates several agents in a row, saying which is which, going on after a failure. */
export function updateScript(steps: { name: string; cmd: string }[], shell: 'powershell' | 'sh'): string {
  const q = (s: string): string => (shell === 'powershell' ? `'${s.replace(/'/g, "''")}'` : shellQuote(s))
  return steps
    .map(({ name, cmd }) =>
      shell === 'powershell'
        ? `Write-Host ''; Write-Host ${q(`== Updating ${name} ==`)}; try { ${cmd} } catch { Write-Host $_ }`
        : `echo; echo ${q(`== Updating ${name} ==`)}; { ${cmd}; } || echo ${q(`${name}: the update didn't finish.`)}`
    )
    .join('; ')
}

/** What's installed, for the Setup page. Takes a few seconds the first time (WSL start-up). */
export async function scanSetup(o: {
  agents: AgentDef[]
  profiles: Profile[]
  wsl: boolean
  tools: SetupState['tools']
  suggestions: SetupState['suggestions']
}): Promise<SetupState> {
  const agents = o.agents.filter((a) => a.agent)
  const cmds = [...new Set([...agents.map((a) => a.command), 'node', 'git'])]
  const [local, wsl, models, tailscale] = await Promise.all([
    Promise.all(cmds.map(async (c) => [c, await localVersion(c)] as const)).then((e) => Object.fromEntries(e)),
    o.wsl ? wslVersions(cmds) : Promise.resolve(undefined),
    localModels(),
    // Through tailscale.ts: on a Mac the app's binary needs to be told to answer as the CLI.
    tailscaleVersion()
  ])
  // Signed in? Each CLI's own status command, for the default sign-in and every extra account.
  const withStatus = agents.filter((a) => a.status?.length)
  const accountsOf = (a: AgentDef): Profile[] => (a.configEnv ? o.profiles.filter((p) => p.kind === a.id && !!p.account) : [])
  const [localIn, wslIn] = await Promise.all([
    Promise.all(
      withStatus.flatMap((a) => [
        local[a.command] ? localSignedIn(a.command, a.status!).then((v) => [`${a.id}`, v] as const) : Promise.resolve([`${a.id}`, undefined] as const),
        ...accountsOf(a)
          .filter((p) => !isWslProfile(p))
          .map((p) => {
            const home = accountHome(p, a.configEnv!)
            return home ? localSignedIn(a.command, a.status!, { [a.configEnv!]: expandHome(`~/${home}`) }).then((v) => [`acct.${p.id}`, v] as const) : Promise.resolve([`acct.${p.id}`, undefined] as const)
          })
      ])
    ).then((e) => Object.fromEntries(e) as Record<string, boolean | null | undefined>),
    o.wsl
      ? wslSignedIn(
          withStatus.flatMap((a) => [
            ...(wsl?.[a.command] ? [{ key: a.id, cmd: a.command, args: a.status! }] : []),
            ...accountsOf(a)
              .filter(isWslProfile)
              .map((p) => ({ key: `acct.${p.id}`, cmd: a.command, args: a.status!, home: accountHome(p, a.configEnv!), envVar: a.configEnv }))
          ])
        )
      : Promise.resolve({} as Record<string, boolean | null>)
  ])

  return {
    platform: process.platform,
    wslAvailable: o.wsl,
    basics: BASICS.map((b) => ({
      id: b.id,
      name: b.name,
      local: b.id === 'tailscale' ? tailscale : (local[b.id] ?? null),
      wsl: b.id === 'tailscale' ? undefined : wsl ? (wsl[b.id] ?? null) : undefined,
      install: basicInstall(b.id, 'local'),
      url: b.url
    })),
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      color: a.color,
      local: local[a.command] ?? null,
      wsl: wsl ? (wsl[a.command] ?? null) : undefined,
      install: a.install,
      update: a.update,
      login: a.login,
      strengths: a.strengths,
      configEnv: a.configEnv,
      mcp: !!a.mcp,
      signedIn: a.status?.length ? { local: localIn[a.id], wsl: wslIn[a.id] } : undefined,
      accounts: o.profiles
        .filter((p) => p.kind === a.id && !!a.configEnv && !!p.account)
        .map((p) => ({ profileId: p.id, name: p.name, signedIn: localIn[`acct.${p.id}`] ?? wslIn[`acct.${p.id}`] }))
    })),
    local: models,
    tools: o.tools,
    suggestions: o.suggestions
  }
}
