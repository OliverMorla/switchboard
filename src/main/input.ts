import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ScreenInput } from '../shared/protocol'
import { spawnWinHelper, type WinHelper } from './winhelper'

/**
 * Mouse and keyboard input on Windows, through a long-lived helper that calls SendInput: its own
 * small program once built (winhelper.ts), PowerShell until then. No native module to build.
 */
const CS = String.raw`
using System;
using System.Runtime.InteropServices;
public static class SbInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  static void Send(params INPUT[] i) { SendInput((uint)i.Length, i, Marshal.SizeOf(typeof(INPUT))); }
  public static void Mouse(int dx, int dy, uint flags, int data) {
    var i = new INPUT { type = 0 }; i.u.mi = new MOUSEINPUT { dx = dx, dy = dy, dwFlags = flags, mouseData = unchecked((uint)data) }; Send(i);
  }
  public static void Scan(ushort sc, bool up, bool ext) {
    var i = new INPUT { type = 1 }; i.u.ki = new KEYBDINPUT { wScan = sc, dwFlags = 8u | (up ? 2u : 0u) | (ext ? 1u : 0u) }; Send(i);
  }
  public static void Key(ushort vk, bool up, bool ext) {
    var i = new INPUT { type = 1 }; i.u.ki = new KEYBDINPUT { wVk = vk, dwFlags = (up ? 2u : 0u) | (ext ? 1u : 0u) }; Send(i);
  }
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  static bool Held() { foreach (int vk in new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }) if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true; return false; }
  // Win+H, once the keys that asked for it are let go: with Ctrl or Alt still down it would be another
  // shortcut. 0xE8 is a key that does nothing; with it, letting go of Alt doesn't open a menu.
  public static void Voice() {
    if (Held()) { Key(0xE8, false, false); Key(0xE8, true, false); }
    for (int i = 0; i < 100 && Held(); i++) System.Threading.Thread.Sleep(15);
    Key(0x5B, false, true); Key(0x48, false, false); Key(0x48, true, false); Key(0x5B, true, true);
  }
  public static void Text(string s) {
    foreach (char c in s) {
      if (c == '\n') { Key(13, false, false); Key(13, true, false); continue; }
      var d = new INPUT { type = 1 }; d.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 4 };
      var u = new INPUT { type = 1 }; u.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 6 };
      Send(d, u);
    }
  }
}
`

const LOOP = `
Add-Type -TypeDefinition @'
${CS}
'@
[void][SbInput]::SetProcessDPIAware()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split(' ')
  try {
    switch ($p[0]) {
      'mouse' { [SbInput]::Mouse([int]$p[1], [int]$p[2], [uint32]$p[3], [int]$p[4]) }
      'pos' { [void][SbInput]::SetCursorPos([int]$p[1], [int]$p[2]) }
      'key' { [SbInput]::Key([uint16]$p[1], $p[2] -eq '1', $p[3] -eq '1') }
      'voice' { [SbInput]::Voice() }
      'sc' { [SbInput]::Scan([uint16]$p[1], $p[2] -eq '1', $p[3] -eq '1') }
      'text' { [SbInput]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))) }
    }
  } catch {}
}
`

const VK: Record<string, number> = {
  Enter: 0x0d, Backspace: 0x08, Tab: 0x09, Escape: 0x1b, Space: 0x20, Delete: 0x2e, Insert: 0x2d,
  Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22, ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28
}
const MOD: Record<string, number> = { ctrl: 0x11, alt: 0x12, shift: 0x10, win: 0x5b }
/** Mouse button → SendInput flags for down and up, and mouseData (which X button). */
const BUTTON: Record<string, [number, number, number]> = {
  left: [0x02, 0x04, 0],
  right: [0x08, 0x10, 0],
  middle: [0x20, 0x40, 0],
  back: [0x80, 0x100, 1],
  forward: [0x80, 0x100, 2]
}
const EXTENDED = new Set([0x2e, 0x2d, 0x24, 0x23, 0x21, 0x22, 0x25, 0x26, 0x27, 0x28, 0x5b])

/** Virtual-key code for a key name: Enter, ArrowUp, F5, a, 7… */
export function vkOf(key: string): number | null {
  if (key in VK) return VK[key]!
  const f = /^F([1-9]|1[0-2])$/.exec(key)
  if (f) return 0x6f + Number(f[1])
  if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase().charCodeAt(0)
  return null
}

