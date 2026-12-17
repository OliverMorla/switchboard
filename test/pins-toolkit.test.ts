import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { SessionInfo } from '@shared/protocol'
import { PINNED, railOrder, railSections, RAIL_VIEW_DEFAULTS } from '@/lib/railGroups'
import { codexServers, findKit, onlyOn, sideKit, skillAbout } from '../src/main/hub/toolkit'

const line = (id: string, p: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: id, kind: 'claude', title: id, cwd: '/x', state: 'idle', createdAt: 1, usedAt: 1, lastActiveAt: 1, resumable: true, shots: [], ...p }) as SessionInfo

describe('pinned lines', () => {
  const proj = (id: string) => ({ id, name: id, where: 'local' as const, display: id })
  const all = [
    line('a', { project: proj('p1'), usedAt: 5 }),
    line('b', { project: proj('p1'), pinned: 20 }),
    line('c', { project: proj('p2'), pinned: 10, state: 'exited' }),
    line('d', { project: proj('p2') })
  ]

  it('sit in one section at the top, in pinning order, and leave their groups', () => {
    const s = railSections(all, RAIL_VIEW_DEFAULTS, (k) => k)
    expect(s[0]!.key).toBe(PINNED)
    expect(s[0]!.items.map((x) => x.id)).toEqual(['c', 'b'])
    expect(s.slice(1).flatMap((g) => g.items.map((x) => x.id)).sort()).toEqual(['a', 'd'])
    expect(s[0]!.target).toBeUndefined()
  })

  it('stay even when ended lines are hidden, and count first for Ctrl+Alt+number', () => {
    const s = railSections(all, { ...RAIL_VIEW_DEFAULTS, ended: false, group: 'none' }, (k) => k)
    expect(s.map((g) => g.key)).toEqual([PINNED, 'all'])
    expect(railOrder(s, [], true).map((x) => x.id)).toEqual(['c', 'b', 'a', 'd'])
  })

  it('fold like any group', () => {
    const s = railSections(all, { ...RAIL_VIEW_DEFAULTS, collapsed: [PINNED] }, (k) => k)
    expect(railOrder(s, [PINNED], true).map((x) => x.id)).toEqual(['a', 'd'])
  })

  it('change nothing when there are none', () => {
    const plain = all.map(({ pinned: _p, ...x }) => x as SessionInfo)
    expect(railSections(plain, RAIL_VIEW_DEFAULTS, (k) => k).some((g) => g.key === PINNED)).toBe(false)
  })
})

describe('the tool kit on each side', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'))
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const put = (rel: string, text: string): void => {
    const f = path.join(tmp, rel)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, text)
  }

  it('reads skill descriptions in every YAML shape', () => {
    expect(skillAbout('---\nname: a\ndescription: One line.\n---\n')).toBe('One line.')
    expect(skillAbout('---\ndescription: "Quoted: yes"\n---\n')).toBe('Quoted: yes')
    expect(skillAbout('---\ndescription: >\n  Folded\n  text.\nname: x\n---\n')).toBe('Folded text.')
    expect(skillAbout('no front matter')).toBeUndefined()
  })

  it('reads Codex servers, not their sub-tables or disabled ones', () => {
    const toml = '[mcp_servers.rea]\ncommand = "/usr/bin/rea"\n[mcp_servers.rea.env]\nKEY = "secret"\n[mcp_servers.ctx]\nurl = "https://x"\n[mcp_servers.off]\ncommand = "x"\nenabled = false\n'
    expect(codexServers(toml)).toEqual([
      { name: 'rea', kind: 'rea' },
      { name: 'ctx', kind: 'http' }
    ])
  })

  it('lists servers, plugins and skills without arguments or secrets', async () => {
    put('home/.claude.json', JSON.stringify({ mcpServers: { db: { command: 'C:\\tools\\npx.cmd', args: ['--token', 'SECRET'], env: { K: 'SECRET' } }, web: { type: 'http', url: 'https://x' } }, projects: { '/p/app': { mcpServers: { local1: { command: 'node' } } } } }))
    put('home/.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: { 'cf@m': [{ scope: 'user', installPath: '/elsewhere/home/.claude/plugins/cache/cf/1.0' }] } }))
    put('home/.claude/plugins/cache/cf/1.0/.mcp.json', JSON.stringify({ mcpServers: { docs: { url: 'https://d' } } }))
    put('home/.claude/plugins/cache/cf/1.0/skills/wrangler/SKILL.md', '---\nname: wrangler\ndescription: Deploy Workers.\n---\n')
    put('home/.agents/skills/postgres/SKILL.md', '---\nname: postgres\ndescription: Schema and migrations for Postgres.\n---\n')
    put('home/.claude/skills/postgres/SKILL.md', '---\nname: postgres\ndescription: duplicate\n---\n')
    put('home/.codex/config.toml', '[mcp_servers.redis]\ncommand = "redis-mcp"\n')
    put('app/.mcp.json', JSON.stringify({ mcpServers: { shared1: { command: 'uvx' } } }))
    const items = await sideKit('wsl', path.join(tmp, 'home'), { project: { dir: path.join(tmp, 'app'), keys: ['/p/app'] } })
    expect(JSON.stringify(items)).not.toContain('SECRET')
    const names = items.map((x) => `${x.kind}:${x.name}:${x.about ?? ''}`)
    expect(names).toEqual(
      expect.arrayContaining(['mcp:db:npx', 'mcp:web:http', 'mcp:local1:node', 'mcp:shared1:uvx', 'mcp:cf:docs:http', 'skill:cf:wrangler:Deploy Workers.', 'mcp:redis:redis-mcp', 'skill:postgres:Schema and migrations for Postgres.'])
    )
    expect(items.filter((x) => x.name === 'postgres')).toHaveLength(1)
    expect(findKit(items, 'postgres migrations')[0]!.name).toBe('postgres')
    expect(findKit(items, '')).toEqual([])
  })

  it('says what only one side has', () => {
    const it = (kind: 'mcp' | 'skill', name: string, side: 'local' | 'wsl') => ({ kind, name, side, agent: 'claude' as const, from: 'user' })
    const o = onlyOn([it('mcp', 'rea', 'local'), it('mcp', 'rea', 'wsl'), it('mcp', 'pix', 'local'), it('skill', 'x', 'wsl')])
    expect(o.local).toEqual({ mcp: ['pix'], skill: [] })
    expect(o.wsl).toEqual({ mcp: [], skill: ['x'] })
  })
})
