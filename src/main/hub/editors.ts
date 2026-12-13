import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EditorInfo, ProjectWhere } from '../../shared/protocol'
import { childEnv, resolveSpawn, which } from './env'

interface EditorDef {
  id: string
  name: string
  /** Command names to look for on PATH. */
  bins: string[]
  /** Usual install locations, when the CLI isn't on PATH. */
  win?: string[]
  mac?: string[]
  /** VS Code family: opens WSL folders natively through its remote extension. */
  remote: boolean
}

const LOCAL = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
const PF = process.env.ProgramFiles ?? 'C:\\Program Files'

/** Most popular first; the first one found is the default. */
const EDITORS: EditorDef[] = [
  {
    id: 'vscode',
    name: 'VS Code',
    bins: ['code'],
    win: [`${LOCAL}\\Programs\\Microsoft VS Code\\bin\\code.cmd`, `${PF}\\Microsoft VS Code\\bin\\code.cmd`],
    mac: ['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'],
    remote: true
  },
  {
    id: 'cursor',
    name: 'Cursor',
    bins: ['cursor'],
    win: [`${LOCAL}\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd`],
    mac: ['/Applications/Cursor.app/Contents/Resources/app/bin/cursor'],
    remote: true
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    bins: ['windsurf'],
    win: [`${LOCAL}\\Programs\\Windsurf\\bin\\windsurf.cmd`],
    mac: ['/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf'],
    remote: true
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    bins: ['antigravity-ide', 'antigravity'],
    win: [`${LOCAL}\\Programs\\Antigravity IDE\\bin\\antigravity-ide.cmd`, `${LOCAL}\\Programs\\Antigravity\\bin\\antigravity.cmd`],
    mac: ['/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity'],
    remote: true
  },
  {
    id: 'kiro',
    name: 'Kiro',
    bins: ['kiro'],
    win: [`${LOCAL}\\Programs\\Kiro\\bin\\kiro.cmd`],
    mac: ['/Applications/Kiro.app/Contents/Resources/app/bin/kiro'],
    remote: true
  },
  { id: 'insiders', name: 'VS Code Insiders', bins: ['code-insiders'], remote: true },
  { id: 'zed', name: 'Zed', bins: ['zed'], win: [`${LOCAL}\\Programs\\Zed\\bin\\zed.exe`], mac: ['/Applications/Zed.app/Contents/MacOS/cli'], remote: false },
  { id: 'webstorm', name: 'WebStorm', bins: ['webstorm', 'webstorm64'], remote: false },
  { id: 'idea', name: 'IntelliJ IDEA', bins: ['idea', 'idea64'], remote: false },
  { id: 'pycharm', name: 'PyCharm', bins: ['pycharm', 'pycharm64'], remote: false },
  {
    id: 'sublime',
    name: 'Sublime Text',
    bins: ['subl'],
    win: [`${PF}\\Sublime Text\\subl.exe`],
    mac: ['/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl'],
    remote: false
  }
]

interface Found extends EditorInfo {
  file: string
  remote: boolean
}

let found: Found[] = []

export function detectEditors(): EditorInfo[] {
  const guesses = (d: EditorDef): string[] => (process.platform === 'win32' ? (d.win ?? []) : process.platform === 'darwin' ? (d.mac ?? []) : [])
  found = []
  for (const d of EDITORS) {
    const file = d.bins.map((b) => which(b)).find(Boolean) ?? guesses(d).find((g) => fs.existsSync(g))
    if (file) found.push({ id: d.id, name: d.name, file, remote: d.remote })
  }
  return editorList()
}

export const editorList = (): EditorInfo[] => found.map(({ id, name }) => ({ id, name }))

export interface EditorTarget {
  path: string
  where: ProjectWhere
  distro?: string
}

/** Open a folder in an editor on the hub machine. Returns the editor's name. */
export function openInEditor(editorId: string | undefined, t: EditorTarget): string {
  const ed = found.find((e) => e.id === editorId) ?? found[0]
  if (!ed) throw new Error('No code editor found on this computer. Install VS Code, Cursor or another editor, then rescan.')

  let args: string[]
  if (t.where === 'wsl') {
    const distro = t.distro || 'Ubuntu'
    // VS Code and its forks open WSL folders natively; others get the \\wsl.localhost share.
    args = ed.remote
      ? ['--folder-uri', `vscode-remote://wsl+${encodeURIComponent(distro)}${t.path}`]
      : [`\\\\wsl.localhost\\${distro}${t.path.replace(/\//g, '\\')}`]
  } else {
    args = [t.path]
  }

  const spec = resolveSpawn(ed.file, args)
  if (!spec) throw new Error(`${ed.name} isn't available anymore. Rescan projects to refresh the list.`)
  const verbatim = typeof spec.args === 'string'
  const child = spawn(spec.file, verbatim ? [spec.args as string] : (spec.args as string[]), {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
    env: childEnv()
  })
  child.on('error', () => {})
  child.unref()
  return ed.name
}

/** A PowerShell single-quoted string. Typographic quotes end one too. */
export const psQuote = (s: string): string => `'${s.replace(/['‘’‚‛]/g, '$&$&')}'`
export const encoded = (script: string): string => Buffer.from(script, 'utf16le').toString('base64')

/** The script that asks Windows for an administrator PowerShell in `dir`. */
export function adminShellScript(shell: string, dir?: string): string {
  const inside = dir ? ['-EncodedCommand', encoded(`Set-Location -LiteralPath ${psQuote(dir)}`)] : []
  return `$ErrorActionPreference='Stop'; Start-Process -FilePath ${psQuote(shell)} -Verb RunAs -ArgumentList ${['-NoExit', '-NoLogo', ...inside].map(psQuote).join(',')}`
}

/**
 * PowerShell as administrator, in a window of its own. Not a line: agents can type into lines, and
 * mustn't reach an administrator's prompt. Windows keeps other programs from typing into this one.
 */
export function openAdminShell(dir?: string): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Administrator windows need Switchboard running on Windows. In a terminal here, use sudo.')
  const script = adminShellScript(which('pwsh.exe') ? 'pwsh.exe' : 'powershell.exe', dir)
  return new Promise((resolve, reject) =>
    // Waits for the answer to Windows' own question.
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(script)], { windowsHide: true, timeout: 120_000 }, (e) =>
      e ? reject(new Error('Windows didn’t open it: the prompt on the computer was declined, or nobody answered.')) : resolve()
    )
  )
}
