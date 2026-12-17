import fs from 'node:fs/promises'
import path from 'node:path'
import type { KitItem, KitSide } from '../../shared/protocol'

/**
 * The MCP servers and skills the agents have on one side of this computer (Windows itself, or WSL):
 * Claude Code's (user scope, plugins, and the project's own), Codex's, and the shared ~/.agents
 * skills. Only names, the program a server runs and a skill's own description are read: never a
 * server's arguments or environment, where keys live.
 */

const pathFor = (root: string): typeof path => (root.startsWith('/') ? path.posix : path.win32)

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  const t = await readText(file)
  if (!t) return null
  try {
    const v = JSON.parse(t) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function dirs(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith('.')).map((d) => d.name)
  } catch {
    return []
  }
}

/** A skill's `description:` from its front matter: one line, a quoted string, or a folded block. */
export function skillAbout(md: string): string | undefined {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1]
  if (!fm) return undefined
  const lines = fm.split(/\r?\n/)
  const i = lines.findIndex((l) => /^description:/.test(l))
  if (i < 0) return undefined
  let v = lines[i]!.replace(/^description:\s*/, '')
  if (/^[>|][+-]?\s*$/.test(v)) {
    const more: string[] = []
    for (const l of lines.slice(i + 1)) {
      if (!/^\s+\S/.test(l)) break
      more.push(l.trim())
    }
    v = more.join(' ')
  }
  v = v.trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
  return v ? oneLine(v) : undefined
}

/** At most 240 characters, on one line. */
const oneLine = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 240 ? `${t.slice(0, 239)}…` : t
}

/** Just the program a server runs (`npx`, `node`, `rea`), or `http` for a remote one: never its arguments. */
function serverKind(v: unknown): string {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  if (typeof o.url === 'string' || o.type === 'http' || o.type === 'sse') return 'http'
  if (typeof o.command === 'string') return o.command.split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat)$/i, '')
  return 'mcp'
}

/** `[mcp_servers.name]` tables in a Codex config.toml (not their sub-tables such as `.env`). */
export function codexServers(toml: string): { name: string; kind: string }[] {
  const out: { name: string; kind: string }[] = []
  const re = /^\[mcp_servers\.("[^"]+"|[A-Za-z0-9_-]+)\]\s*$/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(toml))) {
    const name = m[1]!.replace(/^"|"$/g, '')
    const body = toml.slice(re.lastIndex).split(/^\[/m)[0] ?? ''
    if (/^\s*enabled\s*=\s*false/m.test(body)) continue
    const cmd = /^\s*command\s*=\s*"([^"]+)"/m.exec(body)?.[1]
    out.push({ name, kind: /^\s*url\s*=/m.test(body) ? 'http' : cmd ? cmd.split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat)$/i, '') : 'mcp' })
  }
  return out
}

/** A path a config file wrote on its own side (`/home/me/.claude/…`, `C:\Users\me\.claude\…`), under `root` instead. */
function underRoot(root: string, p: string): string | undefined {
  const m = /[\\/](\.claude[\\/].*)$/.exec(p)
  return m ? pathFor(root).join(root, ...m[1]!.split(/[\\/]/)) : undefined
}

