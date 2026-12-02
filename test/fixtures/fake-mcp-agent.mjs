// A stand-in agent that, like Claude Code, starts the MCP servers named in --mcp-config and
// calls Switchboard's tools: it sends a message to @codex, then tries the screen.
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const i = process.argv.indexOf('--mcp-config')
if (i < 0) {
  process.stdout.write('NO-MCP\r\n')
  setInterval(() => {}, 1000)
} else {
  const cfg = JSON.parse(fs.readFileSync(process.argv[i + 1], 'utf8'))
  const s = cfg.mcpServers.switchboard
  // Like Codex, start it with only the environment the config spells out.
  const p = spawn(s.command, s.args, { env: { PATH: process.env.PATH, ...s.env } })
  let buf = ''
  const seen = new Map()
  p.stdout.on('data', (d) => {
    buf += d
    let j
    while ((j = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, j))
      buf = buf.slice(j + 1)
      seen.set(m.id, m)
      if (m.id === 2) process.stdout.write(`SEND: ${m.result.content[0].text}\r\n`)
      if (m.id === 3) process.stdout.write(`SCREEN: ${m.result.content[0].text}\r\n`)
    }
  })
  const send = (m) => p.stdin.write(JSON.stringify(m) + '\n')
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'switchboard_send', arguments: { to: 'codex', message: 'MCP-HELLO' } } })
  setTimeout(() => send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'switchboard_desktop_screenshot', arguments: {} } }), 1500)
  process.stdout.write('ready\r\n')
  setInterval(() => {}, 1000)
}
