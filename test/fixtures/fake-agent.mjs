// A stand-in agent CLI: turns on bracketed paste like real TUIs, echoes each submitted message.
// --gate: first asks Claude Code's folder-trust question, whose menu starts on "No, exit": Enter
// quits (exit 1, no conversation written), y trusts the folder and carries on.
if (process.argv.includes('--gate')) {
  process.stdin.setRawMode?.(true)
  process.stdout.write(
    ' Accessing workspace:\r\n /tmp/project\r\n\r\n Quick safety check: Is this a project you created or one you trust? (Like your own code, a\r\n' +
      ' well-known open source project, or work from your team).\r\n\r\n ❯ No, exit\r\n   Yes, I trust this folder\r\n\r\n Enter to confirm · Esc to cancel\r\n'
  )
  await new Promise((resolve) => {
    const onKey = (d) => {
      const k = d.toString()
      if (k.includes('y')) {
        process.stdin.off('data', onKey)
        process.stdout.write('\x1b[2J\x1b[H')
        resolve()
      } else if (k.includes('\r')) {
        process.stdout.write("Claude Code didn't start because this folder isn't trusted.\r\n")
        process.exit(1)
      }
    }
    process.stdin.on('data', onKey)
  })
}
process.stdout.write('\x1b[?2004h')
if (process.argv.includes('--last')) process.stdout.write('RESUMED\r\n')
process.stdout.write('ready\r\n')
// What it was started with, so tests can check session ids, resumes, forks, models.
process.stdout.write(`ARGS: ${process.argv.slice(2).join(' ')}\r\n`)
process.stdin.setRawMode?.(true)
let buf = ''
// After `echo-on`: draw typed text like a TUI's input box, and say how long each submitted line was.
let echo = false
// After `stand-in-on` too: a pasted message shows as "[Pasted text #1 +N lines]", as Claude Code draws one.
let standIn = false
let pasting = false
let pastes = 0
let pasteLines = 0
process.stdin.on('data', (d) => {
  buf += d.toString()
  if (echo && standIn) {
    let out = ''
    for (const part of d.toString().split(/(\x1b\[20[01]~)/)) {
      if (part === '\x1b[200~') (pasting = true), (pasteLines = 0)
      else if (part === '\x1b[201~') (pasting = false), (out += `[Pasted text #${++pastes} +${pasteLines} lines]`)
      else if (pasting) pasteLines += part.split('\n').length - 1
      else out += part.replace(/\r/g, '')
    }
    process.stdout.write(out)
  } else if (echo) process.stdout.write(d.toString().replace(/\x1b\[20[01]~/g, '').replace(/\r/g, ''))
  let i
  while ((i = buf.indexOf('\r')) >= 0) {
    const line = buf.slice(0, i).replace(/\x1b\[20[01]~/g, '')
    buf = buf.slice(i + 1)
    if (line === 'echo-on' || line === 'stand-in-on') {
      echo = true
      standIn ||= line === 'stand-in-on'
      continue
    }
    // Echoing: just how long the line was (a long one would scroll that off the screen).
    if (echo) {
      process.stdout.write(`\r\nLEN ${line.length}\r\n`)
      continue
    }
    if (line === 'quit') process.exit(0)
    // Like a TUI that turns on mouse reporting and then dies without turning it off.
    if (line === 'mouse-crash') {
      process.stdout.write('\x1b[?1003h\x1b[?1049h')
      process.exit(1)
    }
    // Like Claude Code: hide the cursor once, SGR mouse, then redraw by moving the cursor around.
    if (line === 'tui') {
      process.stdout.write('\x1b[?25l\x1b[?1003h\x1b[?1006h\x1b[H\x1b[5BTUI\x1b[2;3H')
      continue
    }
    if (line === 'tui-show') {
      process.stdout.write('\x1b[?25h\x1b[?1006l\x1b[?1003l')
      continue
    }
    if (line === 'decline') {
      // Think for a moment (output keeps coming), then say no, like a real agent.
      let n = 0
      const t = setInterval(() => {
        process.stdout.write('.')
        if (++n >= 18) {
          clearInterval(t)
          process.stdout.write("\r\nI can't help with that request.\r\n")
        }
      }, 100)
      continue
    }
    if (line === 'limit') {
      process.stdout.write("\r\n■ You've hit your usage limit. Try again in 2 days.\r\n")
      continue
    }
    process.stdout.write(`\r\nGOT: ${line.replace(/\n/g, ' | ')}\r\n`)
  }
})
