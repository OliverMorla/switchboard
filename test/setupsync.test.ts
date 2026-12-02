import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applySetup, codexServers, collectSetup, portableMcp, safeRel, summarize, validBundle } from '../src/main/hub/setupsync'

const tmp: string[] = []
const mk = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-setup-'))
  tmp.push(d)
  return d
}
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const write = (f: string, text: string, mtime?: number): void => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, text)
  if (mtime) fs.utimesSync(f, mtime / 1000, mtime / 1000)
}

describe('portableMcp', () => {
  it('sends HTTP servers, leaving their keys behind unless asked', () => {
    const raw = { type: 'http', url: 'https://21st.dev/api/mcp', headers: { 'x-api-key': 'secret' } }
    expect(portableMcp('21st', raw, 'claude', false)?.mcp).toEqual({ name: '21st', agent: 'claude', keyLeftOut: true, http: { url: 'https://21st.dev/api/mcp', transport: 'http' } })
    expect(portableMcp('21st', raw, 'claude', true)?.mcp?.http?.headers).toEqual({ 'x-api-key': 'secret' })
  })

  it('treats `cmd /c npx …` and `npx …` as the same server', () => {
    expect(portableMcp('shadcn', { command: 'cmd', args: ['/c', 'npx', 'shadcn@latest', 'mcp'] }, 'claude', false)?.mcp?.stdio).toEqual({ command: 'npx', args: ['shadcn@latest', 'mcp'] })
    expect(portableMcp('x', { command: 'C:\\nvm4w\\nodejs\\npx.cmd', args: ['-y', 'pkg'] }, 'claude', false)?.mcp?.stdio).toEqual({ command: 'npx', args: ['-y', 'pkg'] })
  })

  it('finds a global npm package again by name, wherever it lives', () => {
    const win = 'C:\\Users\\me\\AppData\\Local\\pnpm\\store\\v11\\links\\@\\rea-agents\\6.10.1\\abc\\node_modules\\rea-agents\\scripts\\rea.mjs'
    expect(portableMcp('rea', { command: 'C:\\nvm4w\\nodejs\\node.exe', args: [win, 'mcp'] }, 'claude', false)?.mcp?.stdio).toEqual({
      command: 'node',
      args: ['mcp'],
      npmGlobal: { pkg: 'rea-agents', script: 'scripts/rea.mjs' }
    })
    expect(portableMcp('s', { command: 'node', args: ['/usr/lib/node_modules/@scope/pkg/dist/index.js'] }, 'claude', false)?.mcp?.stdio?.npmGlobal).toEqual({ pkg: '@scope/pkg', script: 'dist/index.js' })
  })

  it('says why a server that runs a file on this computer can’t go', () => {
    expect(portableMcp('img', { command: 'node', args: ['/home/me/mcp-servers/img/dist/index.js'] }, 'claude', false)?.why).toMatch(/from this computer/)
    expect(portableMcp('x', { command: '/home/me/bin/tool', args: [] }, 'claude', false)?.why).toMatch(/from this computer/)
    expect(portableMcp('x', { command: 'npx', args: ['/home/me/thing.js'] }, 'claude', false)?.why).toMatch(/files on this computer/)
  })

  it('never sends Switchboard’s own server, and leaves env values behind without keys', () => {
    expect(portableMcp('switchboard', { command: 'node', args: [] }, 'claude', true)).toBeNull()
    const r = portableMcp('ctx', { command: 'npx', args: ['ctx'], env: { API_KEY: 'k' } }, 'claude', false)?.mcp
    expect(r?.env).toBeUndefined()
    expect(r?.keyLeftOut).toBe(true)
  })
})

describe('codexServers', () => {
  it('reads Codex’s MCP tables, including sub-tables and arrays over several lines', () => {
    const toml = [
      'model = "gpt"',
      '[mcp_servers.rea]',
      'command = "/usr/bin/node"',
      'args = [',
      '  "/x/rea.mjs",',
      "  'mcp'",
      ']',
      'tool_timeout_sec = 450',
      '[mcp_servers.rea.env]',
      'JAVA_HOME = "/usr/lib/jvm"',
      '[mcp_servers."context-7"]',
      'url = "https://mcp.context7.com/mcp" # comment',
      '[profiles.x]',
      'command = "not a server"'
    ].join('\n')
    expect(codexServers(toml)).toEqual({
      rea: { command: '/usr/bin/node', args: ['/x/rea.mjs', 'mcp'], tool_timeout_sec: 450, env: { JAVA_HOME: '/usr/lib/jvm' } },
      'context-7': { url: 'https://mcp.context7.com/mcp' }
    })
  })
})