/** Lines the PowerShell loop understands for one input event. */
export function commandsFor(e: ScreenInput): string[] {
  const clamp = (n: number, m: number): number => Math.max(-m, Math.min(m, Math.round(Number(n) || 0)))
  switch (e.k) {
    case 'move':
      return [`mouse ${clamp(e.dx, 4000)} ${clamp(e.dy, 4000)} 1 0`]
    case 'to':
      return [] // needs the shared monitor's bounds: ScreenShare places it
    case 'release':
      return [] // ScreenShare knows what it pressed, and lets go of it
    case 'button': {
      const [d, u, data] = BUTTON[e.b] ?? BUTTON.left!
      return [`mouse 0 0 ${e.down ? d : u} ${data}`]
    }
    case 'click': {
      const [d, u] = e.b === 'right' ? [0x08, 0x10] : [0x02, 0x04]
      const one = [`mouse 0 0 ${d} 0`, `mouse 0 0 ${u} 0`]
      return e.double ? [...one, ...one] : one
    }
    case 'scroll': {
      // A unit is a third of a wheel notch (40 of WHEEL_DELTA's 120); fractions make smooth scrolling.
      const wheel = (n: number): number => Math.round(Math.max(-50, Math.min(50, Number(n) || 0)) * 40)
      const out: string[] = []
      if (wheel(e.dy)) out.push(`mouse 0 0 ${0x800} ${wheel(-e.dy)}`)
      if (e.dx && wheel(e.dx)) out.push(`mouse 0 0 ${0x1000} ${wheel(e.dx)}`)
      return out
    }
    case 'text':
      return e.s ? [`text ${Buffer.from(String(e.s).slice(0, 4000), 'utf8').toString('base64')}`] : []
    case 'key': {
      const vk = vkOf(e.key)
      if (vk === null) return []
      const mods = (e.mods ?? []).map((m) => MOD[m]).filter((m): m is number => !!m)
      const ext = (v: number): string => (EXTENDED.has(v) ? '1' : '0')
      return [...mods.map((m) => `key ${m} 0 ${ext(m)}`), `key ${vk} 0 ${ext(vk)}`, `key ${vk} 1 ${ext(vk)}`, ...mods.reverse().map((m) => `key ${m} 1 ${ext(m)}`)]
    }
    case 'kb': {
      const sc = Math.round(Number(e.sc))
      if (!(sc >= 1 && sc <= 0x7f)) return []
      return [`sc ${sc} ${e.down ? 0 : 1} ${e.ext ? 1 : 0}`]
    }
  }
  return []
}

/** The same loop as a program of its own (Task Manager: "Switchboard remote input"). */
const MAIN = String.raw`
public static class Program {
  public static void Main() {
    var inv = System.Globalization.CultureInfo.InvariantCulture;
    SbInput.SetProcessDPIAware();
    string line;
    while ((line = System.Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      try {
        switch (p[0]) {
          case "mouse": SbInput.Mouse(int.Parse(p[1], inv), int.Parse(p[2], inv), uint.Parse(p[3], inv), int.Parse(p[4], inv)); break;
          case "pos": SbInput.SetCursorPos(int.Parse(p[1], inv), int.Parse(p[2], inv)); break;
          case "key": SbInput.Key(ushort.Parse(p[1], inv), p[2] == "1", p[3] == "1"); break;
          case "voice": SbInput.Voice(); break;
          case "sc": SbInput.Scan(ushort.Parse(p[1], inv), p[2] == "1", p[3] == "1"); break;
          case "text": SbInput.Text(System.Text.Encoding.UTF8.GetString(System.Convert.FromBase64String(p[1]))); break;
        }
      } catch {}
    }
  }
}
`

export const INPUT_HELPER: WinHelper = { file: 'Switchboard Input', title: 'Switchboard remote input', source: CS + MAIN, ps: LOOP }

let proc: ChildProcessWithoutNullStreams | null = null

function helper(): ChildProcessWithoutNullStreams | null {
  if (process.platform !== 'win32') return null
  if (proc && proc.exitCode === null) return proc
  proc = spawnWinHelper(INPUT_HELPER)
  proc.on('error', () => (proc = null))
  proc.on('exit', () => (proc = null))
  return proc
}

export const inputSupported = process.platform === 'win32'

/** Start the helper ahead of time so the first tap isn't late. */
export const warmInput = (): void => void helper()

export function sendInput(e: ScreenInput): void {
  const p = helper()
  if (!p) return
  for (const c of commandsFor(e)) p.stdin.write(c + '\n')
}

/** Put the pointer at a point in physical screen pixels (e.g. the middle of the monitor being shared). */
export function moveCursorTo(x: number, y: number): void {
  const p = helper()
  if (p) p.stdin.write(`pos ${Math.round(x)} ${Math.round(y)}\n`)
}

/** Win+H opens or closes Windows voice typing in the focused field. */
export function toggleDictation(): boolean {
  if (!inputSupported) return false
  sendInput({ k: 'key', key: 'h', mods: ['win'] })
  return true
}

/** The same from a key pressed in any app: Windows types what you say wherever you are. */
export function dictateAnywhere(): void {
  helper()?.stdin.write('voice\n')
}

export function stopInput(): void {
  proc?.kill()
  proc = null
}