async function skillsIn(dir: string, agent: KitItem['agent'], side: KitSide, from: string): Promise<KitItem[]> {
  const p = pathFor(dir)
  const names = await dirs(dir)
  const out = await Promise.all(
    names.map(async (n): Promise<KitItem | null> => {
      const file = p.join(dir, n, 'SKILL.md')
      const md = await readText(file)
      if (md === null) return null
      const name = /^name:\s*["']?([^"'\r\n]+)/m.exec(md)?.[1]?.trim() || n
      return { kind: 'skill', name, agent, side, about: skillAbout(md), path: file, from }
    })
  )
  return out.filter((x): x is KitItem => !!x)
}

/**
 * Everything on one side. `root` is that side's home folder as the hub reads it (`C:\Users\me`,
 * or `\\wsl.localhost\Ubuntu\home\me`); `project`, the project folder as the hub reads it and the
 * names that side's ~/.claude.json may file it under.
 */
export async function sideKit(side: KitSide, root: string, o: { project?: { dir: string; keys: string[] } } = {}): Promise<KitItem[]> {
  const p = pathFor(root)
  const items: KitItem[] = []
  const claude = await readJson(p.join(root, '.claude.json'))
  for (const [name, v] of Object.entries((claude?.mcpServers ?? {}) as Record<string, unknown>)) items.push({ kind: 'mcp', name, agent: 'claude', side, about: serverKind(v), from: 'user' })
  if (o.project) {
    const all = (claude?.projects ?? {}) as Record<string, { mcpServers?: Record<string, unknown> }>
    const proj = o.project.keys.map((k) => all[k]).find(Boolean)
    for (const [name, v] of Object.entries(proj?.mcpServers ?? {})) items.push({ kind: 'mcp', name, agent: 'claude', side, about: serverKind(v), from: 'this project (local)' })
    const shared = await readJson(pathFor(o.project.dir).join(o.project.dir, '.mcp.json'))
    for (const [name, v] of Object.entries((shared?.mcpServers ?? {}) as Record<string, unknown>)) items.push({ kind: 'mcp', name, agent: 'claude', side, about: serverKind(v), from: 'this project (.mcp.json)' })
    items.push(...(await skillsIn(pathFor(o.project.dir).join(o.project.dir, '.claude', 'skills'), 'claude', side, 'this project')))
  }

  // Plugins the user installed for everywhere: their servers and skills.
  const installed = await readJson(p.join(root, '.claude', 'plugins', 'installed_plugins.json'))
  for (const [id, list] of Object.entries((installed?.plugins ?? {}) as Record<string, { scope?: string; installPath?: string }[]>)) {
    const user = Array.isArray(list) ? list.find((x) => x.scope === 'user' && typeof x.installPath === 'string') : undefined
    const dir = user && underRoot(root, user.installPath!)
    if (!dir) continue
    const plugin = id.split('@')[0]!
    const from = `plugin ${plugin}`
    const mcp = (await readJson(p.join(dir, '.mcp.json'))) ?? {}
    const servers = (mcp.mcpServers && typeof mcp.mcpServers === 'object' ? mcp.mcpServers : mcp) as Record<string, unknown>
    for (const [name, v] of Object.entries(servers)) if (v && typeof v === 'object') items.push({ kind: 'mcp', name: `${plugin}:${name}`, agent: 'claude', side, about: serverKind(v), from })
    for (const s of await skillsIn(p.join(dir, 'skills'), 'claude', side, from)) items.push({ ...s, name: `${plugin}:${s.name}` })
  }

  const codex = await readText(p.join(root, '.codex', 'config.toml'))
  for (const s of codex ? codexServers(codex) : []) items.push({ kind: 'mcp', name: s.name, agent: 'codex', side, about: s.kind, from: 'user' })

  // ~/.claude/skills often links into ~/.agents/skills: one entry per name.
  const seen = new Set<string>()
  for (const s of [
    ...(await skillsIn(p.join(root, '.agents', 'skills'), 'shared', side, '~/.agents/skills')),
    ...(await skillsIn(p.join(root, '.claude', 'skills'), 'claude', side, '~/.claude/skills')),
    ...(await skillsIn(p.join(root, '.codex', 'skills'), 'codex', side, '~/.codex/skills'))
  ]) {
    if (seen.has(s.name)) continue
    seen.add(s.name)
    items.push(s)
  }
  return items
}

/** Items matching any of the words, best first: in the name counts double. */
export function findKit(items: KitItem[], query: string, limit = 25): KitItem[] {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1)
  if (!words.length) return []
  const score = (x: KitItem): number => {
    const name = x.name.toLowerCase()
    const about = (x.about ?? '').toLowerCase()
    return words.reduce((n, w) => n + (name.includes(w) ? 2 : 0) + (about.includes(w) ? 1 : 0), 0)
  }
  return items
    .map((x) => ({ x, n: score(x) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n || a.x.name.localeCompare(b.x.name))
    .slice(0, limit)
    .map((r) => r.x)
}

/** Names on one side and not the other (MCP servers by name, skills by name), for each side. */
export function onlyOn(items: KitItem[]): Record<KitSide, { mcp: string[]; skill: string[] }> {
  const key = (x: KitItem): string => `${x.kind}:${x.name}`
  const sides: KitSide[] = ['local', 'wsl']
  const by = Object.fromEntries(sides.map((s) => [s, new Set(items.filter((x) => x.side === s).map(key))])) as Record<KitSide, Set<string>>
  const out = {} as Record<KitSide, { mcp: string[]; skill: string[] }>
  for (const s of sides) {
    const other = by[s === 'local' ? 'wsl' : 'local']
    const only = [...new Set(items.filter((x) => x.side === s && !other.has(key(x))).map(key))]
    out[s] = { mcp: only.filter((k) => k.startsWith('mcp:')).map((k) => k.slice(4)).sort(), skill: only.filter((k) => k.startsWith('skill:')).map((k) => k.slice(6)).sort() }
  }
  return out
}
