import fs from 'node:fs'
import path from 'node:path'
import { toWslPath } from './handoff'
import { titleFile, writeTitle, type LineTitle } from './linetitle'

/**
 * How an agent CLI is told about Switchboard's MCP server for one launch, without editing
 * the user's own config: a flag (Claude, Codex) or an environment variable (OpenCode, Gemini).
 */
export type McpStyle = 'claude' | 'codex' | 'opencode' | 'gemini'
export const MCP_STYLES: McpStyle[] = ['claude', 'codex', 'opencode', 'gemini']

export interface McpTarget {
  /** OpenCode: config this line already carries (a remote model's provider), kept alongside MCP. */
  opencodeBase?: string
  style: McpStyle
  /** The line runs inside WSL: paths must be Linux paths and `node` is the distro's. */
  wsl: boolean
  sessionId: string
  /** Absolute path of sb.mjs on this machine. */
  cli: string
  /** SWITCHBOARD_* variables the server needs (already WSL-translated by the caller if needed). */
  env: Record<string, string>
  /** Folder for per-line config files. */
  dir: string
  /** Shared MCP servers (image/video generation…) this line gets too. */
  tools?: McpServer[]
  /** Runtime for `sb mcp`; defaults to this app's own. */
  node?: string
  /** Major version of the CLI, when known (OpenCode 2 changed its config). */
  major?: number
  /**
   * Claude Code only: a per-launch settings file (`--settings`, added to the user's own) with a
   * status line that reports usage to the hub and a PreToolUse hook for risky Bash commands.
   */
  claude?: { hookSeconds: number; title?: LineTitle }
  /** Turn telemetry off where it lives in the per-line settings. */
  quiet?: boolean
  /**
   * Gemini only: the folder holding the line's `.gemini` (its GEMINI_CLI_HOME, else the user's
   * home), as this process reaches it, and the line's folder as Gemini sees it.
   */
  gemini?: { home: string; cwd: string }
}

/** A server Switchboard starts (`command`), or a remote one it points the agent at (`url`). */
export interface McpServer {
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  /** Streamable HTTP endpoint; when set, `command` and `args` are ignored. */
  url?: string
  /** Request headers for `url` (API keys). Written only to this line's private config, or passed through the environment. */
  headers?: Record<string, string>
}

/** Environment variable that carries header `i` of server `name` to Codex (so keys stay off the command line). */
const headerVar = (name: string, i: number): string => `SB_MCP_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_H${i}`

export interface McpLaunch {
  args: string[]
  env: Record<string, string>
}

/** The command that runs `sb mcp`: this app's own runtime on the host, `node` inside WSL. */
function server(t: McpTarget): McpServer & { env: Record<string, string> } {
  if (t.wsl) return { name: 'switchboard', command: t.node ?? 'node', args: [toWslPath(t.cli), 'mcp'], env: t.env }
  if (t.node) return { name: 'switchboard', command: t.node, args: [t.cli, 'mcp'], env: t.env }
  const electron = !!process.versions.electron
  return { name: 'switchboard', command: process.execPath, args: [t.cli, 'mcp'], env: electron ? { ...t.env, ELECTRON_RUN_AS_NODE: '1' } : t.env }
}

/**
 * `sb` as a shell command for Claude Code's hooks and status line: plain `node` (this app's own
 * runtime needs ELECTRON_RUN_AS_NODE, which a hook command can't set portably, so without Node
 * there's none). Forward slashes work in Git Bash and cmd alike.
 */
function sbCommand(t: McpTarget): string | null {
  const q = (x: string): string => `"${x.replace(/\\/g, '/')}"`
  if (t.wsl) return `${t.node ?? 'node'} ${q(toWslPath(t.cli))}`
  return t.node ? `${q(t.node)} ${q(t.cli)}` : null
}

/** Quote one word for sh. */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

const plain = ({ command, args, env }: McpServer): { command: string; args: string[]; env?: Record<string, string> } => ({ command, args, ...(env && Object.keys(env).length ? { env } : {}) })

/** TOML key: bare when it can be (header names like `x-api-key`), else quoted. */
const tomlKey = (k: string): string => (/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlStr(k))

