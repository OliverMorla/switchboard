import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { SetupReport, SetupSummary } from '../../shared/protocol'
import { tomlStr } from './mcp'

/**
 * "Send my setup to…": your agent skills, Claude Code plugins and MCP servers, gathered here and
 * installed on another of your machines. Adding only: nothing on the other machine is deleted, a
 * skill is replaced only by a newer copy (the old one is kept in a backup folder), and an MCP server
 * it already has is left alone. Keys and tokens stay behind unless asked for.
 */

export const BUNDLE_VERSION = 1
/** Skills Switchboard installs itself; the other machine's own copy is the right one. */
const OWN_SKILLS = new Set(['continue', 'browser', 'switchboard', 'split'])
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', '.DS_Store'])
const SKILL_NAME_RE = /^[A-Za-z0-9][\w.@-]{0,80}$/
const MCP_NAME_RE = /^[A-Za-z0-9][\w.-]{0,63}$/
const PLUGIN_RE = /^[\w.-]{1,80}@[\w.-]{1,80}$/
const REPO_RE = /^[\w.-]{1,80}\/[\w.-]{1,100}$/
const MAX_SKILL_BYTES = 25 * 1024 * 1024
export const MAX_BUNDLE_BYTES = 400 * 1024 * 1024
/** Commands that fetch the server themselves, so they work the same on any machine. */
const RUNNERS = new Set(['npx', 'uvx', 'bunx', 'pnpx', 'pnpm', 'yarn', 'bun', 'uv', 'deno', 'docker', 'podman'])

export interface SkillFile {
  /** Relative, with forward slashes. */
  path: string
  /** Base64. */
  data: string
  exec?: boolean
}
export interface BundleSkill {
  name: string
  /** SKILL.md's modified time (ms): the newer copy wins. */
  mtime: number
  files: SkillFile[]
}
export interface PortableMcp {
  name: string
  agent: 'claude' | 'codex'
  http?: { url: string; transport: 'http' | 'sse'; headers?: Record<string, string> }
  stdio?: {
    command: string
    args: string[]
    /** A globally installed npm package's script, found again on the other machine. */
    npmGlobal?: { pkg: string; script: string }
  }
  env?: Record<string, string>
  /** Headers or env values were left out (keys not sent). */
  keyLeftOut?: boolean
  /** Codex's per-server timeouts, kept as they were. */
  timeouts?: { startup_timeout_sec?: number; tool_timeout_sec?: number }
}
export interface SetupBundle {
  v: number
  from: string
  skills: BundleSkill[]
  plugins: string[]
  marketplaces: { name: string; source: string }[]
  mcp: PortableMcp[]
  skipped: { name: string; why: string }[]
}

// ── Reading this machine ─────────────────────────────────────────────────────

const readText = (f: string): Promise<string> => fsp.readFile(f, 'utf8').catch(() => '')
function parseJson<T>(text: string): T | null {
  try {
    return text.trim() ? (JSON.parse(text) as T) : null
  } catch {
    return null
  }
}

/** Every skill folder under a home's `.agents/skills` and `.claude/skills`, newest SKILL.md per name. */
async function skillDirs(homes: string[]): Promise<Map<string, { dir: string; mtime: number }>> {
  const best = new Map<string, { dir: string; mtime: number }>()
  for (const home of homes) {
    for (const sub of ['.agents/skills', '.claude/skills']) {
      const root = path.join(home, ...sub.split('/'))
      const names = await fsp.readdir(root).catch(() => [] as string[])
      await Promise.all(
        names.map(async (name) => {
          if (!SKILL_NAME_RE.test(name) || OWN_SKILLS.has(name)) return
          const dir = path.join(root, name)
          const st = await fsp.stat(path.join(dir, 'SKILL.md')).catch(() => null)
          if (!st?.isFile()) return
          const had = best.get(name)
          if (!had || st.mtimeMs > had.mtime) best.set(name, { dir, mtime: st.mtimeMs })
        })
      )
    }
  }
  return best
}

