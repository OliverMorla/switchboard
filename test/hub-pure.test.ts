import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { choiceArgs, defaultChoiceArgs, GATE_PATTERNS, idArgs, matchLimit, mergeCatalogs, openCode2Launch, parseCatalog, resumeArgs } from '../src/main/hub/catalog'
import { agentScore, familyOf, limitedFamily, nextModel, parseModels, pinnedModel, taskOf } from '../src/main/hub/models'
import { allocName, baseName, checkName } from '../src/main/hub/names'
import { detectStep, parseGitStatus, tailText, typedByPerson } from '../src/main/hub/activity'
import { briefName, buildBrief, pickupMessage, toWslPath } from '../src/main/hub/handoff'
import { Attempts, checkPin, hashPin } from '../src/main/hub/people'
import { Invites, onTailnet, pairRefusal } from '../src/main/hub/pairing'
import { History, matchLine, snippet, terms } from '../src/main/hub/history'
import { migrate } from '../src/main/hub/config'
import { parseMention, slugName } from '../src/shared/kinds'
import type { Profile } from '../src/shared/protocol'

const builtin = fs.readFileSync(path.join(__dirname, '../resources/agents.yaml'), 'utf8')
const agents = parseCatalog(builtin).agents
const profile = (p: Partial<Profile>): Profile => ({ id: 'x', name: 'X', kind: 'claude', command: 'claude', args: [], color: '#000000', enabled: true, ...p })

describe('OpenCode 2 launches: the model in its config, not as --model', () => {
  const oc = (p: Partial<Profile>): Profile => profile({ kind: 'opencode', command: 'opencode', ...p })
  const config = (p: Profile): unknown => JSON.parse(p.env!.OPENCODE_CONFIG_CONTENT!)

  it('moves --model, --model= and -m into the config and runs its own server', () => {
    for (const args of [['--model', 'lmstudio/qwen3'], ['--model=lmstudio/qwen3'], ['-m', 'lmstudio/qwen3']]) {
      const p = openCode2Launch(oc({ args: [...args, '--session', 'ses_1'] }))
      expect(p.args).toEqual(['--session', 'ses_1', '--standalone'])
      expect(config(p)).toEqual({ model: 'lmstudio/qwen3' })
    }
  })

  it('keeps the config there was, and the model picked wins over its model', () => {
    const remote = JSON.stringify({ provider: { lan: { name: 'Mac Studio' } }, model: 'lan/old', mcp: { servers: { x: { type: 'remote' } } } })
    const p = openCode2Launch(oc({ args: ['--model', 'lan/qwen3'], env: { OPENCODE_CONFIG_CONTENT: remote, OTHER: '1' } }))
    expect(config(p)).toEqual({ provider: { lan: { name: 'Mac Studio' } }, model: 'lan/qwen3', mcp: { servers: { x: { type: 'remote' } } } })
    expect(p.env!.OTHER).toBe('1')
    // Not ours to rewrite: config that isn't a JSON object stays as it was.
    expect(openCode2Launch(oc({ args: ['-m', 'a/b'], env: { OPENCODE_CONFIG_CONTENT: '{nope' } })).env!.OPENCODE_CONFIG_CONTENT).toBe('{nope')
  })

  it('leaves a launch without a model alone, and never adds --standalone twice', () => {
    const p = oc({ args: ['--session', 'ses_1'] })
    expect(openCode2Launch(p)).toBe(p)
    expect(openCode2Launch(oc({ args: ['--standalone', '--model', 'a/b'] })).args).toEqual(['--standalone'])
  })

  it('finds the flag inside a WSL line’s shell command', () => {
    const p = openCode2Launch(oc({ command: 'wsl.exe', args: ['-d', 'Ubuntu', '--', 'bash', '-lic', "cd ~/w; exec opencode --model 'lmstudio/qwen 3' --session ses_1"] }))
    expect(p.args.at(-1)).toBe('cd ~/w; exec opencode --session ses_1 --standalone')
    expect(config(p)).toEqual({ model: 'lmstudio/qwen 3' })
  })
})

