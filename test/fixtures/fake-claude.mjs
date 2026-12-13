// A stand-in Claude Code: draws an input box, and writes its conversation to
// $HOME/.claude/projects/<folder>/<session>.jsonl in the real format, as the chat view reads it.
// What it does depends on the message: "ask" shows a permission menu, "slow" works for a few seconds
// with commands and an edit, "md" answers with rich Markdown; anything else gets a short reply.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined)
const id = arg('--session-id') ?? arg('--resume') ?? '00000000-0000-4000-8000-000000000000'
const dir = path.join(os.homedir(), '.claude', 'projects', process.cwd().replace(/[^a-z0-9]/gi, '-'))
fs.mkdirSync(dir, { recursive: true })
const file = path.join(dir, `${id}.jsonl`)
const common = () => ({ sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), isSidechain: false, gitBranch: 'main', version: '2.1.346' })
const write = (o) => fs.appendFileSync(file, JSON.stringify({ ...o, ...common() }) + '\n')
const user = (content, extra = {}) => write({ type: 'user', message: { role: 'user', content }, ...extra })
const assistant = (b) => write({ type: 'assistant', message: { role: 'assistant', content: [b] } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let n = 0

const out = (s) => process.stdout.write(s)
const prompt = () => out('\r\n────────────────────\r\n❯ \r\n────────────────────\r\n  ? for shortcuts\r\n')
const busy = async (ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(120)) out('\r✻ Working… (esc to interrupt) ')
}
async function tool(name, input, result, ms = 500, extra = {}) {
  const t = `toolu_${++n}`
  assistant({ type: 'tool_use', id: t, name, input })
  out(`\r\n● ${name}(${input.command ?? input.file_path ?? ''})\r\n`)
  await busy(ms)
  user([{ type: 'tool_result', tool_use_id: t, content: result.text ?? result, is_error: !!result.error }], extra)
}

let menu = null
async function handle(text) {
  user(text)
  if (/\bask\b/.test(text)) {
    assistant({ type: 'text', text: 'The tests pass. I’ll push the branch next.' })
    out(
      '\x1b[2J\x1b[H● The tests pass.\r\n────────────────────\r\n Bash command\r\n\r\n   git push origin main\r\n   Push the branch to the remote\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don’t ask again for git push\r\n   3. No, and tell Claude what to do differently (esc)\r\n\r\n Esc to cancel · Tab to amend\r\n'
    )
    menu = (k) => {
      menu = null
      out('\x1b[2J\x1b[H')
      if (k === '1' || k === '2') assistant({ type: 'text', text: `Pushed. You picked ${k}.` })
      else user([{ type: 'text', text: '[Request interrupted by user for tool use]' }])
      prompt()
    }
    return
  }
  if (/\bslow\b/.test(text)) {
    await busy(700)
    assistant({ type: 'text', text: 'I’ll check the header first, then run the tests.' })
    await tool('Read', { file_path: '/app/src/components/Header.tsx' }, 'file contents')
    await tool('Grep', { pattern: 'useHeaderHeight', path: '/app/src' }, 'src/components/Header.tsx:12')
    await tool('Edit', { file_path: '/app/src/components/Header.tsx', old_string: 'h-14', new_string: 'h-16' }, 'ok', 500, {
      toolUseResult: { structuredPatch: [{ lines: [' export function Header() {', '-  return <header className="h-14 px-4">', '+  return <header className="h-16 px-5">', '     <Logo />'] }] }
    })
    await tool('Bash', { command: 'npm test -- header', description: 'Run the header tests' }, '✓ Header keeps its height (12 ms)\n✓ Header fits at 320 px (9 ms)\n\nTests  2 passed (2)', Number(/slow (\d+)/.exec(text)?.[1] ?? 900))
    assistant({ type: 'text', text: 'The header is 64 px tall now, and both tests pass.' })
  } else if (/\bmd\b/.test(text)) {
    await busy(400)
    assistant({
      type: 'text',
      text: '## What changed\n\nThe header now keeps its height when the keyboard opens. Three files changed:\n\n1. `src/components/Header.tsx` uses a fixed height\n2. `src/lib/viewport.ts` reads the **visual** viewport\n3. `test/header.test.ts` covers both\n\n```ts\nexport const height = (): number =>\n  window.visualViewport?.height ?? window.innerHeight\n```\n\n| Width | Before | After |\n| --- | --- | --- |\n| 320 | 48 px | 64 px |\n| 390 | 56 px | 64 px |\n\n> Safari reports the old height for one frame, so the first paint is measured again.\n\nSee the [viewport docs](https://developer.mozilla.org/docs/Web/API/VisualViewport) for the details.'
    })
  } else {
    await busy(300)
    assistant({ type: 'text', text: `You said: ${text.split('\n')[0]}` })
  }
  prompt()
}

out('\x1b[?2004h Claude Code\r\n')
prompt()
process.stdin.setRawMode?.(true)
let buf = ''
let chain = Promise.resolve()
process.stdin.on('data', (d) => {
  const s = d.toString()
  if (menu) {
    if (/^[1-3]$/.test(s) || s === '\x1b') menu(s)
    return
  }
  buf += s
  let i
  while ((i = buf.search(/\r(?!\n)/)) >= 0) {
    const text = buf.slice(0, i).replace(/\x1b\[20[01]~/g, '').replace(/\x1b/g, '').trim()
    buf = buf.slice(i + 1)
    if (text) chain = chain.then(() => handle(text))
  }
})
