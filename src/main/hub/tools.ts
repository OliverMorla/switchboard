import fs from 'node:fs'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import type { SharedTool } from '../../shared/protocol'
import { which } from './env'
import type { McpServer } from './mcp'

const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/
const isWin = process.platform === 'win32'

/** Validate one tools.yaml entry. */
export function parseTool(raw: unknown): SharedTool | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim().toLowerCase() : ''
  if (!NAME_RE.test(id) || id === 'switchboard') return null
  const command = typeof r.command === 'string' ? r.command.trim() : ''
  if (!command) return null
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String).slice(0, 40) : [])
  const env: Record<string, string> = {}
  if (r.env && typeof r.env === 'object') for (const [k, v] of Object.entries(r.env)) if (/^[A-Za-z_]\w*$/.test(k) && typeof v === 'string') env[k] = v
  return {
    id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 60) : id,
    command,
    args: strs(r.args),
    env: Object.keys(env).length ? env : undefined,
    where: r.where === 'wsl' ? 'wsl' : 'local',
    agents: strs(r.agents).map((x) => x.toLowerCase()),
    enabled: r.enabled !== false
  }
}

export function parseTools(text: string): SharedTool[] {
  let doc: unknown
  try {
    doc = parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(doc)) return []
  const out: SharedTool[] = []
  for (const raw of doc.slice(0, 30)) {
    const t = parseTool(raw)
    if (t && !out.some((x) => x.id === t.id)) out.push(t)
  }
  return out
}

/**
 * MCP servers every agent line can share: image and video generation, browser control…
 * Kept in `tools.yaml` in Switchboard's data folder; each one names the agents that get it,
 * so an agent that already has it in its own config doesn't run a second copy.
 */
export class Tools {
  list: SharedTool[] = []

  constructor(private file: string) {
    this.load()
  }

  load(): void {
    try {
      this.list = parseTools(fs.readFileSync(this.file, 'utf8'))
    } catch {
      this.list = []
    }
  }

  save(list: SharedTool[]): void {
    this.list = list.map((t) => parseTool(t)).filter((t): t is SharedTool => !!t)
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const header = '# MCP servers Switchboard gives to agent lines (Settings → Setup → Shared tools).\n'
    fs.writeFileSync(this.file, header + stringify(this.list.map(({ enabled, env, ...t }) => ({ ...t, ...(env ? { env } : {}), ...(enabled ? {} : { enabled }) }))), { mode: 0o600 })
  }

  /** The servers a line of `agent` gets. Tools that live in WSL reach Windows lines through wsl.exe. */
  forLine(agent: string, wsl: boolean): McpServer[] {
    const out: McpServer[] = []
    // npx, npm and other batch-file shims only start through cmd.exe on Windows.
    const viaCmd = (c: string): boolean => isWin && /\.(cmd|bat)$/i.test(which(c) ?? '')
    for (const t of this.list) {
      if (!t.enabled || !t.agents.includes(agent)) continue
      if (t.where === 'wsl' && !wsl) {
        if (!isWin) continue
        out.push({ name: t.id, command: 'wsl.exe', args: ['-e', t.command, ...t.args], env: t.env })
      } else if (t.where === 'local' && wsl) {
        // A Windows tool (your Chrome, say) used from a WSL line: through WSL's Windows interop.
        if (!isWin) continue
        out.push({ name: t.id, command: 'cmd.exe', args: ['/c', t.command, ...t.args], env: t.env })
      } else if (viaCmd(t.command)) {
        out.push({ name: t.id, command: 'cmd.exe', args: ['/c', t.command, ...t.args], env: t.env })
      } else out.push({ name: t.id, command: t.command, args: t.args, env: t.env })
    }
    return out
  }
}

/** MCP servers already set up for Claude Code (the text of ~/.claude.json), offered as shared tools. */
export function claudeServersFrom(text: string, where: 'local' | 'wsl' = 'local'): SharedTool[] {
  if (!text.trim()) return []
  try {
    const j = JSON.parse(text) as { mcpServers?: Record<string, { type?: string; command?: string; args?: string[]; env?: Record<string, string> }> }
    return Object.entries(j.mcpServers ?? {})
      .filter(([, v]) => (v.type ?? 'stdio') === 'stdio' && v.command)
      .map(([k, v]) => parseTool({ id: k.toLowerCase().replace(/[^a-z0-9_-]/g, '-'), name: k, command: v.command, args: v.args, env: v.env, where, agents: [] }))
      .filter((t): t is SharedTool => !!t)
  } catch {
    return []
  }
}