/** TOML string: a literal string when it can be, else an escaped basic string. */
export function tomlStr(s: string): string {
  if (!/['\n\r]/.test(s)) return `'${s}'`
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`
}

function writeFile(t: McpTarget, name: string, body: string): string {
  fs.mkdirSync(t.dir, { recursive: true, mode: 0o700 })
  const file = path.join(t.dir, name)
  fs.writeFileSync(file, body, { mode: 0o600 })
  return t.wsl ? toWslPath(file) : file
}

/** Names the session for Remote Control: when it starts, and with your first message. */
function titleHooks(t: McpTarget, sb: string, title: LineTitle): Record<string, unknown> {
  const file = titleFile(t.dir, t.sessionId)
  writeTitle(file, title)
  const hook = [{ hooks: [{ type: 'command', command: `${sb} title-hook "${(t.wsl ? toWslPath(file) : file).replace(/\\/g, '/')}"`, timeout: 5 }] }]
  return { SessionStart: hook, UserPromptSubmit: hook }
}

export function mcpLaunch(t: McpTarget): McpLaunch {
  const all = [server(t), ...(t.tools ?? [])]
  switch (t.style) {
    case 'claude': {
      // --mcp-config adds to the user's own servers; it doesn't replace them.
      const mcpServers = Object.fromEntries(
        all.map((x) => [x.name, x.url ? { type: 'http', url: x.url, ...(x.headers ? { headers: x.headers } : {}) } : { type: 'stdio', ...plain(x) }])
      )
      const args = ['--mcp-config', writeFile(t, `${t.sessionId}.claude.json`, JSON.stringify({ mcpServers }, null, 2))]
      const sb = t.claude ? sbCommand(t) : null
      if (sb) {
        const settings = {
          statusLine: { type: 'command', command: `${sb} statusline`, padding: 0 },
          hooks: {
            PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `${sb} approve-hook ${t.claude!.hookSeconds}`, timeout: t.claude!.hookSeconds }] }],
            ...(t.claude!.title && titleHooks(t, sb, t.claude!.title))
          }
        }
        args.push('--settings', writeFile(t, `${t.sessionId}.claude-settings.json`, JSON.stringify(settings, null, 2)))
      }
      return { args, env: {} }
    }
    case 'codex': {
      const args: string[] = []
      const env: Record<string, string> = {}
      for (const x of all) {
        const key = `mcp_servers.${x.name}`
        if (x.url) {
          // Streamable HTTP: header values come from the environment (env_http_headers).
          args.push('-c', `${key}.url=${tomlStr(x.url)}`)
          const hs = Object.entries(x.headers ?? {})
          if (hs.length) {
            hs.forEach(([, v], i) => (env[headerVar(x.name, i)] = v))
            args.push('-c', `${key}.env_http_headers={${hs.map(([k], i) => `${tomlKey(k)}=${tomlStr(headerVar(x.name, i))}`).join(',')}}`)
          }
          continue
        }
        args.push('-c', `${key}.command=${tomlStr(x.command)}`, '-c', `${key}.args=[${x.args.map(tomlStr).join(',')}]`)
        if (x.env && Object.keys(x.env).length) args.push('-c', `${key}.env={${Object.entries(x.env).map(([k, v]) => `${k}=${tomlStr(v)}`).join(',')}}`)
      }
      return { args, env }
    }
    case 'opencode': {
      // OPENCODE_CONFIG_CONTENT is merged over the user's own config files. OpenCode 2 reads it
      // in its server, which is shared between terminals unless the line runs --standalone.
      const v2 = (t.major ?? 1) >= 2
      let base: Record<string, unknown> = {}
      try {
        base = t.opencodeBase ? (JSON.parse(t.opencodeBase) as Record<string, unknown>) : {}
      } catch {
        /* not ours to fix */
      }
      const on = v2 ? { disabled: false } : { enabled: true }
      const servers = Object.fromEntries(
        all.map((x) => [
          x.name,
          x.url
            ? { type: 'remote', url: x.url, ...(x.headers ? { headers: x.headers } : {}), ...(v2 ? { oauth: false } : {}), ...on }
            : { type: 'local', command: [x.command, ...x.args], ...(x.env ? { environment: x.env } : {}), ...on }
        ])
      )
      const mcp = v2 ? { servers: { ...((base.mcp as { servers?: object })?.servers ?? {}), ...servers } } : { ...((base.mcp as object) ?? {}), ...servers }
      return { args: v2 ? ['--standalone'] : [], env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...(v2 ? {} : { $schema: 'https://opencode.ai/config.json' }), ...base, mcp }) } }
    }
    case 'gemini':
      return geminiLaunch(t, all)
  }
}

/**
 * Gemini: an extension of this line's own, `switchboard-<line id>`, in the Gemini home the line
 * uses. Gemini 0.72+ ignores system settings files that root doesn't own, and extensions are the
 * only other way to add MCP servers at launch. The extension is disabled everywhere, so a plain
 * `gemini` never loads it; this line turns it on with `--extensions`, together with the user's
 * own extensions that are on in its folder (naming any extension turns the others off).
 * Secrets stay out of the file: env values and headers are `${VAR}` references, filled from
 * the line's environment.
 */
function geminiLaunch(t: McpTarget, all: McpServer[]): McpLaunch {
  if (!t.gemini) return { args: [], env: {} }
  const name = `switchboard-${t.sessionId.toLowerCase()}`
  const env: Record<string, string> = {}
  const ref = (v: string, value: string): string => ((env[v] = value), `\${${v}}`)
  const mcpServers = Object.fromEntries(
    all.map((x) => {
      if (x.url) return [x.name, { httpUrl: x.url, ...(x.headers ? { headers: Object.fromEntries(Object.entries(x.headers).map(([k, v], i) => [k, ref(headerVar(x.name, i), v)])) } : {}) }]
      // Switchboard's own server: its SWITCHBOARD_* values come from the line (they're already
      // in its environment); anything else, like ELECTRON_RUN_AS_NODE, stays in the file so it
      // never reaches Gemini's own environment.
      const own = x.name === 'switchboard'
      const vars = Object.entries(x.env ?? {}).map(([k, v]) => [k, own ? (k.startsWith('SWITCHBOARD_') ? ref(k, v) : v) : ref(envVar(x.name, k), v)])
      return [x.name, { command: x.command, args: x.args, ...(vars.length ? { env: Object.fromEntries(vars) } : {}) }]
    })
  )
  const extensions = path.join(t.gemini.home, '.gemini', 'extensions')
  const dir = path.join(extensions, name)
  fs.mkdirSync(dir, { recursive: true })
  const manifest = { name, version: '1.0.0', description: 'Switchboard tools for one line. Switchboard adds and removes it.', mcpServers }
  fs.writeFileSync(path.join(dir, 'gemini-extension.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })
  const rules = readEnablement(extensions)
  rules[name] = { overrides: ['!/*'] }
  writeEnablement(extensions, rules)
  // Remember where it went, so removing the line removes it too.
  writeFile(t, `${t.sessionId}.gemini-ext.json`, JSON.stringify({ extensions, name }))
  const others = installedExtensions(extensions).filter((n) => n !== name && !n.startsWith('switchboard-') && enabledIn(rules[n]?.overrides ?? [], t.gemini!.cwd))
  return { args: [name, ...others].map((n) => `--extensions=${n}`), env }
}

/** Environment variable that carries env `key` of server `name` to Gemini. */
const envVar = (name: string, key: string): string => `SB_MCP_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${key.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`

type Enablement = Record<string, { overrides: string[] }>

function readEnablement(extensions: string): Enablement {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(extensions, 'extension-enablement.json'), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Enablement) : {}
  } catch {
    return {}
  }
}

/** Save the rules; with none left, remove the file (Gemini treats a missing file as no rules). */
function writeEnablement(extensions: string, rules: Enablement): void {
  const file = path.join(extensions, 'extension-enablement.json')
  if (!Object.keys(rules).length) return fs.rmSync(file, { force: true })
  fs.mkdirSync(extensions, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(rules, null, 2))
}

/** Names of the extensions installed in a Gemini extensions folder (from each manifest). */
function installedExtensions(extensions: string): string[] {
  let dirs: string[] = []
  try {
    dirs = fs.readdirSync(extensions)
  } catch {
    return []
  }
  const out: string[] = []
  for (const d of dirs) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(extensions, d, 'gemini-extension.json'), 'utf8')) as { name?: unknown }
      if (typeof m.name === 'string' && m.name) out.push(m.name.toLowerCase())
    } catch {
      /* not an extension */
    }
  }
  return out
}

/**
 * Whether Gemini would load an extension in `cwd`, by its enablement rules: on unless a rule
 * says otherwise, and the last rule that matches the folder wins (Gemini's own logic).
 */
export function enabledIn(overrides: string[], cwd: string): boolean {
  const slashed = (p: string): string => {
    let r = p.replace(/\\/g, '/')
    if (!r.startsWith('/')) r = `/${r}`
    return r.endsWith('/') ? r : `${r}/`
  }
  const here = slashed(cwd)
  let on = true
  for (const rule of overrides) {
    const off = rule.startsWith('!')
    const base = off ? rule.slice(1) : rule
    const re = new RegExp(`^${base.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
    if (re.test(here)) on = !off
  }
  return on
}

export function dropMcpFiles(dir: string, sessionId: string): void {
  try {
    const { extensions, name } = JSON.parse(fs.readFileSync(path.join(dir, `${sessionId}.gemini-ext.json`), 'utf8')) as { extensions: string; name: string }
    if (name.startsWith('switchboard-')) {
      fs.rmSync(path.join(extensions, name), { recursive: true, force: true })
      const rules = readEnablement(extensions)
      if (rules[name]) {
        delete rules[name]
        writeEnablement(extensions, rules)
      }
    }
  } catch {
    /* no Gemini extension for this line */
  }
  for (const n of [`${sessionId}.claude.json`, `${sessionId}.claude-settings.json`, `${sessionId}.title.json`, `${sessionId}.gemini.json`, `${sessionId}.gemini-ext.json`]) fs.rmSync(path.join(dir, n), { force: true })
}
