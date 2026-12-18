import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DECLINE_PATTERNS, matchLimit, parseCatalog } from '../src/main/hub/catalog'
import { withOptions } from '../src/main/hub/config'
import { dropMcpFiles, enabledIn, mcpLaunch, shellQuote, tomlStr } from '../src/main/hub/mcp'
import { baseName } from '../src/main/hub/names'
import { findAuthLinks, findPorts } from '../src/main/hub/tailscale'
import { startCode, startLink, TOKEN_RE } from '../src/main/hub/telegram'
import { claudeServersFrom, parseTool, parseTools, Tools } from '../src/main/hub/tools'

const agents = parseCatalog(fs.readFileSync(path.join(__dirname, '../resources/agents.yaml'), 'utf8')).agents
const agent = (id: string) => agents.find((a) => a.id === id)!
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sb-connect-'))
const env = { SWITCHBOARD_SESSION: 'abc1234567', SWITCHBOARD_KEY: 'k', SWITCHBOARD_INBOX: '/tmp/in', SWITCHBOARD_NAME: 'claude', SWITCHBOARD_CLI: '/opt/sb/sb.mjs' }

describe('catalog: limits, warnings and setup fields', () => {
  it('spots Claude and Codex limit messages, including curly apostrophes', () => {
    expect(matchLimit(['You’ve hit your session limit · resets 3:45pm'], agent('claude').limits)).toMatch(/session limit/)
    expect(matchLimit(["You've hit your weekly limit · resets Mon 12:00am"], agent('claude').limits)).toBeTruthy()
    expect(matchLimit(['■ You’ve hit your usage limit. Try again later.'], agent('codex').limits)).toMatch(/^You’ve hit/)
  })
  it('spots "close to the limit" warnings separately', () => {
    // 90% and up: below that the usage meter decides (Settings → Limits).
    expect(matchLimit(["You've used 95% of your session limit · resets 3:45pm"], agent('claude').warn)).toBeTruthy()
    expect(matchLimit(["You've used 85% of your session limit · resets 3:45pm"], agent('claude').warn)).toBeNull()
    expect(matchLimit(["You've used 40% of your session limit"], agent('claude').warn)).toBeNull()
    expect(matchLimit(['⚠ Heads up, you have less than 25% of your 5h limit left. Run /status for a breakdown.'], agent('codex').warn)).toBeTruthy()
  })
  it('knows how to install, sign in and connect each agent', () => {
    expect(agent('claude')).toMatchObject({ mcp: 'claude', login: ['auth', 'login'], configEnv: 'CLAUDE_CONFIG_DIR' })
    expect(agent('codex')).toMatchObject({ mcp: 'codex', login: ['login'], configEnv: 'CODEX_HOME' })
    expect(agent('opencode').mcp).toBe('opencode')
    expect(agent('antigravity').command).toBe('agy')
    for (const id of ['claude', 'codex', 'opencode', 'antigravity', 'cursor']) {
      expect(agent(id).install?.win, id).toBeTruthy()
      expect(agent(id).install?.linux, id).toMatch(/^(curl|npm)/)
    }
  })
  it('gives a second account its own call sign', () => {
    const p = { id: 'claude-work', name: 'Claude · work', kind: 'claude', command: 'claude', args: [], color: '#000000', enabled: true, account: 'work' }
    expect(baseName(p, agents)).toBe('claude-work')
    expect(baseName({ ...p, account: undefined }, agents)).toBe('claude')
  })
})

