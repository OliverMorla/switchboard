// A scripted stand-in for an agent CLI, used only inside the capture sandbox. It draws its screen the
// way that agent does, plays a scene from scenes.mjs and answers prompts with the scene's replies.
// No model is called. Claude scenes also write a transcript in Claude Code's format, so the phone's
// chat view and the history panel read them like any other chat.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { SCENES } from './scenes.mjs'

const [kind, ...argv] = process.argv.slice(2)
const HOME = process.env.HOME, DARK = process.env.DEMO_THEME !== 'light'
const VERSION = { claude: '2.1.346 (Claude Code)', codex: 'codex-cli 0.160.0', opencode: '2.3.1', gemini: '0.74.0' }
if (argv.includes('--version') || argv[0] === '-v') { console.log(VERSION[kind]); process.exit(0) }
if (['auth', 'login', 'status'].includes(argv[0])) { console.log('Signed in'); process.exit(0) }
const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined)

// ── Colours ──────────────────────────────────────────────────────────────────
const sgr = (a, b) => (s) => `\x1b[${a}m${s}\x1b[${b}m`
const dim = sgr('90', 39), bold = sgr(1, 22), inv = sgr(7, 27), green = sgr(32, 39), red = sgr(31, 39), blue = sgr(34, 39), cyan = sgr(36, 39), mag = sgr(35, 39), yellow = sgr(33, 39)
const clay = sgr(DARK ? '38;2;232;135;93' : '38;2;178;78;38', 39)
const band = (s) => `\x1b[48;2;${DARK ? '38;38;38' : '240;240;240'}m${s}\x1b[49m`
const add = (s) => `\x1b[48;2;${DARK ? '16;44;27' : '220;247;228'}m${s}\x1b[49m`, del = (s) => `\x1b[48;2;${DARK ? '58;22;22' : '253;228;228'}m${s}\x1b[49m`
const bare = (s) => s.replace(/\x1b\[[\d;]*m/g, '')
const len = (s) => [...bare(s)].length
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - len(s)))
const md = (s) => s.replace(/`([^`]+)`/g, (_, x) => blue(x)).replace(/\*\*([^*]+)\*\*/g, (_, x) => bold(x))
const cols = () => process.stdout.columns || 92
/** Word wrap that keeps colours and hangs later lines under the first. */
function wrap(s, first = '', rest = first) {
  const out = []
  for (const para of s.split('\n')) {
    const w = cols() - 2; const item = /^(- |\d\. )/.exec(para); let line = out.length ? rest : first; const hang = rest + (item ? ' '.repeat(item[0].length) : '')
    for (const word of para.split(' ')) { if (len(line) + len(word) > w) { out.push(line.trimEnd()); line = hang } line += word + ' ' }
    out.push(line.trimEnd())
  }
  return out
}
const cut = (s, n) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s)

// ── How each agent draws things ──────────────────────────────────────────────
const cwd = process.cwd().replace(HOME, '~')
const diff = (b, lead) => b.diff.map(([m, n, t]) => { const row = pad(`${lead}${dim(String(n).padStart(3))} ${m === ' ' ? ' ' : m} ${cut(t, cols() - lead.length - 8)}`, cols() - 2); return m === '+' ? lead + add(row.slice(lead.length)) : m === '-' ? lead + del(row.slice(lead.length)) : row })
const SKIN = {
  claude: {
    model: 'Opus 5.5', placeholder: '', spinner: ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'],
    head: () => ['', ` ${clay('✻')} ${bold('Claude Code')} ${dim('v2.1.346')}`, `   ${dim('Opus 5.5 with high effort')}`, `   ${dim(cwd)}`, ''],
    you: (t) => [...wrap(t, '❯ ', '  ').map((l) => band(pad(l, cols()))), ''],
    say: (t) => [...wrap(md(t), '⏺ ', '  '), ''],
    read: (b) => [`⏺ ${bold('Read')}(${b.file})`, `  ⎿  ${dim(`Read ${b.lines ?? 48} lines`)}`, ''],
    run: (b) => [`${green('⏺')} ${bold('Bash')}(${b.cmd})`, ...b.out.map((l, i) => `  ${i ? ' ' : '⎿'}  ${l}`), ''],
    edit: (b) => { const p = b.diff.filter((d) => d[0] === '+').length, m = b.diff.filter((d) => d[0] === '-').length; return [`${green('⏺')} ${bold(b.add ? 'Write' : 'Update')}(${b.file})`, `  ⎿  Added ${bold(p)} lines${m ? `, removed ${bold(m)}` : ''}`, ...diff(b, '     '), ''] },
    busy: (label, s, f) => ['', `${clay(`${f} ${label}…`)} ${dim(`(${s}s · esc to interrupt)`)}`],
    done: (s) => [dim(`✻ Worked for ${s}s`), ''],
    input: (t) => [dim('─'.repeat(cols())), `❯ ${t}${inv(' ')}`, dim('─'.repeat(cols())), `  ${dim(status)}`, `  ${yellow('⏵⏵ auto mode on')} ${dim('(shift+tab to cycle)')}`]
  },
  codex: {
    model: 'gpt-6.2-sol', placeholder: 'Ask Codex to do anything', spinner: ['•', '◦'],
    head: () => { const w = Math.min(52, cols() - 2), row = (s) => dim('│ ') + pad(s, w - 4) + dim(' │'); return [dim(`╭${'─'.repeat(w - 2)}╮`), row(`${dim('>_')} ${bold('OpenAI Codex')} ${dim('(v0.160.0)')}`), row(''), row(`${dim('model:    ')} gpt-6.2-sol high`), row(`${dim('directory:')} ${cwd}`), dim(`╰${'─'.repeat(w - 2)}╯`), ''] },
    you: (t) => [band(' '.repeat(cols())), ...wrap(t, '› ', '  ').map((l) => band(pad(l, cols()))), band(' '.repeat(cols())), ''],
    say: (t) => [...wrap(md(t).replace(/\x1b\[34m/g, '\x1b[36m'), '• ', '  '), ''],
    read: (b) => [`• ${bold('Explored')}`, `  ${dim('└')} ${cyan('Read')} ${b.file}`, ''],
    run: (b) => [`${green('•')} ${bold('Ran')} ${b.cmd}`, ...b.out.map((l, i) => `  ${dim(i ? ' ' : '└')} ${l}`), ''],
    edit: (b) => { const p = b.diff.filter((d) => d[0] === '+').length, m = b.diff.filter((d) => d[0] === '-').length; return [`${green('•')} ${bold(b.add ? 'Added' : 'Edited')} ${b.file} (${green(`+${p}`)} ${red(`-${m}`)})`, ...diff(b, '   '), ''] },
    busy: (_l, s, f) => ['', `${f} ${bold('Working')} ${dim(`(${s}s • esc to interrupt)`)}`],
    done: (s) => [dim(`─ Worked for ${s}s ${'─'.repeat(Math.max(0, cols() - 18))}`), ''],
    input: (t) => ['', band(' '.repeat(cols())), band(pad(`${bold('›')} ${t ? t + inv(' ') : inv('A') + dim('sk Codex to do anything')}`, cols())), band(' '.repeat(cols())), `  ${dim(`gpt-6.2-sol high · ${cwd}`)}`]
  },
  opencode: {
    model: 'qwen3-coder', placeholder: 'Ask anything', spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
    head: () => ['', `  ${bold('OpenCode')} ${dim('2.3.1')}`, ''],
    you: (t) => [...['', ...wrap(t, '  ', '  '), ''].map((l) => green('┃') + band(pad(l, cols() - 1))), ''],
    say: (t) => [...wrap(md(t), '  ', '  '), ''],
    read: (b) => [`  ${dim('→')} Read ${b.file}`, ''],
    run: (b) => [`  ${dim('$')} ${b.cmd}`, ...b.out.map((l) => `    ${l}`), ''],
    edit: (b) => [`  ${dim('←')} Edit ${b.file}`, ...diff(b, '    '), ''],
    busy: (l, s, f) => ['', `  ${green(f)} ${l}… ${dim(`${s}s  esc interrupt`)}`],
    done: (s) => [`  ${green('▣')} ${dim(`Build · qwen3-coder · ${s}s`)}`, ''],
    input: (t) => [...['', `  ${t ? t + inv(' ') : inv('A') + dim('sk anything')}`, '', `  ${green('Build')}  qwen3-coder ${dim('Local')}`, ''].map((l) => green('┃') + band(pad(l, cols() - 1))), dim(`  ${cwd}`)]
  },
  gemini: {
    model: 'gemini-4-carbon', placeholder: 'Type your message', spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
    head: () => ['', ` ${blue('◆')} ${bold('Gemini CLI')} ${dim('v0.74.0')}`, ''],
    you: (t) => [...wrap(t, ' > ', '   ').map((l) => band(pad(l, cols()))), ''],
    say: (t) => [...wrap(md(t), `${mag('✦')} `, '  '), ''],
    read: (b) => [` ${green('✓')}  ${bold('ReadFile')} ${dim(b.file)}`, ''],
    run: (b) => [` ${green('✓')}  ${bold('Shell')} ${b.cmd}`, ...b.out.map((l) => `    ${l}`), ''],
    edit: (b) => [` ${green('✓')}  ${bold('Edit')} ${b.file}`, ...diff(b, '    '), ''],
    busy: (l, s, f) => ['', ` ${blue(f)} ${l}… ${dim(`(esc to cancel, ${s}s)`)}`],
    done: () => [],
    input: (t) => { const w = cols() - 1; return [dim(`╭${'─'.repeat(w - 2)}╮`), dim('│ ') + pad(`${mag('>')} ${t ? t + inv(' ') : inv('T') + dim('ype your message')}`, w - 4) + dim(' │'), dim(`╰${'─'.repeat(w - 2)}╯`), ` ${dim(`${cwd}   gemini-4-carbon`)}`] }
  }
}
const skin = SKIN[kind]

// ── Screen: history scrolls up, the input box and spinner stay at the bottom ──
const raw = (s) => process.stdout.write(s)
const history = []; let liveRows = 0, live = [], typed = '', working = null, status = '', menu = null
const draw = (b) => (b.raw ? b.raw : b.k === 'head' ? skin.head() : b.k === 'you' ? skin.you(b.text) : b.k === 'say' ? skin.say(b.text) : b.k === 'done' ? skin.done(b.s) : skin[b.k](b))
const erase = () => (liveRows ? `\x1b[${liveRows - 1}A\r\x1b[J` : '')
function liveLines() {
  const out = [...live]
  if (menu) return [...out, ...menu.lines]
  if (working) out.push(...skin.busy(working.label, Math.round((Date.now() - working.at) / 1000) + (working.plus ?? 0), skin.spinner[Math.floor(Date.now() / (skin.spinner.length < 3 ? 600 : 110)) % skin.spinner.length]), '')
  return [...out, ...skin.input(typed.length > 300 ? `${typed.split('\n')[0]} [Pasted text]` : typed)]
}
function paint(before = '') { const l = liveLines(); raw(`\x1b[?2026h\x1b[?25l${erase()}${before}${l.join('\r\n')}\x1b[?2026l`); liveRows = l.length }
function commit(b) { history.push(b); paint(draw(b).map((l) => l + '\r\n').join('')) }
function redraw() { liveRows = 0; raw('\x1b[2J\x1b[3J\x1b[H'); paint(history.flatMap(draw).map((l) => l + '\r\n').join('')) }
process.stdout.on('resize', redraw)
setInterval(() => working && paint(), 110)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── Transcript and usage, in the agents' own formats ─────────────────────────
const branch = (() => { try { return fs.readFileSync('.git/HEAD', 'utf8').trim().split('refs/heads/')[1] ?? 'main' } catch { return 'main' } })()
const id = arg('--session-id') ?? arg('--resume') ?? crypto.randomUUID()
const tdir = path.join(HOME, '.claude/projects', process.cwd().replace(/[^a-z0-9]/gi, '-')); let n = 0
const write = (o) => { if (kind !== 'claude') return; fs.mkdirSync(tdir, { recursive: true }); fs.appendFileSync(path.join(tdir, `${id}.jsonl`), JSON.stringify({ ...o, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), isSidechain: false, gitBranch: branch, version: '2.1.346' }) + '\n') }
function record(b) {
  const says = (c) => write({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [c] } })
  if (b.k === 'you') return write({ type: 'user', message: { role: 'user', content: b.text } })
  if (b.k === 'say') return says({ type: 'text', text: b.text })
  const t = `toolu_${++n}`, use = { read: ['Read', { file_path: path.resolve(b.file ?? '') }], run: ['Bash', { command: b.cmd }], edit: [b.add ? 'Write' : 'Edit', { file_path: path.resolve(b.file ?? '') }] }[b.k]
  if (!use) return
  says({ type: 'tool_use', id: t, name: use[0], input: use[1] })
  write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: t, content: (b.out ?? ['ok']).map(bare).join('\n') }] }, ...(b.k === 'edit' && { toolUseResult: { structuredPatch: [{ lines: b.diff.map(([m, , x]) => m + x) }] } }) })
}
function usage(u = scene.usage) {
  if (!u) return
  const now = Date.now() / 1000
  if (kind === 'claude') {
    status = `Opus 5.5 · context ${u.context ?? 24}% · 5h ${u.five}% · week ${u.week}%`
    try { const cfg = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8')); spawnSync('/bin/sh', ['-c', cfg.statusLine.command], { input: JSON.stringify({ session_id: id, transcript_path: path.join(tdir, `${id}.jsonl`), model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, context_window: { used_percentage: u.context ?? 24 }, rate_limits: { five_hour: { used_percentage: u.five, resets_at: now + 7900 }, seven_day: { used_percentage: u.week, resets_at: now + 290000 } } }), timeout: 5000 }) } catch {}
  } else if (kind === 'codex') {
    const d = new Date(), dir = path.join(HOME, '.codex/sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `rollout-${id}.jsonl`), [{ type: 'session_meta', payload: { id, cwd: process.cwd(), timestamp: d.toISOString(), git: { branch } } }, { type: 'event_msg', payload: { type: 'user_message', message: scene.title ?? 'Chat' } }, { type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: u.five, window_minutes: 300, resets_at: now + 9100 }, secondary: { used_percent: u.week, window_minutes: 10080, resets_at: now + 330000 } } } }].map((x) => JSON.stringify({ timestamp: d.toISOString(), ...x })).join('\n') + '\n')
  }
}

// ── Playing a scene ──────────────────────────────────────────────────────────
const title = (t) => t && raw(`\x1b]0;${kind === 'claude' ? '✳ ' : ''}${t}\x07`)
async function speak(text) {
  const words = text.split(/(?<=\s)/)
  for (let i = 2; i < words.length; i += 2) { live = skin.say(words.slice(0, i).join('')); paint(); await sleep(38) }
  live = []
}
async function play(steps, label = 'Working') {
  working = { at: Date.now(), label }; paint()
  for (const s of steps) {
    if (s.k === 'wait') { if (s.label) working.label = s.label; await sleep(s.ms); continue }
    if (s.k === 'page') { fs.writeFileSync(path.join(HOME, '.page'), String(s.v)); continue }
    if (s.k === 'title') { title(s.text); continue }
    if (s.k === 'usage') { usage(s); continue }
    if (s.k === 'menu') { working = null; await ask(s); working = { at: Date.now(), label }; continue }
    if (s.k === 'stop') { working = null; commit({ raw: [`  ⎿  ${red(s.text)}`, ''] }); return }
    if (s.k === 'say') await speak(s.text)
    else await sleep(s.ms ?? 700)
    record(s); commit(s)
  }
  const took = Math.max(1, Math.round((Date.now() - working.at) / 1000)); working = null
  commit({ k: 'done', s: took }); usage()
}
function ask(s) {
  return new Promise((resolve) => {
    const rule = dim('─'.repeat(cols()))
    menu = { lines: [rule, ` ${bold(s.kind ?? 'Bash command')}`, '', `   ${s.cmd}`, `   ${dim(s.why)}`, '', ' Do you want to proceed?', ` ${blue('❯ 1. Yes')}`, `   2. Yes, and don’t ask again for ${s.name}`, '   3. No, and tell Claude what to do differently (esc)', '', dim(' Esc to cancel · Tab to amend')], pick: (k) => { menu = null; resolve(k) } }
    paint()
  })
}
let chain = Promise.resolve()
const scene = SCENES[(() => { try { const f = path.join(HOME, '.next-scene'), s = fs.readFileSync(f, 'utf8').trim(); fs.writeFileSync(f, ''); return s } catch { return '' } })()] ?? SCENES[`${kind}-new`] ?? { on: [] }
function receive(text) {
  const steps = scene.on?.find(([re]) => re.test(text))
  // Agents fold a long paste away; what was asked stays readable.
  const ask = text.split('\n')[0], shown = text.length > 400 ? `${ask}\n[Pasted text, ${text.split('\n').length} lines]` : text
  record({ k: 'you', text }); commit({ k: 'you', text: shown })
  if (steps?.[3]) title(steps[3])
  return play(steps?.[1] ?? [{ k: 'wait', ms: 900 }, { k: 'say', text: 'Done. Tell me what to look at next.' }], steps?.[2])
}

// The app shows what each group of lines really uses. Hold about what the real CLIs do (Claude Code and
// Codex measured on Linux: 220–280 MB and 140 MB), so the figures it measures are believable ones.
const weight = Buffer.alloc({ claude: 190, codex: 95, opencode: 100, gemini: 100 }[kind] * 2 ** 20, 1)
setInterval(() => weight[0]++, 1e6)

raw('\x1b[?2004h'); history.push({ k: 'head' })
for (const b of scene.seed ?? []) { history.push(b); record(b) }
redraw(); title(scene.title); usage(); paint()
if (scene.play) chain = chain.then(async () => { do await play(scene.play, scene.label); while (scene.loop) })
if (scene.ask) chain = chain.then(() => play([scene.ask, ...(scene.then ?? [])]))

process.stdin.setRawMode?.(true)
let buf = '', paste = null
process.stdin.on('data', (d) => {
  let s = d.toString()
  if (menu) { const k = /[1-3]/.exec(s)?.[0] ?? (s === '\r' ? '1' : null); if (k) menu.pick(k); return }
  while (s) {
    if (paste !== null) { const e = s.indexOf('\x1b[201~'); if (e < 0) { paste += s; s = '' } else { typed += (paste + s.slice(0, e)).replace(/\r/g, '\n'); paste = null; s = s.slice(e + 6) } continue }
    if (s.startsWith('\x1b[200~')) { paste = ''; s = s.slice(6); continue }
    const c = [...s][0]; s = s.slice(c.length)
    if (c === '\x1b') { s = s.replace(/^\[[\d;?<]*[a-zA-Z~]/, ''); continue }
    if (c === '\x7f') typed = [...typed].slice(0, -1).join('')
    else if (c === '\r') { const t = typed.trim(); typed = ''; if (t) chain = chain.then(() => receive(t)) }
    else if (c >= ' ') typed += c
  }
  paint()
})