describe('agents.yaml catalog', () => {
  it('ships valid built-in agents', () => {
    const r = parseCatalog(builtin)
    expect(r.errors).toEqual([])
    expect(r.agents.map((a) => a.id)).toEqual(['claude', 'codex', 'opencode', 'antigravity', 'cursor', 'gemini', 'kimi'])
    expect(r.agents[0]).toMatchObject({ resume: ['--continue'], configEnv: 'CLAUDE_CONFIG_DIR', agent: true })
  })

  it('knows how each agent takes a model, an effort, its own session id and a fork', () => {
    const by = (id: string) => agents.find((a) => a.id === id)
    expect(choiceArgs(by('claude'), { model: 'opus', effort: 'high' })).toEqual({ args: ['--model', 'opus', '--effort', 'high'] })
    expect(choiceArgs(by('codex'), { model: 'o4', effort: 'high' })).toEqual({ args: ['--model', 'o4', '-c', 'model_reasoning_effort=high'] })
    // Saved with the line as OpenCode 1 takes it; an OpenCode 2 launch moves it (openCode2Launch).
    expect(choiceArgs(by('opencode'), { model: 'lmstudio/qwen3' })).toEqual({ args: ['--model', 'lmstudio/qwen3'] })
    expect(choiceArgs(by('opencode'), { effort: 'high' })).toMatchObject({ error: expect.stringMatching(/can’t be given an effort/) })
    expect(choiceArgs(by('claude'), { model: 'opus; rm -rf /' })).toMatchObject({ error: expect.stringMatching(/isn’t a model name/) })
    expect(choiceArgs(by('claude'), {})).toEqual({ args: [] })
    expect(idArgs(by('claude')!.sessionId, 'ef33c37e-818d-4070-aaa0-9a5295d84571')).toEqual(['--session-id', 'ef33c37e-818d-4070-aaa0-9a5295d84571'])
    expect(idArgs(by('claude')!.fork, 'abcd-1')).toEqual(['--resume', 'abcd-1', '--fork-session'])
    expect(idArgs(by('codex')!.fork, 'abcd-1')).toEqual(['fork', 'abcd-1'])
    expect(idArgs(by('claude')!.fork, '$(x)')).toBeNull()
    expect(by('opencode')!.resumeId).toEqual(['--session', '{id}'])
    // A template without its placeholder is ignored rather than passing a fixed value.
    expect(parseCatalog('- id: foo\n  command: foo\n  model: [--model]').agents[0]!.model).toBeUndefined()
  })

  it('skips bad entries and keeps the rest', () => {
    const r = parseCatalog('- id: Bad Id\n  command: x\n- id: aider\n  command: aider\n  color: nope\n  limits: ["(", ok]\n- id: shell\n  command: sh')
    expect(r.agents).toHaveLength(1)
    expect(r.agents[0]).toMatchObject({ id: 'aider', color: '#D9B36C', limits: ['ok'] })
    expect(r.errors).toHaveLength(2)
  })

  it('reports a broken file instead of throwing', () => {
    expect(parseCatalog('- id: [').errors[0]).toMatch(/agents.yaml/)
    expect(parseCatalog('id: x').errors[0]).toMatch(/list/)
    expect(parseCatalog('')).toEqual({ agents: [], errors: [] })
  })

  it("lets the user's file replace and add agents", () => {
    const user = parseCatalog('- id: codex\n  name: Codex Work\n  command: codex\n- id: aider\n  command: aider').agents
    const merged = mergeCatalogs(agents, user)
    expect(merged.find((a) => a.id === 'codex')!.name).toBe('Codex Work')
    expect(merged.at(-1)!.id).toBe('aider')
    expect(merged).toHaveLength(agents.length + 1)
  })

  it('builds resume arguments without doubling them', () => {
    expect(resumeArgs(profile({ kind: 'claude' }), agents)).toEqual(['--continue'])
    expect(resumeArgs(profile({ kind: 'claude', args: ['--continue'] }), agents)).toEqual(['--continue'])
    expect(resumeArgs(profile({ kind: 'codex', args: ['-m', 'o4'] }), agents)).toEqual(['-m', 'o4', 'resume', '--last'])
    expect(resumeArgs(profile({ kind: 'kimi' }), agents)).toBeNull()
    expect(resumeArgs(profile({ kind: 'shell' }), agents)).toBeNull()
  })

  it('spots usage-limit messages', () => {
    const claude = agents[0]!.limits
    expect(matchLimit(['', '  ⎿  Claude usage limit reached. Your limit will reset at 5pm', '> '], claude)).toBe('Claude usage limit reached. Your limit will reset at 5pm')
    expect(matchLimit(['5-hour limit reached ∙ resets 3am'], claude)).toBe('5-hour limit reached ∙ resets 3am')
    expect(matchLimit(["■ You've hit your usage limit. Try again in 2 days."], agents[1]!.limits)).toMatch(/^You've hit/)
    expect(matchLimit(['all good here'], claude)).toBeNull()
    expect(matchLimit(['usage limit reached'], undefined)).toBeNull()
  })

  it('spots each agent asking to trust the folder (screens as the CLIs drew them, 2026-12-03)', () => {
    const claude = [
      ' Accessing workspace:',
      ' /var/tmp/probe',
      ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
      ' project, or work from your team). If not, take a moment to review what\'s in this folder first.',
      ' ❯ No, exit',
      '   Yes, I trust this folder'
    ]
    expect(matchLimit(claude, GATE_PATTERNS)).toMatch(/^Quick safety check: Is this a project you created or one you trust\?/)
    const gemini = [' │ Do you trust the files in this folder?                     │', ' │ ● 1. Trust folder (probe)                     │', ' │   3. Don\'t trust     │']
    expect(matchLimit(gemini, GATE_PATTERNS)).toMatch(/^Do you trust the files in this folder\?/)
    const cursor = ['  │  ⚠ Workspace Trust Required          │', '  │  Do you trust the contents of this directory?        │', '  │    [q] Quit       │']
    expect(matchLimit(cursor, GATE_PATTERNS)).toMatch(/^Do you trust the contents of this directory\?/)
    expect(matchLimit(['  │  ⚠ Workspace Trust Required          │'], GATE_PATTERNS)).toMatch(/^Workspace Trust Required/)
    // Ordinary screens don't count.
    expect(matchLimit(['❯ ', '  ⏵⏵ auto mode on (shift+tab to cycle)', '› Ask Codex to do anything', 'I trust the tests pass now.'], GATE_PATTERNS)).toBeNull()
  })
})

describe('call signs', () => {
  it('starts from the agent id and counts up', () => {
    expect(allocName('codex', [])).toBe('codex')
    expect(allocName('codex', ['codex'])).toBe('codex-2')
    expect(allocName('codex', ['codex', 'codex-2', 'codex-3'])).toBe('codex-4')
    expect(allocName('My Agent!', [])).toBe('my-agent')
  })

  it('names lines by agent, else by line name', () => {
    expect(baseName(profile({ kind: 'claude', name: 'Claude · WSL' }), agents)).toBe('claude')
    expect(baseName(profile({ kind: 'shell', name: 'PowerShell 7' }), agents)).toBe('shell')
    expect(baseName(profile({ kind: 'custom', name: 'Aider Pro' }), agents)).toBe('aider-pro')
  })

  it('validates names people type', () => {
    expect(checkName('@Atlas', ['claude'])).toEqual({ name: 'atlas' })
    expect(checkName('claude', ['claude'])).toEqual({ error: expect.stringMatching(/taken/) })
    expect(checkName('2fast', [])).toEqual({ error: expect.stringMatching(/letter/) })
  })

  it('slugs and parses mentions', () => {
    expect(slugName('  Über Agent 2 ')).toBe('uber-agent-2')
    expect(slugName('123')).toBe('line')
    expect(parseMention('@codex fix the failing test')).toEqual({ to: 'codex', text: 'fix the failing test' })
    expect(parseMention('@Codex-2: review this')).toEqual({ to: 'codex-2', text: 'review this' })
    expect(parseMention('email me@x.com')).toBeNull()
  })
})

describe('line activity', () => {
  it('reads Claude Code tool calls', () => {
    expect(detectStep(['⏺ Bash(npm test -- --run)', '  ⎿  Running…'])).toBe('Running npm test -- --run')
    expect(detectStep(['⏺ Update(src/main/hub/hub.ts)'])).toBe('Editing hub.ts')
    expect(detectStep(['⏺ Read(C:\\x\\README.md)', ''])).toBe('Reading README.md')
    expect(detectStep(['⏺ Grep(pattern: "foo")'])).toBe('Searching the code')
  })

  it('reads Codex lines and spinners', () => {
    expect(detectStep(['• Running npm run build'])).toBe('Running npm run build')
    expect(detectStep(['• Edited src/app.tsx (+12 -3)'])).toBe('Editing app.tsx')
    expect(detectStep(['✻ Compacting conversation… (esc to interrupt)'])).toBe('Compacting conversation')
    expect(detectStep(['Working (12s • esc to interrupt)'])).toBe('Thinking')
    expect(detectStep(['$ ls', 'a b c'])).toBeUndefined()
  })

  it('parses git status', () => {
    const r = parseGitStatus('## main...origin/main [ahead 1]\n M src/a.ts\n?? new.txt\nR  old.ts -> new.ts\n')
    expect(r).toMatchObject({ branch: 'main', count: 3, changes: [{ s: ' M', path: 'src/a.ts' }, { s: '??', path: 'new.txt' }, { s: 'R ', path: 'new.ts' }] })
    expect(parseGitStatus('## No commits yet on feat/x\n').branch).toBe('feat/x')
    expect(parseGitStatus('## feature/v1.2\n').branch).toBe('feature/v1.2')
    expect(parseGitStatus('## HEAD (no branch)\n').branch).toBe('detached')
  })

  it('splits git status into staged, not staged, untracked and conflicts', () => {
    const r = parseGitStatus('## main...origin/main [ahead 2, behind 1]\nM  staged.ts\nMM both.ts\n M edited.ts\n?? new.txt\nUU clash.ts\nA  added.ts\n D gone.ts\n')
    expect(r).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, count: 7, staged: 3, unstaged: 3, untracked: 1, conflicts: 1 })
    expect(parseGitStatus('## feat...origin/feat [gone]\n').gone).toBe(true)
    expect(parseGitStatus('## main\n')).toMatchObject({ count: 0, staged: 0 })
    expect(parseGitStatus('## main\n').ahead).toBeUndefined()
    expect(parseGitStatus('## main\n' + ' M f\n'.repeat(5), 2)).toMatchObject({ count: 5, changes: [{}, {}] })
  })

  it('keeps the tail of the screen', () => {
    expect(tailText(['a', 'b', '', 'c', '', ''], 2)).toBe('\nc'.trim())
    expect(tailText(['a', 'b', 'c'], 5)).toBe('a\nb\nc')
  })
})

