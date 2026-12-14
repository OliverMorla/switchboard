import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Small Windows helpers (remote input, the controller bridge) as programs of their own, so Task
 * Manager lists them by what they do ("Switchboard remote input") instead of as Windows PowerShell,
 * and without a console host each. Each is compiled from its C# on first use by the C# compiler that
 * ships with Windows (.NET Framework 4.8), into the app's data folder; nothing prebuilt ships. Until
 * it's built, or where the compiler is missing, the same C# runs inside PowerShell, as before.
 */
export interface WinHelper {
  /** File name without .exe, e.g. "Switchboard Input". */
  file: string
  /** What Task Manager shows, e.g. "Switchboard remote input". */
  title: string
  /** The helper's C#: its classes and a `Program.Main` that reads commands from stdin. */
  source: string
  /** The PowerShell loop that runs the same classes, for until the program exists. */
  ps: string
}

let dir: string | undefined
/** Where compiled helpers live (the app's data folder). Without it, helpers run in PowerShell. */
export function setHelperDir(d: string): void {
  dir = path.join(d, 'helpers')
}

const csc = (): string => path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
const building = new Set<string>()

/** The C# for the program: the helper's source with the name Windows shows for it. */
export function programSource(h: WinHelper): string {
  const q = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  // C# wants assembly attributes after the using lines and before any type.
  const lines = h.source.split('\n')
  const usings = lines.filter((l) => /^\s*using [\w.]+;\s*$/.test(l))
  const rest = lines.filter((l) => !/^\s*using [\w.]+;\s*$/.test(l))
  return `${usings.join('\n')}
[assembly: System.Reflection.AssemblyTitle("${q(h.title)}")]
[assembly: System.Reflection.AssemblyProduct("Switchboard")]
[assembly: System.Reflection.AssemblyCompany("Switchboard")]
${rest.join('\n')}`
}

const stampOf = (h: WinHelper): string => crypto.createHash('sha256').update(programSource(h)).digest('hex').slice(0, 16)

/** The built program, when it's there and built from this exact source. */
export function builtHelper(h: WinHelper, base = dir): string | undefined {
  if (!base) return undefined
  const exe = path.join(base, `${h.file}.exe`)
  try {
    return fs.readFileSync(`${exe}.stamp`, 'utf8').trim() === stampOf(h) && fs.existsSync(exe) ? exe : undefined
  } catch {
    return undefined
  }
}

/** Build the program in the background; the next start uses it. Fails quietly (PowerShell stays). */
function build(h: WinHelper, base: string): void {
  if (building.has(h.file) || !fs.existsSync(csc())) return
  building.add(h.file)
  try {
    fs.mkdirSync(base, { recursive: true })
  } catch {
    building.delete(h.file)
    return
  }
  const exe = path.join(base, `${h.file}.exe`)
  const tmp = path.join(base, `${h.file}.${process.pid}.tmp.exe`)
  const src = path.join(base, `${h.file}.cs`)
  fs.writeFileSync(src, programSource(h))
  // winexe: no console window and no console host; stdin/stdout still work as pipes.
  execFile(csc(), ['/nologo', '/optimize', '/target:winexe', `/out:${tmp}`, src], { windowsHide: true, timeout: 60_000 }, (err) => {
    building.delete(h.file)
    try {
      if (err) throw err
      fs.rmSync(exe, { force: true })
      fs.renameSync(tmp, exe)
      fs.writeFileSync(`${exe}.stamp`, stampOf(h))
    } catch {
      fs.rmSync(tmp, { force: true })
    }
  })
}

/** Start the helper: its own program when built, else PowerShell (and build the program for next time). */
export function spawnWinHelper(h: WinHelper): ChildProcessWithoutNullStreams {
  const exe = builtHelper(h)
  if (exe) {
    const p = spawn(exe, [], { windowsHide: true, stdio: 'pipe' })
    // Blocked or broken (antivirus, say): drop the stamp so the next start uses PowerShell.
    p.on('error', () => fs.rmSync(`${exe}.stamp`, { force: true }))
    return p
  }
  if (dir) build(h, dir)
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...viaPowerShell(h)], {
    windowsHide: true,
    stdio: 'pipe'
  })
}

/** A longer command line than this, Windows refuses (32,767 characters, the program and its options included). */
export const MAX_COMMAND = 32_000

/** How PowerShell gets the helper's script: on the command line, or from a file when it's too long for one. */
export function viaPowerShell(h: WinHelper, base = dir): string[] {
  const line = Buffer.from(h.ps, 'utf16le').toString('base64')
  if (line.length <= MAX_COMMAND || !base) return ['-EncodedCommand', line]
  const file = path.join(base, `${h.file}.ps1`)
  fs.mkdirSync(base, { recursive: true })
  // Windows PowerShell reads a file as UTF-8 only with this mark in front.
  fs.writeFileSync(file, `\ufeff${h.ps}`)
  return ['-File', file]
}