async function readSkill(name: string, dir: string, mtime: number): Promise<BundleSkill | null> {
  const files: SkillFile[] = []
  let bytes = 0
  const walk = async (rel: string): Promise<boolean> => {
    const entries = await fsp.readdir(path.join(dir, rel)).catch(() => [] as string[])
    for (const e of entries) {
      if (SKIP_DIRS.has(e)) continue
      const r = rel ? `${rel}/${e}` : e
      const full = path.join(dir, ...r.split('/'))
      const st = await fsp.stat(full).catch(() => null)
      if (!st) continue
      if (st.isDirectory()) {
        if (!(await walk(r))) return false
      } else if (st.isFile()) {
        bytes += st.size
        if (bytes > MAX_SKILL_BYTES) return false
        const data = await fsp.readFile(full).catch(() => null)
        if (data) files.push({ path: r, data: data.toString('base64'), ...(st.mode & 0o111 && process.platform !== 'win32' ? { exec: true } : {}) })
      }
    }
    return true
  }
  if (!(await walk(''))) return null
  return { name, mtime: Math.round(mtime), files }
}

const LOCAL_PATH_RE = /^(?:\/(?:home|Users|mnt|opt|usr|var|tmp|root|srv)\/|[A-Za-z]:[\\/]|~[\\/]|\\\\)/
const hasLocalPath = (args: string[]): boolean => args.some((a) => LOCAL_PATH_RE.test(a))
const cmdName = (c: string): string =>
  path
    .basename(c.replace(/\\/g, '/'))
    .replace(/\.(exe|cmd|bat|ps1)$/i, '')
    .toLowerCase()

/**
 * One MCP server as the other machine should get it, or why it can't go.
 * `cmd /c npx …` and `npx …` are the same server; the receiving side adds `cmd /c` on Windows.
 */
export function portableMcp(name: string, raw: unknown, agent: 'claude' | 'codex', keys: boolean): { mcp?: PortableMcp; why?: string } | null {
  if (!MCP_NAME_RE.test(name) || name === 'switchboard') return null
  const r = (raw ?? {}) as Record<string, unknown>
  const strMap = (v: unknown): Record<string, string> | undefined => {
    if (!v || typeof v !== 'object') return undefined
    const o: Record<string, string> = {}
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string' || typeof x === 'number') o[k] = String(x)
    return Object.keys(o).length ? o : undefined
  }
  const out: PortableMcp = { name, agent }
  const timeouts: PortableMcp['timeouts'] = {}
  for (const k of ['startup_timeout_sec', 'tool_timeout_sec'] as const) if (typeof r[k] === 'number') timeouts[k] = r[k] as number
  if (Object.keys(timeouts).length) out.timeouts = timeouts
  const secret = (m: Record<string, string> | undefined): Record<string, string> | undefined => {
    if (!m) return undefined
    if (keys) return m
    out.keyLeftOut = true
    return undefined
  }
  if (typeof r.url === 'string' && /^https?:\/\//i.test(r.url)) {
    const headers = secret(strMap(r.headers) ?? strMap(r.http_headers))
    out.http = { url: r.url, transport: r.type === 'sse' ? 'sse' : 'http', ...(headers ? { headers } : {}) }
    return { mcp: out }
  }
  let command = typeof r.command === 'string' ? r.command.trim() : ''
  let args = Array.isArray(r.args) ? r.args.filter((a): a is string => typeof a === 'string') : []
  if (!command) return { why: 'has no command' }
  if (cmdName(command) === 'cmd' && /^\/c$/i.test(args[0] ?? '') && args[1]) {
    command = args[1]
    args = args.slice(2)
  }
  const env = secret(strMap(r.env))
  if (env) out.env = env
  const base = cmdName(command)
  if (RUNNERS.has(base)) {
    if (hasLocalPath(args)) return { why: 'points at files on this computer' }
    out.stdio = { command: base, args }
    return { mcp: out }
  }
  if (base === 'node') {
    const m = /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/](.+)$/.exec(args[0] ?? '')
    if (m && !hasLocalPath(args.slice(1))) {
      out.stdio = { command: 'node', args: args.slice(1), npmGlobal: { pkg: m[1]!.replace(/\\/g, '/'), script: m[2]!.replace(/\\/g, '/') } }
      return { mcp: out }
    }
    return { why: `runs ${args[0] ?? 'a script'} from this computer; copy it over first` }
  }
  if (!/[\\/]/.test(command) && !hasLocalPath(args)) {
    out.stdio = { command, args }
    return { mcp: out }
  }
  return { why: `runs ${command} from this computer` }
}