describe('MCP hand-over at launch', () => {
  const tools = [{ name: 'codex-image', command: 'node', args: ['/x/index.js'] }]

  it('Claude: a per-line --mcp-config file with Switchboard and the shared tools', () => {
    const dir = tmp()
    const l = mcpLaunch({ style: 'claude', wsl: false, sessionId: 's1', cli: '/opt/sb/sb.mjs', env, dir, tools, node: '/usr/bin/node' })
    expect(l.args[0]).toBe('--mcp-config')
    const cfg = JSON.parse(fs.readFileSync(l.args[1]!, 'utf8'))
    expect(cfg.mcpServers.switchboard).toMatchObject({ type: 'stdio', command: '/usr/bin/node', args: ['/opt/sb/sb.mjs', 'mcp'], env })
    expect(cfg.mcpServers['codex-image']).toMatchObject({ command: 'node', args: ['/x/index.js'] })
    expect(fs.statSync(l.args[1]!).mode & 0o077).toBe(0)
  })

  it('Codex: -c overrides with the environment spelled out (Codex clears it for MCP servers)', () => {
    const l = mcpLaunch({ style: 'codex', wsl: false, sessionId: 's1', cli: '/opt/sb/sb.mjs', env, dir: tmp(), node: 'node' })
    expect(l.args).toContain("mcp_servers.switchboard.command='node'")
    expect(l.args).toContain("mcp_servers.switchboard.args=['/opt/sb/sb.mjs','mcp']")
    const e = l.args.find((a) => a.startsWith('mcp_servers.switchboard.env='))!
    expect(e).toContain("SWITCHBOARD_SESSION='abc1234567'")
    expect(l.args.filter((a) => a === '-c').length).toBe(3)
  })

  it('OpenCode: version 1 shape, or version 2 shape with --standalone', () => {
    const v1 = mcpLaunch({ style: 'opencode', wsl: false, sessionId: 's1', cli: '/opt/sb/sb.mjs', env, dir: tmp(), node: 'node' })
    expect(v1.args).toEqual([])
    expect(JSON.parse(v1.env.OPENCODE_CONFIG_CONTENT!).mcp.switchboard).toMatchObject({ type: 'local', command: ['node', '/opt/sb/sb.mjs', 'mcp'], enabled: true })
    const v2 = mcpLaunch({ style: 'opencode', wsl: false, sessionId: 's1', cli: '/opt/sb/sb.mjs', env, dir: tmp(), node: 'node', major: 2 })
    expect(v2.args).toEqual(['--standalone'])
    expect(JSON.parse(v2.env.OPENCODE_CONFIG_CONTENT!).mcp.servers.switchboard).toMatchObject({ type: 'local', disabled: false, environment: env })
  })

  it('Gemini: an extension of its own, off everywhere but this line, with no secrets in it', () => {
    const home = tmp()
    const exts = path.join(home, '.gemini', 'extensions')
    // The user's own extensions: one on, one off in this folder, plus an enablement file to keep.
    for (const n of ['docs-helper', 'off-here']) {
      fs.mkdirSync(path.join(exts, n), { recursive: true })
      fs.writeFileSync(path.join(exts, n, 'gemini-extension.json'), JSON.stringify({ name: n, version: '1' }))
    }
    fs.writeFileSync(path.join(exts, 'extension-enablement.json'), JSON.stringify({ 'off-here': { overrides: ['!/work/app/*'] } }))
    const dir = tmp()
    const l = mcpLaunch({ style: 'gemini', wsl: false, sessionId: 'S1', cli: '/opt/sb/sb.mjs', env, dir, node: 'node', gemini: { home, cwd: '/work/app' } })
    expect(l.args).toEqual(['--extensions=switchboard-s1', '--extensions=docs-helper'])
    const file = path.join(exts, 'switchboard-s1', 'gemini-extension.json')
    const raw = fs.readFileSync(file, 'utf8')
    const cfg = JSON.parse(raw)
    expect(cfg.name).toBe('switchboard-s1')
    expect(cfg.mcpServers.switchboard).toMatchObject({ command: 'node', args: ['/opt/sb/sb.mjs', 'mcp'], env: { SWITCHBOARD_KEY: '${SWITCHBOARD_KEY}' } })
    expect(raw).not.toContain('abc1234567')
    expect(l.env).toMatchObject(env)
    const rules = JSON.parse(fs.readFileSync(path.join(exts, 'extension-enablement.json'), 'utf8'))
    expect(rules).toEqual({ 'off-here': { overrides: ['!/work/app/*'] }, 'switchboard-s1': { overrides: ['!/*'] } })

    // Removing the line removes its extension and its rule, and nothing of the user's.
    dropMcpFiles(dir, 'S1')
    expect(fs.existsSync(path.join(exts, 'switchboard-s1'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(path.join(exts, 'extension-enablement.json'), 'utf8'))).toEqual({ 'off-here': { overrides: ['!/work/app/*'] } })
    expect(fs.existsSync(path.join(exts, 'docs-helper', 'gemini-extension.json'))).toBe(true)
  })

  it('Gemini: leaves no enablement file behind when it made the only rule', () => {
    const home = tmp()
    const dir = tmp()
    mcpLaunch({ style: 'gemini', wsl: false, sessionId: 's2', cli: '/opt/sb/sb.mjs', env, dir, node: 'node', gemini: { home, cwd: '/w' } })
    dropMcpFiles(dir, 's2')
    expect(fs.readdirSync(path.join(home, '.gemini', 'extensions'))).toEqual([])
  })

  it("Gemini: no extension when the line's Gemini home isn't known yet", () => {
    expect(mcpLaunch({ style: 'gemini', wsl: true, sessionId: 's1', cli: '/opt/sb/sb.mjs', env, dir: tmp() })).toEqual({ args: [], env: {} })
  })

  it('Gemini: reads enablement rules the way Gemini does (last match wins)', () => {
    expect(enabledIn([], '/a')).toBe(true)
    expect(enabledIn(['!/*'], '/home/me/x')).toBe(false)
    expect(enabledIn(['!/*', '/home/me/*'], '/home/me/x')).toBe(true)
    expect(enabledIn(['!/home/me/'], '/home/me/x')).toBe(true)
    expect(enabledIn(['!/home/me/'], '/home/me')).toBe(false)
    expect(enabledIn(['!/C:/code/*'], 'C:\\code\\app')).toBe(false)
  })

  it('WSL lines get Linux paths and node', () => {
    const l = mcpLaunch({ style: 'claude', wsl: true, sessionId: 's2', cli: 'C:\\Program Files\\Switchboard\\resources\\cli\\sb.mjs', env, dir: tmp() })
    expect(l.args[1]).toMatch(/^\/|^\/mnt\//)
    const file = l.args[1]!.startsWith('/mnt/') ? null : l.args[1]!
    if (file) expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.switchboard.args[0]).toBe('/mnt/c/Program Files/Switchboard/resources/cli/sb.mjs')
  })

  it('quotes TOML and shell words safely', () => {
    expect(tomlStr('C:\\Users\\me')).toBe("'C:\\Users\\me'")
    expect(tomlStr("it's")).toBe('"it\'s"')
    expect(shellQuote('/plain/path')).toBe('/plain/path')
    expect(shellQuote('{"a":1}')).toBe(`'{"a":1}'`)
    expect(shellQuote("it's")).toBe(`'it'\\''s'`)
  })
})

describe('shared tools', () => {
  it('validates entries and never takes the switchboard name', () => {
    expect(parseTool({ id: 'switchboard', command: 'x' })).toBeNull()
    expect(parseTool({ id: 'Bad Name', command: 'x' })).toBeNull()
    expect(parseTool({ id: 'chrome', command: 'npx', args: ['-y', '@playwright/mcp@latest', '--extension'], agents: ['Codex'] })).toMatchObject({ where: 'local', agents: ['codex'], enabled: true })
    expect(parseTools('- id: a\n  command: x\n- id: a\n  command: y\n').length).toBe(1)
  })

  it('gives each agent only the tools picked for it', () => {
    const file = path.join(tmp(), 'tools.yaml')
    const t = new Tools(file)
    t.save([
      { id: 'img', name: 'Images', command: 'node', args: ['/i.js'], where: 'local', agents: ['codex'], enabled: true },
      { id: 'off', name: 'Off', command: 'node', args: [], where: 'local', agents: ['codex'], enabled: false }
    ])
    const again = new Tools(file)
    expect(again.forLine('codex', false).map((x) => x.name)).toEqual(['img'])
    expect(again.forLine('claude', false)).toEqual([])
    if (process.platform !== 'win32') expect(again.forLine('codex', true)).toEqual([]) // local tools don't reach WSL off Windows
  })

  it('reads Claude Code’s own stdio servers as suggestions', () => {
    const text = JSON.stringify({ mcpServers: { 'codex-image': { type: 'stdio', command: 'node', args: ['/a.js'] }, web: { type: 'http', url: 'https://x' } } })
    const s = claudeServersFrom(text, 'wsl')
    expect(s.map((x) => [x.id, x.where])).toEqual([['codex-image', 'wsl']])
    expect(claudeServersFrom('')).toEqual([])
    expect(claudeServersFrom('{not json')).toEqual([])
  })
})

describe('ports, Telegram, options', () => {
  it('finds local dev server URLs a line printed', () => {
    expect(findPorts(['  ➜  Local:   http://localhost:5173/', 'ready on http://127.0.0.1:3000', 'https://example.com:8443'])).toEqual([5173, 3000])
    expect(findPorts(['http://0.0.0.0:8000 and http://localhost:8000'])).toEqual([8000])
  })
  it('links Telegram only with the one-time code from the QR link', () => {
    expect(startLink('my_bot', 'Ab3_x-9')).toBe('https://t.me/my_bot?start=Ab3_x-9')
    expect(startCode('/start Ab3_x-9')).toBe('Ab3_x-9')
    expect(startCode('/start@my_bot Ab3_x-9')).toBe('Ab3_x-9')
    expect(startCode('/start')).toBeNull()
    expect(startCode('hello')).toBeNull()
  })
  it('finds sign-in links, including ones the terminal wrapped', () => {
    const claude = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&state=xyz'
    expect(findAuthLinks([`Browser didn't open? Use the url below to sign in:`, claude])).toEqual([claude])
    expect(findAuthLinks(['Open https://auth.openai.com/codex/device and enter code ABCD-1234.'])).toEqual(['https://auth.openai.com/codex/device'])
    expect(findAuthLinks(['See https://github.com/openai/codex for docs', 'http://localhost:1455/auth/callback'])).toEqual([])
  })
  it('recognises an agent saying no, and not much else', () => {
    const yes = ["I can't help with that request.", 'I cannot assist with this.', 'I’m not comfortable helping with that.', "I won't write that."]
    const no = ["I can't find that file, so I'll create it.", 'I cannot help with the build until npm install finishes.', 'Tests pass.']
    for (const t of yes) expect(matchLimit([t], DECLINE_PATTERNS), t).toBeTruthy()
    for (const t of no) expect(matchLimit([t], DECLINE_PATTERNS), t).toBeNull()
  })
  it('recognises bot tokens', () => {
    expect(TOKEN_RE.test('123456789:EXAMPLE-not-a-real-bot-token-000000')).toBe(true)
    expect(TOKEN_RE.test('not a token')).toBe(false)
  })
  it('fills in new options for older configs, with safe defaults', () => {
    const o = withOptions({ mcp: false, telegram: { events: { done: false } } } as never)
    expect(o).toMatchObject({ mcp: false, desktopControl: false, catchMentions: true, maxLive: 0 })
    expect(o.telegram).toMatchObject({ replies: false, events: { attention: true, done: false, limit: true, security: true } })
  })
  it('keeps approvals off unless the user turned them on', () => {
    // Configs from before 0.2.3 saved `enabled: true` as the default, not as a choice.
    expect(withOptions({ approvals: { enabled: true, minutes: 10 } } as never).approvals.enabled).toBe(false)
    expect(withOptions(undefined).approvals.enabled).toBe(false)
    expect(withOptions({ approvals: { enabled: true, minutes: 5, chosen: true } } as never).approvals).toMatchObject({ enabled: true, minutes: 5 })
  })
  it('starts lines paused after a restart unless someone picked otherwise since 0.5.3', () => {
    // Before 0.5.3 "on" was the default, saved as if chosen: starting every line at boot is what WSL fell over on.
    expect(withOptions(undefined).autoResume).toBe(false)
    expect(withOptions({ autoResume: true } as never).autoResume).toBe(false)
    expect(withOptions({ autoResume: true, autoResumeChosen: true } as never).autoResume).toBe(true)
    expect(withOptions({ autoResume: false, autoResumeChosen: true } as never).autoResume).toBe(false)
  })
  it('pauses unused lines after 5 minutes, and carries an older choice in hours over', () => {
    expect(withOptions(undefined).pauseIdleMinutes).toBe(5)
    expect(withOptions({ pauseIdleHours: 0 } as never).pauseIdleMinutes).toBe(5)
    expect(withOptions({ pauseIdleHours: 2 } as never).pauseIdleMinutes).toBe(120)
    expect(withOptions({ pauseIdleHours: 2, pauseIdleMinutes: 0 } as never).pauseIdleMinutes).toBe(0)
    expect('pauseIdleHours' in withOptions({ pauseIdleHours: 2 } as never)).toBe(false)
  })
})

describe('sb mcp (stdio server)', () => {
  it('answers initialize and lists the agent and desktop tools', async () => {
    // Point it at a port nothing listens on, so it can never reach a real hub on this machine.
    const env = { PATH: process.env.PATH ?? '', SWITCHBOARD_URL: 'ws://127.0.0.1:1', SWITCHBOARD_TOKEN: 'x' }
    const p = spawn(process.execPath, [path.join(__dirname, '../resources/cli/sb.mjs'), 'mcp'], { env })
    const lines: Record<string, unknown>[] = []
    let buf = ''
    p.stdout.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)))
        buf = buf.slice(i + 1)
      }
    })
    const done = new Promise((r) => p.on('exit', r))
    p.stdin.end(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'switchboard_send', arguments: { to: 'codex', message: 'hi' } } }
      ]
        .map((m) => JSON.stringify(m))
        .join('\n') + '\n'
    )
    await done
    const byId = (id: number) => lines.find((l) => l.id === id) as { result: Record<string, unknown> }
    expect(byId(1).result).toMatchObject({ serverInfo: { name: 'switchboard' }, protocolVersion: '2025-06-18' })
    const names = (byId(2).result.tools as { name: string }[]).map((t) => t.name)
    // Outside a line: the hub tools, not the ones that speak for a line.
    expect(names).toEqual(expect.arrayContaining(['switchboard_send', 'switchboard_lines', 'switchboard_children', 'switchboard_open', 'switchboard_read', 'switchboard_wait']))
    expect(names).not.toContain('switchboard_handoff')
    expect(names).not.toContain('switchboard_desktop_click')
    // No hub there: it says so instead of hanging.
    expect(byId(3).result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/isn't running/) }] })
  })

  it('lists the line tools too inside a line', async () => {
    const env = { PATH: process.env.PATH ?? '', SWITCHBOARD_SESSION: 's', SWITCHBOARD_KEY: 'k', SWITCHBOARD_INBOX: path.join(os.tmpdir(), 'sb-no-inbox'), SWITCHBOARD_URL: 'ws://127.0.0.1:1', SWITCHBOARD_TOKEN: 'x' }
    const p = spawn(process.execPath, [path.join(__dirname, '../resources/cli/sb.mjs'), 'mcp'], { env })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    const done = new Promise((r) => p.on('exit', r))
    p.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`)
    await done
    const names = (JSON.parse(out.trim()).result.tools as { name: string }[]).map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['switchboard_handoff', 'switchboard_ask', 'switchboard_desktop_screenshot', 'switchboard_desktop_click', 'switchboard_open', 'switchboard_read']))
  })
})

describe('past chats', () => {
  it('reads an OpenCode session: its title, or its first prompt while it has none', async () => {
    const { openCodeChat } = await import('../src/main/hub/chats')
    const row = { id: 'ses_abc123', directory: '/home/o/app', title: 'Fix the login page', time_created: 1000, time_updated: 5000 }
    expect(openCodeChat(row, ['fix the login page please', '<system-reminder>x</system-reminder>', 'now add a test'])).toMatchObject({
      id: 'ses_abc123',
      agent: 'opencode',
      title: 'Fix the login page',
      prompt: 'fix the login page please',
      last: 'now add a test',
      cwd: '/home/o/app',
      at: 5000,
      started: 1000
    })
    expect(openCodeChat({ ...row, title: 'New session - 2026-11-29T05:14:37.040Z' }, ['hello there'])?.title).toBe('hello there')
    expect(openCodeChat({ ...row, title: 'New session - 2026-11-29T05:14:37.040Z' }, [])).toBeNull()
  })

  it('reads a Claude Code transcript: title, folder, branch, prompts', async () => {
    const { parseClaude } = await import('../src/main/hub/chats')
    const head = [
      JSON.stringify({ type: 'mode', sessionId: 'abc-123' }),
      JSON.stringify({ type: 'user', sessionId: 'abc-123', cwd: '/home/o/app', gitBranch: 'main', timestamp: '2026-11-01T10:00:00Z', message: { content: '<command-name>/clear</command-name>' } }),
      JSON.stringify({ type: 'user', sessionId: 'abc-123', cwd: '/home/o/app', gitBranch: 'main', timestamp: '2026-11-01T10:01:00Z', message: { content: 'Fix the login bug' } }),
      JSON.stringify({ type: 'user', sessionId: 'abc-123', cwd: '/home/o/app', message: { content: [{ type: 'tool_result', content: 'x' }] } })
    ].join('\n')
    const tail = [JSON.stringify({ type: 'ai-title', aiTitle: 'Login bug fix' }), JSON.stringify({ type: 'last-prompt', lastPrompt: 'now add a test' }), JSON.stringify({ type: 'assistant', timestamp: '2026-11-01T11:00:00Z' })].join('\n')
    expect(parseClaude(head, tail)).toMatchObject({ id: 'abc-123', agent: 'claude', title: 'Login bug fix', prompt: 'Fix the login bug', last: 'now add a test', cwd: '/home/o/app', branch: 'main', at: Date.parse('2026-11-01T11:00:00Z') })
    expect(parseClaude(head, JSON.stringify({ type: 'custom-title', customTitle: 'Mine' }))?.title).toBe('Mine')
  })
  it('reads a Codex rollout and its thread name, and marks exec runs', async () => {
    const { parseCodex, parseCodexNames } = await import('../src/main/hub/chats')
    const meta = (o: object) => JSON.stringify({ type: 'session_meta', payload: { id: 'cx-1', cwd: '/home/o/api', timestamp: '2026-11-02T09:00:00Z', git: { branch: 'dev' }, ...o } })
    const said = JSON.stringify({ type: 'event_msg', timestamp: '2026-11-02T09:05:00Z', payload: { type: 'user_message', message: 'Add rate limiting' } })
    const names = parseCodexNames(['{"id":"cx-1","thread_name":"first"}', '{"id":"cx-1","thread_name":"Rate limiting"}'].join('\n'))
    expect(parseCodex(`${meta({})}\n${said}`, said, names)).toMatchObject({ id: 'cx-1', agent: 'codex', title: 'Rate limiting', prompt: 'Add rate limiting', cwd: '/home/o/api', branch: 'dev' })
    expect(parseCodex(`${meta({ originator: 'codex_exec' })}\n${said}`, said, new Map())?.auto).toBe(true)
  })
  it('searches only what was said, not tool calls or file contents', async () => {
    const { snippet } = await import('../src/main/hub/chats')
    expect(snippet(JSON.stringify({ type: 'user', message: { content: 'please use Parsec for this' } }), 'parsec')).toMatch(/Parsec/)
    expect(snippet(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', input: { content: 'Parsec' } }] } }), 'parsec')).toBeUndefined()
  })
  it('opens a past chat with the right arguments, inside WSL scripts too', async () => {
    const { resumeIdArgs, withArgs } = await import('../src/main/hub/catalog')
    const claude = { id: 'claude', name: 'Claude Code', command: 'claude', resumeId: ['--resume', '{id}'] } as never
    expect(resumeIdArgs(claude, 'abc-123')).toEqual(['--resume', 'abc-123'])
    expect(resumeIdArgs(claude, 'x; rm -rf /')).toBeNull()
    const wsl = { id: 'p', name: 'c', kind: 'claude', command: 'wsl.exe', args: ['-e', 'bash', '-lic', 'export X=1; claude'] } as never
    expect(withArgs(wsl, ['--resume', 'abc-123'])).toEqual(['-e', 'bash', '-lic', 'export X=1; claude --resume abc-123'])
  })
})

describe('models on other machines', () => {
  it('normalises server addresses', async () => {
    const { normalizeRemoteUrl } = await import('../src/main/hub/remote')
    expect(normalizeRemoteUrl('mac-studio:1234')).toBe('http://mac-studio:1234/v1')
    expect(normalizeRemoteUrl('http://h.ts.net:1234/')).toBe('http://h.ts.net:1234/v1')
    expect(normalizeRemoteUrl('https://h:1234/v1')).toBe('https://h:1234/v1')
    expect(normalizeRemoteUrl('http://u:p@h:1')).toBeNull()
    expect(normalizeRemoteUrl('')).toBeNull()
  })
  it('lists chat models with LM Studio context and load state', async () => {
    const { parseRemoteModels } = await import('../src/main/hub/remote')
    const v1 = { data: [{ id: 'qwen-27b' }, { id: 'text-embedding-nomic' }, { id: 'llama' }] }
    const lms = { data: [{ id: 'qwen-27b', state: 'loaded', loaded_context_length: 65536, type: 'llm' }, { id: 'llama', state: 'not-loaded', max_context_length: 8192 }] }
    expect(parseRemoteModels(v1, lms)).toEqual([
      { id: 'qwen-27b', context: 65536, loaded: true },
      { id: 'llama', context: 8192, loaded: false }
    ])
  })
  const mac = { models: [
    { type: 'llm', key: 'qwen4-35b-ad', display_name: 'Qwen4 35B Uncensored', max_context_length: 1048576, loaded_instances: [{ id: 'qwen4', config: { context_length: 131072 } }] },
    { type: 'llm', key: 'qwen4-35b', display_name: 'Qwen4 35B', max_context_length: 1048576, loaded_instances: [] },
    { type: 'embedding', key: 'nomic', display_name: 'Nomic', loaded_instances: [] }
  ] }
  const url = 'http://mac:1234/v1'
  const agent = (o = {}, remote = {}) => ({ id: 'remote-nex', name: 'qwen4', kind: 'opencode', command: 'opencode', args: [], color: '#F2C14E', enabled: true, remote: { url, model: 'nex', context: 65536, label: 'Mac Studio', ...remote }, ...o }) as never

  it('reads LM Studio’s own names, and tells a model from its nickname', async () => {
    const { servedModels } = await import('../src/main/hub/remote')
    expect(servedModels(mac, undefined)).toEqual([
      { id: 'qwen4-35b-ad', name: 'Qwen4 35B Uncensored', loaded: true, context: 131072, as: 'qwen4' },
      { id: 'qwen4-35b', name: 'Qwen4 35B', loaded: false, context: 65536 }
    ])
    // Ollama and others only give ids, and don't say what's loaded.
    expect(servedModels(undefined, { data: [{ id: 'llama' }] })).toEqual([{ id: 'llama', name: 'llama' }])
  })
  it('corrects a name the server dropped, lists its other models, and leaves removed ones away', async () => {
    const { servedModels, syncRemotes } = await import('../src/main/hub/remote')
    const served = servedModels(mac, undefined)
    const other = { id: 'claude', name: 'Claude', kind: 'claude', command: 'claude', args: [], color: '#E8875D', enabled: true } as never
    const r = syncRemotes([other, agent()], ['cmd'], url, served)!
    expect(r.fixed).toEqual(['@qwen4: nex → Qwen4 35B Uncensored'])
    expect(r.added).toEqual(['Qwen4 35B'])
    expect(r.profiles[0]).toBe(other)
    expect(r.profiles[1]).toMatchObject({ id: 'remote-nex', name: 'qwen4', remote: { model: 'qwen4-35b-ad', title: 'Qwen4 35B Uncensored', context: 131072 } })
    expect(r.profiles[2]).toMatchObject({ id: 'remote-qwen4-35b', name: 'Qwen4 35B', remote: { url, model: 'qwen4-35b', title: 'Qwen4 35B', label: 'Mac Studio' } })
    // Nothing new: nothing to save. Removed: it stays away. Another server's agents: not its business.
    expect(syncRemotes(r.profiles, r.offered, url, served)).toBeNull()
    expect(syncRemotes(r.profiles.slice(0, 2), r.offered, url, served)).toBeNull()
    expect(syncRemotes([other], [], url, served)).toBeNull()
    expect(syncRemotes(r.profiles, r.offered, url, [])).toBeNull()
    // Saved under the nickname: the same model. Nothing loaded: no guess at what an unknown name meant.
    expect(syncRemotes([agent({}, { model: 'qwen4' })], [], url, served)!.profiles[0]).toMatchObject({ remote: { model: 'qwen4-35b-ad' } })
    expect(syncRemotes([agent()], [], url, served.map((m) => ({ ...m, loaded: false })))!.profiles[0]).toMatchObject({ remote: { model: 'nex' } })
  })
  it('shows OpenCode the real name, asks for the nickname, and keeps old chats on it', async () => {
    const { remoteLaunch, REMOTE_PROVIDER } = await import('../src/main/hub/remote')
    const cfg = remoteLaunch({ url, model: 'qwen4-35b-ad', title: 'Qwen4 35B Uncensored', label: 'Mac Studio', context: 131072 }, { as: 'qwen4', was: ['nex'] }).config as { model: string; provider: Record<string, { models: unknown }> }
    expect(cfg.model).toBe(`${REMOTE_PROVIDER}/qwen4-35b-ad`)
    const m = { id: 'qwen4', name: 'Qwen4 35B Uncensored (Mac Studio)', limit: { context: 131072, output: 16384 } }
    expect(cfg.provider[REMOTE_PROVIDER]!.models).toEqual({ 'qwen4-35b-ad': m, nex: m })
  })
  it('gives OpenCode the provider and keeps it next to Switchboard MCP', async () => {
    const { remoteLaunch } = await import('../src/main/hub/remote')
    const { mcpLaunch } = await import('../src/main/hub/mcp')
    const r = remoteLaunch({ url: 'http://mac:1234/v1', model: 'qwen-27b', context: 65536, label: 'mac' })
    // OpenCode 2 exits on `-m`, so the model travels in the config alone.
    expect(r).not.toHaveProperty('args')
    const l = mcpLaunch({ style: 'opencode', wsl: false, sessionId: 's1', cli: '/x/sb.mjs', env: {}, dir: '/tmp', opencodeBase: JSON.stringify(r.config) } as never)
    const cfg = JSON.parse(l.env.OPENCODE_CONFIG_CONTENT!)
    expect(cfg.provider['switchboard-remote'].options.baseURL).toBe('http://mac:1234/v1')
    expect(cfg.provider['switchboard-remote'].models['qwen-27b'].limit.context).toBe(65536)
    expect(cfg.model).toBe('switchboard-remote/qwen-27b')
    // Nothing from this line may reach another provider, not even its title.
    expect(cfg.small_model).toBe('switchboard-remote/qwen-27b')
    expect(cfg.enabled_providers).toEqual(['switchboard-remote'])
    expect(cfg.mcp.switchboard).toBeTruthy()
  })
})