describe('safeRel and validBundle', () => {
  it('keeps skill files inside their folder', () => {
    expect(safeRel('scripts/run.sh')).toBe('scripts/run.sh')
    expect(safeRel('a\\b.md')).toBe('a/b.md')
    for (const bad of ['../x', '/etc/passwd', 'a/../../x', 'C:/x', '', 'a//b']) expect(safeRel(bad)).toBeNull()
  })
  it('rejects bundles it doesn’t understand', () => {
    expect(validBundle({ v: 2, skills: [], plugins: [], marketplaces: [], mcp: [] })).toBe(false)
    expect(validBundle(null)).toBe(false)
  })
})

describe('collectSetup → applySetup', () => {
  it('sends the newest copy of each skill and installs only what the other machine lacks', async () => {
    const native = mk()
    const wsl = mk()
    const there = mk()
    const old = Date.now() - 86_400_000
    // Sender: a skill on both sides (WSL's is newer), one only on Windows, Switchboard's own, and a symlink-free tree.
    write(path.join(native, '.agents/skills/design/SKILL.md'), 'windows design', old)
    write(path.join(wsl, '.agents/skills/design/SKILL.md'), 'wsl design', old + 60_000)
    write(path.join(wsl, '.agents/skills/design/refs/a.md'), 'ref')
    write(path.join(native, '.claude/skills/porting/SKILL.md'), 'porting', old)
    write(path.join(native, '.claude/skills/switchboard/SKILL.md'), 'own')
    write(path.join(wsl, '.agents/skills/design/node_modules/x/index.js'), 'skip me')
    write(path.join(native, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'context7@claude-plugins-official': true, '21st@21st': true, 'expo@claude-plugins-official': false } }))
    write(path.join(native, '.claude/plugins/known_marketplaces.json'), JSON.stringify({ '21st': { source: { source: 'github', repo: '21st-dev/claude-code-plugin' } }, 'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' } } }))
    write(
      path.join(native, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          shadcn: { command: 'cmd', args: ['/c', 'npx', 'shadcn@latest', 'mcp'] },
          expo: { type: 'http', url: 'https://mcp.expo.dev/mcp' },
          img: { command: 'node', args: ['C:\\Users\\me\\mcp-servers\\img\\index.js'] },
          already: { type: 'http', url: 'https://example.com/mcp' }
        }
      })
    )
    write(path.join(wsl, '.claude.json'), JSON.stringify({ mcpServers: { img: { command: 'node', args: ['/home/me/img.js'] } } }))
    write(path.join(wsl, '.codex/config.toml'), '[mcp_servers.learn]\nurl = "https://learn.microsoft.com/api/mcp"\n')

    const preview = summarize(await collectSetup([native, wsl], { keys: false, files: false }))
    expect(preview.skills).toBe(2)
    expect(preview.plugins).toEqual(['21st@21st', 'context7@claude-plugins-official'])
    expect(preview.mcp.map((m) => `${m.agent}:${m.name}`).sort()).toEqual(['claude:already', 'claude:expo', 'claude:shadcn', 'codex:learn'])
    expect(preview.skipped.map((s) => s.name)).toEqual(['Claude MCP img'])

    const bundle = JSON.parse(JSON.stringify(await collectSetup([native, wsl], { keys: false, files: true, from: 'desk' })))
    expect(validBundle(bundle)).toBe(true)
    const design = bundle.skills.find((s: { name: string }) => s.name === 'design')
    expect(design.files.map((f: { path: string }) => f.path).sort()).toEqual(['SKILL.md', 'refs/a.md'])
    expect(bundle.marketplaces).toEqual([{ name: '21st', source: '21st-dev/claude-code-plugin' }])

    // Receiver: an older copy of design, a newer porting, one plugin and one server already there.
    write(path.join(there, '.agents/skills/design/SKILL.md'), 'laptop old design', old - 60_000)
    write(path.join(there, '.agents/skills/porting/SKILL.md'), 'laptop porting', Date.now())
    write(path.join(there, '.agents/skills/mine/SKILL.md'), 'only on the laptop')
    write(path.join(there, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'context7@claude-plugins-official': true } }))
    write(path.join(there, '.claude.json'), JSON.stringify({ numStartups: 3, mcpServers: { already: { type: 'http', url: 'https://example.com/mcp' } } }))
    const calls: string[] = []
    const report = await applySetup(bundle, { home: there, isWin: true, run: async (c, a) => (calls.push([c, ...a].join(' ')), 'ok'), now: new Date('2026-12-01T12:00:00Z') })

    expect(calls).toEqual(['claude plugin marketplace add 21st-dev/claude-code-plugin', 'claude plugin install 21st@21st'])
    expect(report.plugins).toEqual({ installed: ['21st@21st'], had: ['context7@claude-plugins-official'], failed: [] })
    expect(fs.readFileSync(path.join(there, '.agents/skills/design/SKILL.md'), 'utf8')).toBe('wsl design')
    expect(fs.readFileSync(path.join(there, '.claude/skills/design/refs/a.md'), 'utf8')).toBe('ref')
    expect(fs.readFileSync(path.join(there, '.agents/skills/porting/SKILL.md'), 'utf8')).toBe('laptop porting')
    expect(fs.readFileSync(path.join(there, '.agents/skills/mine/SKILL.md'), 'utf8')).toBe('only on the laptop')
    expect(fs.existsSync(path.join(there, '.agents/skills/switchboard'))).toBe(false)
    expect(fs.existsSync(path.join(there, '.agents/skills/design/node_modules'))).toBe(false)
    expect(fs.readFileSync(path.join(report.backup!, 'agents/design/SKILL.md'), 'utf8')).toBe('laptop old design')
    // .agents: design updated, porting kept; .claude: both added.
    expect(report.skills).toEqual({ added: 2, updated: 1, kept: 1 })

    const cj = JSON.parse(fs.readFileSync(path.join(there, '.claude.json'), 'utf8'))
    expect(cj.numStartups).toBe(3)
    expect(cj.mcpServers.shadcn).toEqual({ type: 'stdio', command: 'cmd', args: ['/c', 'npx', 'shadcn@latest', 'mcp'], env: {} })
    expect(cj.mcpServers.expo).toEqual({ type: 'http', url: 'https://mcp.expo.dev/mcp' })
    expect(report.mcp.had).toEqual(['Claude already'])
    expect(report.signIn).toEqual(['Claude expo', 'Codex learn'])
    expect(fs.readFileSync(path.join(there, '.codex/config.toml'), 'utf8')).toContain("[mcp_servers.learn]\nurl = 'https://learn.microsoft.com/api/mcp'")

    // Sending again changes nothing.
    calls.length = 0
    const again = await applySetup(bundle, { home: there, isWin: true, run: async (c, a) => (calls.push([c, ...a].join(' ')), 'ok') })
    expect(again.skills.added + again.skills.updated).toBe(0)
    expect(again.mcp.added).toEqual([])
  })

  it('skips a global npm server the other machine hasn’t installed', async () => {
    const there = mk()
    const bundle = {
      v: 1,
      from: 'x',
      skills: [],
      plugins: [],
      marketplaces: [],
      skipped: [],
      mcp: [{ name: 'rea', agent: 'claude', stdio: { command: 'node', args: ['mcp'], npmGlobal: { pkg: 'rea-agents', script: 'scripts/rea.mjs' } } }]
    }
    const r = await applySetup(bundle as never, { home: there, isWin: false, run: async () => '', npmRoot: async () => path.join(there, 'none') })
    expect(r.mcp.skipped).toEqual([{ name: 'Claude rea', why: 'needs the npm package rea-agents (npm i -g rea-agents)' }])
    write(path.join(there, 'g/rea-agents/scripts/rea.mjs'), '')
    const ok = await applySetup(bundle as never, { home: there, isWin: false, run: async () => '', node: '/usr/bin/node', npmRoot: async () => path.join(there, 'g') })
    expect(ok.mcp.added).toEqual(['Claude rea'])
    expect(JSON.parse(fs.readFileSync(path.join(there, '.claude.json'), 'utf8')).mcpServers.rea.args).toEqual([path.join(there, 'g/rea-agents/scripts/rea.mjs'), 'mcp'])
  })
})