/** The `[mcp_servers.*]` tables of a Codex config.toml (the parts this needs; not a full TOML parser). */
export function codexServers(text: string): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  let cur: Record<string, unknown> | null = null
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (!line || line.startsWith('#')) continue
    const head = /^\[\s*mcp_servers\.(?:"([^"]+)"|([\w-]+))(?:\.([\w]+))?\s*\]$/.exec(line)
    if (head) {
      const name = head[1] ?? head[2]!
      const s = (out[name] ??= {})
      cur = head[3] ? ((s[head[3]] ??= {}) as Record<string, unknown>) : s
      continue
    }
    if (line.startsWith('[')) {
      cur = null
      continue
    }
    if (!cur) continue
    const kv = /^("?)([\w.-]+)\1\s*=\s*(.*)$/.exec(line)
    if (!kv) continue
    let value = kv[3]!
    // Arrays may span lines.
    if (value.startsWith('[')) while (!/\]\s*(#.*)?$/.test(value) && i + 1 < lines.length) value += ' ' + lines[++i]!.trim()
    const v = tomlValue(value)
    if (v !== undefined) cur[kv[2]!] = v
  }
  return out
}

function tomlValue(s: string): unknown {
  s = s.trim()
  if (s.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(s)
    return m ? parseJson<string>(`"${m[1]}"`) ?? undefined : undefined
  }
  if (s.startsWith("'")) return /^'([^']*)'/.exec(s)?.[1]
  if (s.startsWith('[')) {
    const items: string[] = []
    const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g
    let m: RegExpExecArray | null
    while ((m = re.exec(s))) items.push(m[1] !== undefined ? (parseJson<string>(`"${m[1]}"`) ?? '') : m[2]!)
    return items
  }
  if (/^(true|false)\b/.test(s)) return s.startsWith('true')
  const n = Number(s.replace(/#.*$/, '').trim())
  return Number.isFinite(n) ? n : undefined
}

/**
 * Gather this machine's setup. `homes` are home folders to read, the native one first (on Windows
 * the second is WSL's, seen through `\\wsl.localhost`). Without `files`, skills are only counted.
 */
export async function collectSetup(homes: string[], o: { keys: boolean; files: boolean; from?: string }): Promise<SetupBundle> {
  const dirs = await skillDirs(homes)
  const skills: BundleSkill[] = []
  const skipped: SetupBundle['skipped'] = []
  for (const [name, { dir, mtime }] of [...dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!o.files) {
      skills.push({ name, mtime, files: [] })
      continue
    }
    const s = await readSkill(name, dir, mtime)
    if (s) skills.push(s)
    else skipped.push({ name: `skill ${name}`, why: 'is over 25 MB' })
  }

  const plugins = new Set<string>()
  const marketplaces = new Map<string, string>()
  const mcp = new Map<string, PortableMcp>()
  const why = new Map<string, string>()
  const consider = (name: string, raw: unknown, agent: 'claude' | 'codex'): void => {
    const key = `${agent}:${name}`
    if (mcp.has(key)) return
    const r = portableMcp(name, raw, agent, o.keys)
    if (!r) return
    if (r.mcp) {
      mcp.set(key, r.mcp)
      why.delete(key)
    } else if (r.why && !why.has(key)) why.set(key, r.why)
  }
  for (const home of homes) {
    const settings = parseJson<{ enabledPlugins?: Record<string, unknown> }>(await readText(path.join(home, '.claude', 'settings.json')))
    for (const [id, on] of Object.entries(settings?.enabledPlugins ?? {})) if (on === true && PLUGIN_RE.test(id)) plugins.add(id)
    const known = parseJson<Record<string, { source?: { source?: string; repo?: string; url?: string } }>>(await readText(path.join(home, '.claude', 'plugins', 'known_marketplaces.json')))
    for (const [name, m] of Object.entries(known ?? {})) {
      const src = m.source?.repo ?? m.source?.url
      if (src && !marketplaces.has(name) && (REPO_RE.test(src) || /^https:\/\//.test(src))) marketplaces.set(name, src)
    }
    const cj = parseJson<{ mcpServers?: Record<string, unknown> }>(await readText(path.join(home, '.claude.json')))
    for (const [name, raw] of Object.entries(cj?.mcpServers ?? {})) consider(name, raw, 'claude')
    for (const [name, raw] of Object.entries(codexServers(await readText(path.join(home, '.codex', 'config.toml'))))) consider(name, raw, 'codex')
  }
  for (const [key, w] of why) skipped.push({ name: `${key.split(':')[0] === 'codex' ? 'Codex' : 'Claude'} MCP ${key.split(':')[1]}`, why: w })
  const usedMarkets = new Set([...plugins].map((p) => p.split('@')[1]!))
  return {
    v: BUNDLE_VERSION,
    from: o.from ?? os.hostname(),
    skills,
    plugins: [...plugins].sort(),
    marketplaces: [...marketplaces].filter(([n]) => usedMarkets.has(n) && n !== 'claude-plugins-official').map(([name, source]) => ({ name, source })),
    mcp: [...mcp.values()],
    skipped
  }
}

export function summarize(b: SetupBundle): SetupSummary {
  return {
    skills: b.skills.length,
    plugins: b.plugins,
    mcp: b.mcp.map((m) => ({ name: m.name, agent: m.agent, keyLeftOut: m.keyLeftOut || undefined })),
    skipped: b.skipped
  }
}

// ── Installing on the receiving machine ─────────────────────────────────────

/** A safe relative path inside a skill folder, or null. */
export function safeRel(p: string): string | null {
  if (typeof p !== 'string' || !p || p.length > 300) return null
  const parts = p.replace(/\\/g, '/').split('/')
  if (parts.some((x) => !x || x === '.' || x === '..' || /[<>:"|?*\0]/.test(x))) return null
  return parts.join('/')
}

export interface ApplyEnv {
  home: string
  isWin: boolean
  /** Run a command (claude, npm); resolves with its output, or rejects. */
  run: (cmd: string, args: string[]) => Promise<string>
  /** Where `node` and global npm packages are, when known. */
  node?: string | null
  npmRoot?: () => Promise<string | null>
  progress?: (text: string) => void
  now?: Date
}

/** Check a received bundle's shape before touching anything. */
export function validBundle(x: unknown): x is SetupBundle {
  const b = x as SetupBundle
  return (
    !!b &&
    b.v === BUNDLE_VERSION &&
    Array.isArray(b.skills) &&
    Array.isArray(b.plugins) &&
    Array.isArray(b.marketplaces) &&
    Array.isArray(b.mcp) &&
    b.skills.every((s) => s && typeof s.name === 'string' && Array.isArray(s.files))
  )
}

export async function applySetup(b: SetupBundle, e: ApplyEnv): Promise<SetupReport> {
  const say = e.progress ?? (() => {})
  const stamp = (e.now ?? new Date()).toISOString().replace(/[:T]/g, '-').slice(0, 19)
  const backupRoot = path.join(e.home, '.agents', `skills-backup-${stamp}`)
  const report: SetupReport = {
    skills: { added: 0, updated: 0, kept: 0 },
    plugins: { installed: [], had: [], failed: [] },
    mcp: { added: [], had: [], skipped: [] },
    signIn: []
  }

  // Skills, into both folders agents read.
  say(`Installing ${b.skills.length} skills…`)
  for (const s of b.skills) {
    if (!SKILL_NAME_RE.test(s.name) || OWN_SKILLS.has(s.name)) continue
    const files = s.files.map((f) => ({ ...f, rel: safeRel(f.path) })).filter((f) => f.rel && typeof f.data === 'string')
    if (!files.some((f) => f.rel === 'SKILL.md')) continue
    for (const [label, root] of [
      ['agents', path.join(e.home, '.agents', 'skills')],
      ['claude', path.join(e.home, '.claude', 'skills')]
    ] as const) {
      const dest = path.join(root, s.name)
      const have = await fsp.stat(path.join(dest, 'SKILL.md')).catch(() => null)
      const exists = have || (await fsp.lstat(dest).catch(() => null))
      if (exists) {
        if (have && s.mtime <= have.mtimeMs + 2000) {
          report.skills.kept++
          continue
        }
        const bk = path.join(backupRoot, label)
        await fsp.mkdir(bk, { recursive: true })
        await fsp.rename(dest, path.join(bk, s.name))
        report.backup = backupRoot
      }
      for (const f of files) {
        const out = path.join(dest, ...f.rel!.split('/'))
        await fsp.mkdir(path.dirname(out), { recursive: true })
        await fsp.writeFile(out, Buffer.from(f.data, 'base64'), f.exec && !e.isWin ? { mode: 0o755 } : undefined)
      }
      const t = new Date(s.mtime)
      await fsp.utimes(path.join(dest, 'SKILL.md'), t, t).catch(() => {})
      if (exists) report.skills.updated++
      else report.skills.added++
    }
  }

  // Plugins, through Claude Code's own command.
  const settings = parseJson<{ enabledPlugins?: Record<string, unknown> }>(await readText(path.join(e.home, '.claude', 'settings.json')))
  const known = parseJson<Record<string, unknown>>(await readText(path.join(e.home, '.claude', 'plugins', 'known_marketplaces.json'))) ?? {}
  const want = b.plugins.filter((p) => PLUGIN_RE.test(p))
  const missing = want.filter((p) => settings?.enabledPlugins?.[p] !== true)
  report.plugins.had = want.filter((p) => !missing.includes(p))
  const failedMarkets = new Set<string>()
  for (const m of b.marketplaces) {
    if (known[m.name] || !missing.some((p) => p.endsWith(`@${m.name}`))) continue
    if (!(REPO_RE.test(m.source) || /^https:\/\/[^\s"]+$/.test(m.source))) continue
    say(`Adding the ${m.name} plugin marketplace…`)
    await e.run('claude', ['plugin', 'marketplace', 'add', m.source]).catch(() => failedMarkets.add(m.name))
  }
  for (const p of missing) {
    if (failedMarkets.has(p.split('@')[1]!)) {
      report.plugins.failed.push({ id: p, error: 'Couldn’t add its marketplace.' })
      continue
    }
    say(`Installing the ${p.split('@')[0]} plugin…`)
    try {
      await e.run('claude', ['plugin', 'install', p])
      report.plugins.installed.push(p)
    } catch (err) {
      report.plugins.failed.push({ id: p, error: String((err as Error).message ?? err).trim().split('\n').pop()!.slice(0, 200) })
    }
  }

  // MCP servers.
  say('Adding MCP servers…')
  let npmRoot: string | null | undefined
  const resolveStdio = async (m: PortableMcp): Promise<{ command: string; args: string[] } | string> => {
    const s = m.stdio!
    if (s.npmGlobal) {
      if (npmRoot === undefined) npmRoot = (await e.npmRoot?.()) ?? null
      const script = npmRoot && path.join(npmRoot, ...s.npmGlobal.pkg.split('/'), ...s.npmGlobal.script.split('/'))
      if (!script || !fs.existsSync(script)) return `needs the npm package ${s.npmGlobal.pkg} (npm i -g ${s.npmGlobal.pkg})`
      return { command: e.node || 'node', args: [script, ...s.args] }
    }
    if (e.isWin && RUNNERS.has(s.command)) return { command: 'cmd', args: ['/c', s.command, ...s.args] }
    return { command: s.command, args: s.args }
  }

  const claudeFile = path.join(e.home, '.claude.json')
  const claudeAdd: Record<string, unknown> = {}
  const claudeHave = new Set(Object.keys(parseJson<{ mcpServers?: object }>(await readText(claudeFile))?.mcpServers ?? {}))
  const codexFile = path.join(e.home, '.codex', 'config.toml')
  const codexText = await readText(codexFile)
  const codexHave = new Set(Object.keys(codexServers(codexText)))
  let codexAdd = ''
  for (const m of b.mcp) {
    if (!MCP_NAME_RE.test(m.name) || m.name === 'switchboard') continue
    const label = `${m.agent === 'codex' ? 'Codex' : 'Claude'} ${m.name}`
    if ((m.agent === 'claude' ? claudeHave : codexHave).has(m.name)) {
      report.mcp.had.push(label)
      continue
    }
    let entry: { command: string; args: string[] } | undefined
    if (m.stdio) {
      const r = await resolveStdio(m)
      if (typeof r === 'string') {
        report.mcp.skipped.push({ name: label, why: r })
        continue
      }
      entry = r
    } else if (!m.http || !/^https?:\/\//i.test(m.http.url)) continue
    if (m.agent === 'claude') {
      claudeAdd[m.name] = m.http
        ? { type: m.http.transport, url: m.http.url, ...(m.http.headers ? { headers: m.http.headers } : {}) }
        : { type: 'stdio', command: entry!.command, args: entry!.args, env: m.env ?? {} }
    } else {
      if (!/^[\w-]+$/.test(m.name)) continue
      const lines = [`[mcp_servers.${m.name}]`]
      if (m.http) lines.push(`url = ${tomlStr(m.http.url)}`)
      else lines.push(`command = ${tomlStr(entry!.command)}`, `args = [${entry!.args.map(tomlStr).join(', ')}]`)
      for (const [k, v] of Object.entries(m.timeouts ?? {})) if (typeof v === 'number') lines.push(`${k} = ${v}`)
      const table = (name: string, o?: Record<string, string>): void => {
        if (!o) return
        lines.push('', `[mcp_servers.${m.name}.${name}]`, ...Object.entries(o).map(([k, v]) => `${/^[\w-]+$/.test(k) ? k : tomlStr(k)} = ${tomlStr(v)}`))
      }
      table('env', m.env)
      table('http_headers', m.http?.headers)
      codexAdd += `\n${lines.join('\n')}\n`
    }
    report.mcp.added.push(label)
    if (m.http && !m.http.headers) report.signIn.push(label)
  }
  if (Object.keys(claudeAdd).length) {
    // Read again just before writing: Claude Code rewrites this file often.
    const text = await readText(claudeFile)
    const j = parseJson<Record<string, unknown>>(text) ?? {}
    if (text) await fsp.writeFile(`${claudeFile}.bak-switchboard`, text)
    j.mcpServers = { ...((j.mcpServers as object) ?? {}), ...claudeAdd }
    await fsp.writeFile(claudeFile, JSON.stringify(j, null, 2))
  }
  if (codexAdd) {
    await fsp.mkdir(path.dirname(codexFile), { recursive: true })
    if (codexText) await fsp.writeFile(`${codexFile}.bak-switchboard`, codexText)
    await fsp.appendFile(codexFile, (codexText && !codexText.endsWith('\n') ? '\n' : '') + codexAdd)
  }
  return report
}