describe('handoff briefs', () => {
  const input = {
    from: { name: 'claude', agent: 'Claude Code', title: 'Fix login', step: 'Running npm test' },
    to: { name: 'codex', agent: 'Codex' },
    machine: 'pc',
    cwd: '/home/me/app',
    project: { name: 'App', display: '~/projects/app', where: 'wsl' as const },
    branch: 'main',
    changes: [{ s: ' M', path: 'src/a.ts' }],
    changeCount: 3,
    last: 'Tests failing: 2',
    reason: 'limit' as const,
    now: new Date(2026, 10, 28, 17, 2)
  }

  it('uses the pickup format', () => {
    const b = buildBrief(input)
    expect(b).toMatch(/^# Handoff: Fix login\n- 2026-11-28 17:02 \| Switchboard, from @claude/)
    expect(b).toContain('Mode: short')
    expect(b).toContain('## Next step')
    expect(b).toContain('reached its usage limit')
    expect(b).toContain('`M` src/a.ts')
    expect(b).toContain('…and 2 more')
    expect(b).toContain('Tests failing: 2')
    expect(briefName(input)).toBe('2026-11-28-1702-app-claude-to-codex.md')
  })

  it('never breaks out of its code fence', () => {
    expect(buildBrief({ ...input, last: 'x\n```\ny' })).toContain('~~~~\nx\n```\ny\n~~~~')
  })

  it('writes a short pickup message and WSL paths', () => {
    expect(pickupMessage('/x/b.md', 'claude')).toMatch(/^@claude handed this work to you\. Read the handoff brief at \/x\/b\.md/)
    expect(toWslPath('C:\\Users\\me\\.agents\\handoffs\\a.md')).toBe('/mnt/c/Users/me/.agents/handoffs/a.md')
    expect(toWslPath('/already/posix')).toBe('/already/posix')
  })
})

describe('profiles', () => {
  it('hashes and checks PINs', () => {
    const h = hashPin('2468')
    expect(checkPin('2468', h)).toBe(true)
    expect(checkPin('1357', h)).toBe(false)
    expect(h.hash).not.toContain('2468')
  })

  it('locks out after five wrong PINs', () => {
    const a = new Attempts()
    for (let i = 0; i < 4; i++) a.fail('p', 1000)
    expect(a.wait('p', 1000)).toBe(0)
    a.fail('p', 1000)
    expect(a.wait('p', 1000)).toBe(30_000)
    a.fail('p', 1000)
    expect(a.wait('p', 1000)).toBe(60_000)
    a.ok('p')
    expect(a.wait('p', 1000)).toBe(0)
  })

  it('migrates a single-person config to the first profile', () => {
    const { data, changed } = migrate({ version: 1, token: 't', profiles: [profile({})], defaultProfileId: 'x', projectRoots: [{ where: 'wsl', path: '~/projects' }] })
    expect(changed).toBe(true)
    expect(data.version).toBe(2)
    expect(data.token).toBe('t')
    expect(data.people).toHaveLength(1)
    expect(data.people[0]!.admin).toBe(true)
    const space = data.spaces[data.people[0]!.id]!
    expect(space.defaultProfileId).toBe('x')
    expect(space.projectRoots).toEqual([{ where: 'wsl', path: '~/projects' }])
    expect(data.autoContinue).toBe(false)
  })
})

describe('history', () => {
  it('matches every term and highlights them', () => {
    expect(terms('npm  "failing test"')).toEqual(['npm', 'failing test'])
    expect(matchLine('Run npm test: 2 failing tests', terms('npm failing'))).toEqual([[4, 7], [16, 23]])
    expect(matchLine('npm ok', ['npm', 'fail'])).toBeNull()
    const s = snippet('x'.repeat(300) + 'needle' + 'y'.repeat(300), [[300, 306]], 100)
    expect(s.text.slice(s.marks[0]![0], s.marks[0]![1])).toBe('needle')
    expect(s.text.startsWith('…')).toBe(true)
  })

  it('stores, searches and reads back per person', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-history-'))
    const h = new History(root)
    const meta = { sessionId: 'abc', personId: 'p1', title: 'Fix login', name: 'claude', kind: 'claude', createdAt: 1, updatedAt: 2 }
    h.append(meta, ['first line', 'npm test passed', 'third'])
    h.append({ ...meta, sessionId: 'def', personId: 'p2', title: 'Other' }, ['npm test from someone else'])
    expect(h.count('p1', 'abc')).toBe(3)
    const r = h.search(['p1'], 'npm test')
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0]).toMatchObject({ sessionId: 'abc', line: 1, title: 'Fix login' })
    expect(h.search(['p1', 'p2'], 'npm').hits).toHaveLength(2)
    expect(h.read(['p1'], 'abc', 1)!.lines).toEqual(['first line', 'npm test passed', 'third'])
    expect(h.read(['p2'], 'abc', 1)).toBeNull()
    expect(() => h.append({ ...meta, personId: '../x' }, ['x'])).toThrow()
    fs.rmSync(root, { recursive: true, force: true })
  })
})

