// A stand-in agent CLI: turns on bracketed paste like real TUIs, echoes each submitted message.
process.stdout.write('\x1b[?2004h')
if (process.argv.includes('--last')) process.stdout.write('RESUMED\r\n')
process.stdout.write('ready\r\n')
// What it was started with, so tests can check session ids, resumes, forks, models.
process.stdout.write(`ARGS: ${process.argv.slice(2).join(' ')}\r\n`)
process.stdin.setRawMode?.(true)
let buf = ''
process.stdin.on('data', (d) => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\r')) >= 0) {
    const line = buf.slice(0, i).replace(/\x1b\[20[01]~/g, '')
    buf = buf.slice(i + 1)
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
