import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const isWin = process.platform === 'win32'

/** Variables that must not leak from the app (or from a parent Claude Code) into agent terminals. */
const STRIP = [
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_RENDERER_URL',
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_REMOTE_CONTROL_SESSION_NAME_PREFIX',
  'INIT_CWD'
]
/** Per-session state a parent Claude Code passes to its children. Each line is its own session. */
const STRIP_PREFIX = ['npm_', 'CLAUDE_CODE_SESSION', 'CLAUDE_CODE_CHILD_', 'CLAUDE_CODE_BRIDGE_', 'CLAUDE_CODE_MESSAGING_']

let baseEnv: NodeJS.ProcessEnv = { ...process.env }

/**
 * Apps launched from Finder/Dock get a minimal PATH. Read the login shell's PATH once so
 * `claude`, `codex`, Homebrew and nvm binaries resolve the same way they do in a terminal.
 */
export async function loadShellEnv(): Promise<void> {
  if (isWin) return
  const shell = process.env.SHELL || '/bin/zsh'
  const marker = '__SB_PATH__'
  const out = await new Promise<string>((resolve) => {
    execFile(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], { timeout: 5000 }, (_e, stdout) =>
      resolve(stdout ?? '')
    )
  })
  const m = out.match(new RegExp(`${marker}(.*)${marker}`))
  if (m?.[1]) baseEnv = { ...baseEnv, PATH: m[1] }
}

export function getPath(env: NodeJS.ProcessEnv = baseEnv): string {
  return env.PATH ?? env.Path ?? ''
}

/**
 * Environment for a child process: the app's own, minus what mustn't leak, plus the line's
 * variables (`own`, where `~/` means this machine's home when `expand` is set) and the
 * hub's (`add`, e.g. SWITCHBOARD_SESSION).
 */
export function childEnv(own?: Record<string, string>, add?: Record<string, string>, expand = true): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue
    if (STRIP.includes(k) || STRIP_PREFIX.some((p) => k.startsWith(p))) continue
    env[k] = v
  }
  for (const [k, v] of Object.entries(own ?? {})) env[k] = expand && /^~([\\/]|$)/.test(v) ? expandHome(v) : v
  for (const [k, v] of Object.entries(add ?? {})) {
    // PATH additions are prepended, not replaced.
    if (k === 'PATH') {
      const key = Object.keys(env).find((x) => x.toUpperCase() === 'PATH') ?? 'PATH'
      env[key] = [v, env[key]].filter(Boolean).join(path.delimiter)
    } else env[k] = v
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Switchboard'
  return env
}

let wslHome: string | undefined

/** The default WSL distro's home folder, once a project scan has seen it. */
/**
 * Lines on Windows run through ConPTY, which repaints the screen itself on resize. Terminals that
 * show them need to know (xterm.js `windowsPty`), or a resize leaves broken lines behind.
 */
export const WINDOWS_PTY: { backend: 'conpty'; buildNumber: number } | undefined =
  process.platform === 'win32' ? { backend: 'conpty', buildNumber: Number(os.release().split('.')[2]) || 19045 } : undefined

export const wslHomeDir = (): string | undefined => wslHome
export const setWslHome = (h: string): void => {
  if (h.startsWith('/')) wslHome = h
}

/** Find an executable on PATH (honours PATHEXT on Windows). */
export function which(cmd: string): string | null {
  // Only types ConPTY can launch (PATHEXT may also list .js, .py, .vbs…).
  const exts = isWin ? ['', '.exe', '.cmd', '.bat', '.com'] : ['']
  const candidates: string[] = []
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
    candidates.push(...exts.map((e) => cmd + e))
  } else {
    for (const dir of getPath().split(path.delimiter)) {
      if (!dir) continue
      for (const e of exts) candidates.push(path.join(dir, cmd + e))
    }
  }
  for (const c of candidates) {
    try {
      const st = fs.statSync(c)
      if (!st.isFile()) continue
      if (!isWin) fs.accessSync(c, fs.constants.X_OK)
      // On Windows an extension-less file is usually a shell script for Git Bash; skip it.
      if (isWin && !path.extname(c)) continue
      return c
    } catch {
      /* keep looking */
    }
  }
  return null
}

export interface SpawnSpec {
  file: string
  args: string[] | string
}

/** Turn a profile command into something node-pty can spawn on this OS. */
export function resolveSpawn(command: string, args: string[]): SpawnSpec | null {
  const found = which(command)
  if (!found) return null
  if (isWin && /\.(cmd|bat)$/i.test(found)) {
    // npm shims are batch files: run them through cmd.exe with a pre-quoted command line.
    const q = (s: string): string => (/[\s"&|<>^]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
    const line = [q(found), ...args.map(q)].join(' ')
    return { file: process.env.ComSpec || 'cmd.exe', args: `/d /s /c "${line}"` }
  }
  return { file: found, args }
}

export function expandHome(p: string | undefined): string {
  if (!p) return os.homedir()
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return p
}

export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}