describe('chat folders per profile', () => {
  it('gives another profile its own Claude Code and Codex folders, and never the owner’s', async () => {
    const { Chats } = await import('../src/main/hub/chats')
    const home = os.homedir()
    const roots = await new Chats().roots([], false, '.switchboard/people/bbbbbbbbbb')
    const mine = roots.filter((r) => r.where === 'local')
    expect(mine).toEqual([
      { agent: 'claude', where: 'local', dir: path.join(home, '.switchboard', 'people', 'bbbbbbbbbb', 'claude') },
      { agent: 'codex', where: 'local', dir: path.join(home, '.switchboard', 'people', 'bbbbbbbbbb', 'codex') },
      { agent: 'opencode', where: 'local', dir: path.join(home, '.switchboard', 'people', 'bbbbbbbbbb', 'opencode', 'data', 'opencode') }
    ])
    expect(roots.some((r) => r.dir === path.join(home, '.claude') || r.dir === path.join(home, '.codex'))).toBe(false)
    // The owner sees their own sign-ins, and no profile's folder.
    const owner = await new Chats().roots([], true)
    expect(owner.some((r) => r.dir.includes(`${path.sep}people${path.sep}`))).toBe(false)
  })
})

describe('approvals for risky steps', () => {
  it('asks for pushes, deletes, deploys and destructive SQL, and lets ordinary work through', async () => {
    const { riskOf, defaultRules } = await import('../src/main/hub/approvals')
    const on = defaultRules()
    const cases: [string, string | null][] = [
      ['git push origin main', 'push'],
      ['git add -A && git commit -m x && git push', 'push'],
      ['GIT_SSH_COMMAND=ssh git -C repo push --force', 'push'],
      ['gh pr merge 12 --squash', 'push'],
      ['rm -rf src', 'destroy'],
      ['sudo rm -r /var/www', 'destroy'],
      ['rm -rf node_modules dist .next', null],
      ['rm file.txt', null],
      ['git reset --hard HEAD~3', 'destroy'],
      ['git clean -fdx', 'destroy'],
      ['git branch -D feature', 'destroy'],
      ['git push origin --delete old', 'push'],
      ['npm publish --access public', 'publish'],
      ['pnpm -r publish', 'publish'],
      ['npx vercel --prod', 'publish'],
      ['npx wrangler deploy', 'publish'],
      ['eas submit -p ios', 'publish'],
      ['terraform apply -auto-approve', 'publish'],
      ['psql -c "DROP TABLE users"', 'database'],
      ['sqlite3 app.db "DELETE FROM sessions"', 'database'],
      ['sqlite3 app.db "DELETE FROM sessions WHERE at < 5"', null],
      ['git status && git diff', null],
      ['npm run build', null],
      ['echo pushing later', null],
      ['git log --oneline | head', null],
      // The same commands, dressed up.
      ['sudo git push', 'push'],
      ['sudo -u deploy git push', 'push'],
      ['(git push)', 'push'],
      ['if [ -f x ]; then git push; fi', 'push'],
      ['bash -c "git push"', 'push'],
      ['bash -lc "cd x && git push origin main"', 'push'],
      ['env X=1 git push', 'push'],
      ['/usr/bin/git push', 'push'],
      ['git.exe push', 'push'],
      ['timeout 60 git push', 'push'],
      ['timeout -k 5 60s git push', 'push'],
      ['true & git push', 'push'],
      ['echo $(git push)', 'push'],
      ['find . -name "*.log" -delete', 'destroy'],
      ['find . -exec /bin/rm {} +', 'destroy'],
      ['find . -name "*.ts" | xargs grep -n push', null],
      ['npx npm publish', 'publish'],
      ['npx -y vercel --prod', 'publish'],
      ['rm -rf /tmp/../home/me/work', 'destroy'],
      ['rm -rf /tmp/scratch', null],
      ['npm test 2>&1 | tail -5', null],
      ['echo hi &> push.log', null],
      ['cat docs/git/push.md', null],
      [`git ${'-C '.repeat(4000)}status`, null],
      [`timeout ${'-s '.repeat(4000)}x`, null]
    ]
    for (const [cmd, want] of cases) expect([cmd, riskOf(cmd, on)]).toEqual([cmd, want])
    expect(riskOf('git push', { ...on, push: false })).toBeNull()
  })
})

describe('usage meter', () => {
  it('reads Claude Code status lines and Codex session logs', async () => {
    const { fromStatusLine, lastCodexLimits, worst } = await import('../src/main/hub/usage')
    const soon = Math.floor(Date.now() / 1000) + 3600
    const sl = fromStatusLine({ rate_limits: { five_hour: { used_percentage: 23.5, resets_at: soon }, seven_day: { used_percentage: 61, resets_at: soon + 86400 } }, cost: { total_cost_usd: 1.25 } })
    expect(sl).toEqual({ windows: { fiveHour: { usedPct: 23.5, resetsAt: soon * 1000 }, week: { usedPct: 61, resetsAt: (soon + 86400) * 1000 } }, cost: 1.25 })
    expect(worst(sl.windows!)).toEqual({ pct: 61, window: 'week', resetsAt: (soon + 86400) * 1000 })
    // An API-key session: no plan windows, just cost. A window whose reset passed is dropped.
    expect(fromStatusLine({ cost: { total_cost_usd: 0.3 } })).toEqual({ windows: null, cost: 0.3 })
    expect(fromStatusLine({ rate_limits: { five_hour: { used_percentage: 99, resets_at: 1000 } } }).windows).toBeNull()

    const log = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 10, window_minutes: 300, resets_at: soon } } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: 12.5, window_minutes: 300, resets_at: soon }, secondary: { used_percent: 4, window_minutes: 10080, resets_at: soon + 9 } } } }),
      '{"cut off'
    ].join('\n')
    expect(lastCodexLimits(log)).toEqual({ fiveHour: { usedPct: 12.5, resetsAt: soon * 1000 }, week: { usedPct: 4, resetsAt: (soon + 9) * 1000 } })
  })
})

