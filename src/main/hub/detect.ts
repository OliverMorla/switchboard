import { execFile } from 'node:child_process'
import path from 'node:path'
import { BASE_KINDS } from '../../shared/kinds'
import type { AgentDef, Profile } from '../../shared/protocol'
import { which } from './env'

const isWin = process.platform === 'win32'

export function profileFrom(a: AgentDef): Profile {
  return { id: a.id, name: a.name, kind: a.id, command: a.command, args: a.args ?? [], color: a.color, enabled: true, agentKeys: a.agent }
}

function base(id: string, name: string, kind: 'shell' | 'wsl', command: string, args: string[]): Profile {
  const m = BASE_KINDS[kind]!
  return { id, name, kind, command, args, color: m.color, enabled: true, agentKeys: m.agent }
}

export const COMMAND_PROMPT: Profile = base('cmd', 'Command Prompt', 'shell', 'cmd.exe', [])

/** The saved lines with Command Prompt at the end, unless one is there already. */
export const withCommandPrompt = (saved: Profile[]): Profile[] =>
  saved.some((p) => p.id === COMMAND_PROMPT.id || /(^|[\\/])cmd(\.exe)?$/i.test(p.command)) ? saved : [...saved, COMMAND_PROMPT]

function wslHas(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('wsl.exe', ['-e', 'bash', '-lic', `command -v ${cmd}`], { timeout: 10000, windowsHide: true }, (err, out) =>
      resolve(!err && /\/[^\s]*$/m.test(String(out).trim()))
    )
  })
}

/** Build the starting set of lines from the agent CLIs installed on this machine. */
export async function detectProfiles(agents: AgentDef[]): Promise<Profile[]> {
  const found: Profile[] = agents.filter((a) => which(a.command)).map(profileFrom)

  if (isWin && which('wsl.exe')) {
    const claude = agents.find((a) => a.id === 'claude')
    if (claude && (await wslHas(claude.command))) {
      found.splice(1, 0, {
        ...profileFrom(claude),
        id: 'claude-wsl',
        name: 'Claude · WSL',
        command: 'wsl.exe',
        args: ['--cd', '~', '--', 'bash', '-lic', claude.command]
      })
    }
  }

  // A plain shell is always available.
  if (isWin) {
    const pwsh = which('pwsh.exe')
    found.push(base('shell', pwsh ? 'PowerShell 7' : 'PowerShell', 'shell', pwsh ? 'pwsh.exe' : 'powershell.exe', ['-NoLogo']))
    found.push(COMMAND_PROMPT)
    if (which('wsl.exe')) found.push(base('wsl', 'Ubuntu', 'wsl', 'wsl.exe', ['--cd', '~']))
  } else {
    const sh = process.env.SHELL || '/bin/zsh'
    found.push(base('shell', path.basename(sh), 'shell', sh, ['-l']))
  }
  return found
}

/** Merge a fresh scan into the saved lines without touching anything the user edited. */
export function mergeDetected(saved: Profile[], detected: Profile[]): Profile[] {
  const ids = new Set(saved.map((p) => p.id))
  return [...saved, ...detected.filter((p) => !ids.has(p.id))]
}