describe('MCP servers by URL, and Claude Code settings per line', () => {
  it('writes each agent its own remote-server config, with keys kept off the command line for Codex', async () => {
    const { mcpLaunch } = await import('../src/main/hub/mcp')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mcp-'))
    const tools = [{ name: 'exa', command: '', args: [], url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': 'k1' } }]
    const base = { wsl: false, sessionId: 's1', cli: '/x/sb.mjs', env: {}, dir, tools, node: '/usr/bin/node' }

    const claude = mcpLaunch({ ...base, style: 'claude', claude: { hookSeconds: 630 } })
    const cfg = JSON.parse(fs.readFileSync(claude.args[1]!, 'utf8'))
    expect(cfg.mcpServers.exa).toEqual({ type: 'http', url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': 'k1' } })
    expect(claude.args[2]).toBe('--settings')
    const settings = JSON.parse(fs.readFileSync(claude.args[3]!, 'utf8'))
    expect(settings.statusLine).toEqual({ type: 'command', command: '"/usr/bin/node" "/x/sb.mjs" statusline', padding: 0 })
    expect(settings.hooks.PreToolUse).toEqual([{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: '"/usr/bin/node" "/x/sb.mjs" approve-hook 630', timeout: 630 }] }])

    const codex = mcpLaunch({ ...base, style: 'codex' })
    expect(codex.args.join(' ')).toContain("mcp_servers.exa.url='https://mcp.exa.ai/mcp'")
    expect(codex.args.join(' ')).toContain("mcp_servers.exa.env_http_headers={x-api-key='SB_MCP_EXA_H0'}")
    expect(codex.args.join(' ')).not.toContain('k1')
    expect(codex.env).toEqual({ SB_MCP_EXA_H0: 'k1' })

    const oc = JSON.parse(mcpLaunch({ ...base, style: 'opencode' }).env.OPENCODE_CONFIG_CONTENT!)
    expect(oc.mcp.exa).toEqual({ type: 'remote', url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': 'k1' }, enabled: true })
    const oc2 = JSON.parse(mcpLaunch({ ...base, style: 'opencode', major: 2 }).env.OPENCODE_CONFIG_CONTENT!)
    expect(oc2.mcp.servers.exa).toEqual({ type: 'remote', url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': 'k1' }, oauth: false, disabled: false })

    const gemHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-gem-'))
    const gemLaunch = mcpLaunch({ ...base, style: 'gemini', gemini: { home: gemHome, cwd: '/w' } })
    const gem = JSON.parse(fs.readFileSync(path.join(gemHome, '.gemini', 'extensions', `switchboard-${base.sessionId.toLowerCase()}`, 'gemini-extension.json'), 'utf8'))
    expect(gem.mcpServers.exa).toEqual({ httpUrl: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': '${SB_MCP_EXA_H0}' } })
    expect(gemLaunch.env.SB_MCP_EXA_H0).toBe('k1')
  })

  it('only gives Research lines the servers that are on and have their key', async () => {
    const { researchServers } = await import('../src/main/hub/research')
    const names = (r: Parameters<typeof researchServers>[0]): string[] => researchServers(r).map((x) => x.name)
    expect(names({ servers: {}, keys: {} })).toEqual(['context7', 'deepwiki', 'exa', 'firecrawl'])
    const keyed = researchServers({ servers: { arxiv: true, firecrawl: false }, keys: { tavily: 't', exa: 'e' } })
    expect(keyed.map((x) => x.name)).toEqual(['context7', 'deepwiki', 'exa', 'arxiv', 'tavily'])
    expect(keyed.find((x) => x.name === 'tavily')).toMatchObject({ url: 'https://mcp.tavily.com/mcp/', headers: { Authorization: 'Bearer t' } })
    expect(keyed.find((x) => x.name === 'exa')).toMatchObject({ headers: { 'x-api-key': 'e' } })
    expect(keyed.find((x) => x.name === 'arxiv')).toMatchObject({ command: 'uvx', args: ['--from', 'arxiv-mcp-server[pdf]', 'arxiv-mcp-server'] })
  })
})

describe('profiles keep their own agent folders', () => {
  it('reads personal folders from agents.yaml', () => {
    const oc = agents.find((a) => a.id === 'opencode')!
    expect(oc.personal).toEqual({ XDG_DATA_HOME: 'data', XDG_STATE_HOME: 'state', XDG_CACHE_HOME: 'cache', OPENCODE_CONFIG_DIR: 'config' })
    expect(agents.find((a) => a.id === 'gemini')!.configEnv).toBe('GEMINI_CLI_HOME')
    expect(agents.find((a) => a.id === 'kimi')!.configEnv).toBe('KIMI_SHARE_DIR')
    const bad = parseCatalog('- id: x\n  command: x\n  personal: { GOOD: a/b, "BAD NAME": c, ESCAPE: ../up }\n').agents[0]!
    expect(bad.personal).toEqual({ GOOD: 'a/b' })
  })
})

describe('deleting chats on this computer', () => {
  it('removes old Claude Code chats with their folders, never memory or chats in use', async () => {
    const { deleteChats, measureChats, cachePaths, clear } = await import('../src/main/hub/storage')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-claude-'))
    const p = path.join(dir, 'projects', '-home-me-app')
    const old = (Date.now() - 40 * 86_400_000) / 1000
    const put = (f: string, text = 'x', mtime?: number): void => {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, text)
      if (mtime) fs.utimesSync(f, mtime, mtime)
    }
    put(path.join(p, 'aaaa.jsonl'), 'old chat', old)
    put(path.join(p, 'aaaa', 'subagents', 'agent-1.jsonl'))
    put(path.join(dir, 'file-history', 'aaaa', 'v1'))
    put(path.join(p, 'bbbb.jsonl'), 'new chat')
    put(path.join(p, 'cccc.jsonl'), 'old but open in a line', old)
    put(path.join(p, 'memory', 'MEMORY.md'), 'keep me')
    put(path.join(dir, 'history.jsonl'), 'prompts')
    put(path.join(dir, 'debug', 'log.txt'), 'debug')
    put(path.join(dir, 'settings.json'), '{}')
    const f = { agent: 'claude' as const, where: 'local' as const, dir }
    expect((await measureChats(f)).count).toBe(3)

    const r = await deleteChats(f, 30, new Set(['cccc']))
    expect(r).toMatchObject({ count: 1, kept: 1 })
    expect(fs.existsSync(path.join(p, 'aaaa.jsonl'))).toBe(false)
    expect(fs.existsSync(path.join(p, 'aaaa'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'file-history', 'aaaa'))).toBe(false)
    expect(fs.existsSync(path.join(p, 'bbbb.jsonl'))).toBe(true)
    expect(fs.existsSync(path.join(p, 'cccc.jsonl'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'history.jsonl'))).toBe(true)

    // "All of them": the prompt history goes too; chats written minutes ago and memory stay.
    const all = await deleteChats(f, 0, new Set())
    expect(all).toMatchObject({ count: 1, kept: 1 })
    expect(fs.existsSync(path.join(dir, 'history.jsonl'))).toBe(false)
    expect(fs.existsSync(path.join(p, 'bbbb.jsonl'))).toBe(true)
    expect(fs.readFileSync(path.join(p, 'memory', 'MEMORY.md'), 'utf8')).toBe('keep me')

    // Caches: only the folders Claude Code documents as safe; settings stay.
    expect(await clear(cachePaths(f))).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(dir, 'debug'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'settings.json'))).toBe(true)
    expect(cachePaths({ agent: 'codex', where: 'local', dir })).toEqual([])
  })

  it('turns telemetry off through agents.yaml', () => {
    expect(agents.find((a) => a.id === 'codex')!.quietArgs).toEqual(['-c', 'analytics.enabled=false', '-c', 'feedback.enabled=false'])
    expect(agents.find((a) => a.id === 'opencode')!.quiet).toEqual({ OPENCODE_DISABLE_SHARE: '1' })
    expect(agents.find((a) => a.id === 'kimi')!.quiet).toEqual({ KIMI_DISABLE_TELEMETRY: '1' })
    expect(agents.find((a) => a.id === 'claude')!.quiet).toEqual({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_FEEDBACK_COMMAND: '1', CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' })
  })
})

describe('deleting Codex chats', () => {
  it('goes through the agent’s own command, one chat id at a time', async () => {
    const { deleteChats, measureChats } = await import('../src/main/hub/storage')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-codex-'))
    const day = path.join(dir, 'sessions', '2026', '01', '02')
    fs.mkdirSync(day, { recursive: true })
    const old = (Date.now() - 100 * 86_400_000) / 1000
    const ids = ['01a22489-6870-78d3-8d98-893d56394a45', '11111111-2222-3333-4444-555555555555']
    for (const id of ids) {
      const f = path.join(day, `rollout-2026-01-02T10-00-00-${id}.jsonl`)
      fs.writeFileSync(f, '{}\n')
      fs.utimesSync(f, old, old)
    }
    const f = { agent: 'codex' as const, where: 'local' as const, dir }
    expect((await measureChats(f)).count).toBe(2)
    const asked: string[] = []
    const r = await deleteChats(f, 30, new Set(), { remove: async (id) => (asked.push(id), id === ids[0]) })
    expect(asked.sort()).toEqual([...ids].sort())
    expect(r).toMatchObject({ count: 1, failed: 1 })
  })
})

describe('files and links in a line’s output', () => {
  it('finds links and paths, cleaned of what agents wrap them in', async () => {
    const { candidatesIn, scanOutput } = await import('../src/shared/openables')
    const texts = (l: string): string[] => candidatesIn(l).map((c) => c.text)
    expect(texts('Screenshots are in ~/.agents/validate/switchboard/2026-11-30/, and the report at `reports/2026-11-30-mcp.md`.')).toEqual([
      '~/.agents/validate/switchboard/2026-11-30/',
      'reports/2026-11-30-mcp.md'
    ])
    expect(texts('See [the docs](https://code.claude.com/docs/en/hooks). Fixed src/main/hub/hub.ts:1203:5, see (https://example.com/a_(b)).')).toEqual([
      'https://code.claude.com/docs/en/hooks',
      'src/main/hub/hub.ts',
      'https://example.com/a_(b)'
    ])
    expect(texts('Saved "My Report.pdf" and C:\\Users\\me\\Pictures\\shot.png')).toEqual(['My Report.pdf', 'C:\\Users\\me\\Pictures\\shot.png'])
    // Prose, versions, slashes and comments aren't paths.
    expect(texts('and/or v1.2.3 e.g. // note /ws 3/4 done.')).toEqual([])
    // Box-drawing around a TUI's text.
    expect(texts('│ Wrote ./out/chart.svg │')).toEqual(['./out/chart.svg'])
    const all = scanOutput(['open https://a.dev/x', 'see ./a.png', 'again https://a.dev/x'])
    expect(all.map((c) => c.text)).toEqual(['https://a.dev/x', './a.png'])
  })

  it('keeps only paths that exist, resolved against the line’s folder and home', async () => {
    const { scanOutput } = await import('../src/shared/openables')
    const { toOpenables, resolvePath, serveAs } = await import('../src/main/hub/openables')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-home-'))
    const cwd = path.join(home, 'app')
    fs.mkdirSync(path.join(cwd, 'reports'), { recursive: true })
    fs.writeFileSync(path.join(cwd, 'reports', 'r.md'), '# r')
    fs.writeFileSync(path.join(home, 'shot.png'), 'png')
    const v = { side: 'local' as const, cwds: [cwd], home, toHub: (p: string) => p }
    const items = await toOpenables(scanOutput(['wrote reports/r.md and ~/shot.png, see reports/ and missing.pdf', 'https://x.dev']), v)
    expect(items.map((x) => [x.kind, x.name])).toEqual([
      ['link', 'x.dev'],
      ['doc', 'r.md'],
      ['image', 'shot.png'],
      ['folder', 'reports']
    ])
    // A relative path next to a folder the agent named, though the line started somewhere else.
    fs.mkdirSync(path.join(home, 'work', 'out'), { recursive: true })
    fs.writeFileSync(path.join(home, 'work', 'out', 'chart.png'), 'png')
    const near = await toOpenables(scanOutput([`saved in ${path.join(home, 'work', 'out')}/`, 'see out/chart.png']), v)
    expect(near.map((x) => x.name)).toEqual(['chart.png', 'out'])
    // WSL lines: Linux paths become paths this process can read.
    const wsl = { side: 'wsl' as const, cwds: ['/home/me/app'], home: '/home/me', toHub: (p: string) => `\\\\wsl.localhost\\Ubuntu${p.replace(/\//g, '\\')}` }
    expect(resolvePath('~/x.png', wsl)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\x.png')
    expect(resolvePath('../y.md', wsl)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\y.md')
    // Pages and SVGs never render as Switchboard; binaries download.
    expect(serveAs('/a/report.html')).toEqual({ type: 'text/plain; charset=utf-8', inline: true })
    expect(serveAs('/a/x.svg').inline).toBe(true)
    expect(serveAs('/a/setup.exe')).toEqual({ type: 'application/octet-stream', inline: false })
  })
})

describe('web push', () => {
  // What the phone does with a message: RFC 8291 decryption with its own keys.
  const decrypt = (msg: Buffer, ua: import('node:crypto').ECDH, auth: Buffer): string => {
    const crypto = require('node:crypto') as typeof import('node:crypto')
    const salt = msg.subarray(0, 16)
    const idlen = msg[20]!
    const asPub = msg.subarray(21, 21 + idlen)
    const body = msg.subarray(21 + idlen)
    const secret = ua.computeSecret(asPub)
    const h = (s: Buffer, k: Buffer, i: Buffer, n: number): Buffer => Buffer.from(crypto.hkdfSync('sha256', k, s, i, n))
    const ikm = h(auth, secret, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32)
    const key = h(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
    const nonce = h(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12)
    const d = crypto.createDecipheriv('aes-128-gcm', key, nonce)
    d.setAuthTag(body.subarray(body.length - 16))
    const plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()])
    expect(plain.at(-1)).toBe(2) // last-record delimiter
    return plain.subarray(0, -1).toString()
  }

  it('encrypts so only the subscribed phone can read it, and signs as Apple requires', async () => {
    const crypto = await import('node:crypto')
    const { encrypt, newVapid, vapidHeader } = await import('../src/main/hub/push')
    const ua = crypto.createECDH('prime256v1')
    ua.generateKeys()
    const auth = crypto.randomBytes(16)
    const msg = encrypt(Buffer.from('{"title":"@claude needs you"}'), ua.getPublicKey().toString('base64url'), auth.toString('base64url'))
    expect(msg.readUInt32BE(16)).toBe(4096)
    expect(decrypt(msg, ua, auth)).toBe('{"title":"@claude needs you"}')

    const v = newVapid()
    const now = Date.now()
    const header = vapidHeader('https://web.push.apple.com/QOp…', v, 'https://example.org', now)
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!
    expect(k).toBe(v.publicKey)
    const [h, c, sig] = jwt!.split('.')
    const claims = JSON.parse(Buffer.from(c!, 'base64url').toString())
    expect(claims).toMatchObject({ aud: 'https://web.push.apple.com', sub: 'https://example.org' })
    expect(claims.exp - Math.floor(now / 1000)).toBeLessThanOrEqual(24 * 3600)
    const pub = Buffer.from(v.publicKey, 'base64url')
    const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' })
    expect(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url'))).toBe(true)
  })

  it('keeps subscriptions per person and drops ones the push service has forgotten', async () => {
    const crypto = await import('node:crypto')
    const { Push } = await import('../src/main/hub/push')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-push-'))
    const sent: string[] = []
    const push = new Push(dir, 'https://example.org', async (url) => (sent.push(url), { status: url.includes('gone') ? 410 : 201 }))
    const keys = (): { p256dh: string; auth: string } => {
      const e = crypto.createECDH('prime256v1')
      e.generateKeys()
      return { p256dh: e.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
    }
    push.add('ada', 'iPhone', { endpoint: 'https://web.push.apple.com/a', ...keys() })
    push.add('ada', 'Old phone', { endpoint: 'https://push.example/gone', ...keys() })
    push.add('bob', 'Pixel', { endpoint: 'https://fcm.googleapis.com/b', ...keys() })
    expect(() => push.add('ada', 'x', { endpoint: 'http://insecure/x', ...keys() })).toThrow(/https/)
    expect(await push.send('ada', { title: 'Hi', body: '' })).toBe(1)
    expect(sent.sort()).toEqual(['https://push.example/gone', 'https://web.push.apple.com/a'])
    expect(push.list('ada').map((s) => s.device)).toEqual(['iPhone'])
    // Keys survive a restart, so phones stay subscribed.
    expect(new Push(dir, 'https://example.org').publicKey).toBe(push.publicKey)
  })
})

describe('pairing with a PIN', () => {
  it('lets only your own Tailscale account try', () => {
    expect(pairRefusal({ kind: 'local' }, undefined)).toBeNull()
    expect(pairRefusal({ kind: 'tailnet', login: 'Me@Example.com' }, 'me@example.com')).toBeNull()
    expect(pairRefusal({ kind: 'tailnet', login: 'other@example.com' }, 'me@example.com')).toMatch(/another Tailscale account/)
    expect(pairRefusal({ kind: 'tailnet' }, 'me@example.com')).toMatch(/signed in to Tailscale with your account/)
    expect(pairRefusal({ kind: 'tailnet', login: 'me@example.com' }, undefined)).toMatch(/can’t see who you are/)
  })

  it('asks only machines on the tailnet', () => {
    const self = 'desk.tail1234.ts.net'
    expect(onTailnet('https://mac.tail1234.ts.net:7999', self)?.host).toBe('mac.tail1234.ts.net:7999')
    expect(onTailnet('http://100.64.0.7:47317', self)).not.toBeNull()
    expect(onTailnet('https://mac.othernet.ts.net', self)).toBeNull()
    expect(onTailnet('https://tail1234.ts.net.evil.com', self)).toBeNull()
    expect(onTailnet('https://user:pw@mac.tail1234.ts.net', self)).toBeNull()
    expect(onTailnet('http://100.200.1.1', self)).toBeNull()
    expect(onTailnet('http://10.0.0.5', self)).toBeNull()
    expect(onTailnet('file:///etc/passwd', self)).toBeNull()
  })
})

describe('chat history per profile', () => {
  it("shows the managing profile the computer's own agent folders, and anyone else only their own", async () => {
    const { Chats } = await import('../src/main/hub/chats')
    const chats = new Chats(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-chats-')))
    const home = os.homedir()
    const owner = (await chats.roots([], true)).filter((r) => r.where === 'local').map((r) => r.dir)
    expect(owner).toEqual([path.join(home, '.claude'), path.join(home, '.codex'), path.join(home, '.local', 'share', 'opencode')])

    const sam = (await chats.roots([], false, '.switchboard/people/samsamsams')).filter((r) => r.where === 'local').map((r) => r.dir)
    const own = path.join(home, '.switchboard', 'people', 'samsamsams')
    expect(sam).toEqual([path.join(own, 'claude'), path.join(own, 'codex'), path.join(own, 'opencode', 'data', 'opencode')])
    // Nothing of the owner's (or anyone else's) folders.
    for (const d of sam) expect(d.startsWith(own)).toBe(true)
  })
})

describe('one-time pairing links', () => {
  it('work once, inside their time, and only a few stay open', () => {
    let t = 1000
    const inv = new Invites(60_000, () => t)
    const a = inv.create()
    expect(a).toMatch(/^[\w-]{24}$/)
    expect(inv.use(a)).toBe(true)
    expect(inv.use(a)).toBe(false)
    const late = inv.create()
    t += 60_000
    expect(inv.use(late)).toBe(false)
    const codes = Array.from({ length: 7 }, () => inv.create())
    expect(codes.filter((c) => inv.use(c))).toEqual(codes.slice(2))
    expect(inv.use(undefined)).toBe(false)
    expect(inv.use('')).toBe(false)
    expect(inv.minutes).toBe(1)
    const open = inv.create()
    inv.clear()
    expect(inv.use(open)).toBe(false)
  })
})

describe('default model, model limits and model ranking', () => {
  const claude = agents.find((a) => a.id === 'claude')!
  const models = parseModels(fs.readFileSync(path.join(__dirname, '../resources/models.yaml'), 'utf8'))

  it('starts Claude Code lines on Opus 5.5 at high effort unless the line picks its own', () => {
    expect(claude.defaults).toEqual({ model: 'claude-opus-5-5', effort: 'high' })
    expect(defaultChoiceArgs(claude, [])).toEqual(['--model', 'claude-opus-5-5', '--effort', 'high'])
    expect(defaultChoiceArgs(claude, ['--model', 'sonnet'])).toEqual(['--effort', 'high'])
    expect(defaultChoiceArgs(claude, ['--effort=max'])).toEqual(['--model', 'claude-opus-5-5'])
    // A WSL line's arguments live inside its bash script.
    expect(defaultChoiceArgs(claude, ['-lic', 'cd x; claude --model fable --effort low'])).toEqual([])
    // Agents without defaults keep their own.
    expect(defaultChoiceArgs(agents.find((a) => a.id === 'codex'), [])).toEqual([])
  })

  it('reads the benchmark table', () => {
    expect(models.length).toBeGreaterThanOrEqual(7)
    expect(models.find((m) => m.id === 'claude-opus-5-5')).toMatchObject({ family: 'opus', agent: 'claude' })
    expect(familyOf('GPT-6.2 Astra')).toBe('astra')
  })

  it('tells one model running out from the whole plan', () => {
    expect(limitedFamily("You've hit your Fable limit · resets 6pm", models, 'claude')).toBe('fable')
    expect(limitedFamily('Opus 5.5 weekly limit reached', models, 'claude')).toBe('opus')
    expect(limitedFamily("You've hit your usage limit · /model sonnet to keep going", models, 'claude')).toBeNull()
    expect(limitedFamily("You've hit your weekly limit", models, 'claude')).toBeNull()
    // The new limit pattern still catches both.
    expect(matchLimit(["You've hit your Fable limit · resets 6pm"], claude.limits)).toBeTruthy()
    expect(matchLimit(["You've hit your session limit"], claude.limits)).toBeTruthy()
  })

  it('warns from the text only at 90% and up', () => {
    expect(matchLimit(["You've used 81% of your weekly limit"], claude.warn)).toBeNull()
    expect(matchLimit(["You've used 92% of your weekly limit"], claude.warn)).toBeTruthy()
  })

  it('picks the next model by task, skipping the ones that are out', () => {
    expect(nextModel(models, 'claude', 'coding', new Set(['claude-fable-5-2']))?.id).toBe('claude-opus-5-5')
    expect(nextModel(models, 'claude', 'coding', new Set(['claude-fable-5-2', 'claude-opus-5-5']))?.id).toBe('claude-sonnet-5-5')
    expect(nextModel(models, 'claude', 'coding', new Set(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']))).toBeUndefined()
    // Codex models have no known --model id: they only rank agents.
    expect(nextModel(models, 'codex', 'coding', new Set())).toBeUndefined()
    expect(agentScore(models, 'claude', 'coding', 'claude-opus-5-5[1m]')).toBe(88.1)
    expect(agentScore(models, 'opencode', 'coding')).toBeUndefined()
  })

  it('guesses the task from a line’s title', () => {
    expect(taskOf('Fix the login bug')).toBe('coding')
    expect(taskOf('Security review of payments')).toBe('reasoning')
    expect(taskOf('Deploy the worker')).toBe('agentic')
  })

  it('finds the model a line is pinned to', () => {
    expect(pinnedModel(['--model', 'claude-fable-5-2'], claude.model)).toBe('claude-fable-5-2')
    expect(pinnedModel(['-lic', "claude --model 'opus'"], claude.model)).toBe('opus')
    expect(pinnedModel([], claude.model)).toBeUndefined()
  })

  it('reads the model from Claude Code’s status line', async () => {
    const { fromStatusLine } = await import('../src/main/hub/usage')
    expect(fromStatusLine({ model: { id: 'claude-opus-5-5' } }).model).toBe('claude-opus-5-5')
    expect(fromStatusLine({ model: { id: 'bad id; rm' } }).model).toBeUndefined()
  })
})

describe('what counts as using a line', () => {
  it('counts typing, not what the terminal answers by itself', () => {
    expect(typedByPerson('hello')).toBe(true)
    expect(typedByPerson('\r')).toBe(true)
    expect(typedByPerson('\x1b[A')).toBe(true)
    expect(typedByPerson('\x1b[I')).toBe(false)
    expect(typedByPerson('\x1b[O')).toBe(false)
    expect(typedByPerson('\x1b[12;40R')).toBe(false)
    expect(typedByPerson('\x1b[?1;2c')).toBe(false)
    expect(typedByPerson('\x1b[<64;10;5M\x1b[<65;10;5M')).toBe(false)
    expect(typedByPerson('\x1b]11;rgb:0000/0000/0000\x07')).toBe(false)
  })
})
