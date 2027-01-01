import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ScreenInput } from '../shared/protocol'
import { INTEGRITY_CS, parseForeground, type ForegroundInfo } from '../shared/win-integrity'
import { parseShapeLine, type CursorShape } from '../shared/cursor'
import { macCommandsFor } from '../shared/mac-keys'
import { spawnWinHelper, type WinHelper } from './winhelper'
import { spawnMacInput } from './mac-input'

/**
 * Mouse and keyboard input on Windows, through a long-lived helper that calls SendInput: its own
 * small program once built (winhelper.ts), PowerShell until then. No native module to build.
 * On a Mac the same through a small Swift helper that posts macOS events (mac-input.ts); hiding the
 * pointer, its shape and the window-in-front check are Windows only.
 */
const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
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

// The pointer for a Direct-mode viewer (shared/cursor.ts). Chromium draws the pointer into every
// screen capture, so to keep it out of the picture Windows' own pointers are swapped for a blank one
// while the viewer drives; SPI_SETCURSORS reloads the person's own scheme (size and colour included).
public static class SbCursor {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT pt; }
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
  [DllImport("user32.dll")] static extern IntPtr LoadCursor(IntPtr inst, IntPtr id);
  [DllImport("user32.dll")] static extern IntPtr CreateCursor(IntPtr inst, int x, int y, int w, int h, byte[] and, byte[] xor);
  [DllImport("user32.dll")] static extern bool SetSystemCursor(IntPtr cur, uint id);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, IntPtr pv, uint flags);
  // OCR_* / IDC_*: arrow, I-beam, wait, cross, up, the four resizes, move, no, hand, app starting, help, pin, person.
  static readonly uint[] Ids = { 32512, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650, 32651, 32671, 32672 };
  static readonly string[] Names = { "arrow", "text", "wait", "cross", "up", "nwse", "nesw", "ew", "ns", "move", "no", "hand", "progress", "help", "pin", "person" };
  public static bool Hidden;
  // Applied every time: Windows reloads the pointers itself on a DPI or theme change.
  public static void Hide() {
    var and = new byte[128]; for (int i = 0; i < and.Length; i++) and[i] = 0xFF;
    var xor = new byte[128];
    foreach (var id in Ids) { var c = CreateCursor(IntPtr.Zero, 0, 0, 32, 32, and, xor); if (c != IntPtr.Zero) SetSystemCursor(c, id); }
    Hidden = true;
  }
  public static void Show() { SystemParametersInfo(0x57, 0, IntPtr.Zero, 0); Hidden = false; }
  public static string Shape() {
    var ci = new CURSORINFO(); ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
    if (!GetCursorInfo(ref ci)) return "arrow";
    if ((ci.flags & 1) == 0) return "hidden";
    for (int i = 0; i < Ids.Length; i++) if (ci.hCursor == LoadCursor(IntPtr.Zero, (IntPtr)Ids[i])) return Names[i];
    return "custom";
  }
  static System.Threading.Timer timer;
  static string last;
  static readonly object gate = new object();
  // Every 16 ms while on, a line when the shape changes: "shape text".
  public static void Watch(bool on) {
    lock (gate) {
      if (timer != null) { timer.Dispose(); timer = null; }
      last = null;
      if (on) timer = new System.Threading.Timer(_ => {
        var s = Shape();
        lock (gate) { if (s == last) return; last = s; }
        System.Console.Out.WriteLine("shape " + s);
      }, null, 0, 16);
    }
  }
  // stdin closed (the app quit or died): never leave the pointer blank.
  public static void End() { Watch(false); if (Hidden) Show(); }
}
`

const LOOP = `
Add-Type -TypeDefinition @'
${CS}
${INTEGRITY_CS}
'@
[void][SbInput]::SetProcessDPIAware()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split(' ')
  try {
    switch ($p[0]) {
      'mouse' { [SbInput]::Mouse([int]$p[1], [int]$p[2], [uint32]$p[3], [int]$p[4]) }
      'pos' { if (-not [SbInput]::SetCursorPos([int]$p[1], [int]$p[2])) { [Console]::Out.WriteLine('blocked') } }
      'probe' { [Console]::Out.WriteLine('fg ' + $p[1] + ' ' + [SbIntegrity]::Foreground()) }
      'key' { [SbInput]::Key([uint16]$p[1], $p[2] -eq '1', $p[3] -eq '1') }
      'voice' { [SbInput]::Voice() }
      'sc' { [SbInput]::Scan([uint16]$p[1], $p[2] -eq '1', $p[3] -eq '1') }
      'text' { [SbInput]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))) }
      'cursor' { if ($p[1] -eq '1') { [SbCursor]::Hide() } else { [SbCursor]::Show() } }
      'watch' { [SbCursor]::Watch($p[1] -eq '1') }
    }
  } catch {}
}
[SbCursor]::End()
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
    case 'cursor':
      return [] // ScreenShare decides, with what it knows of other moves (setCursorHidden)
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
    // A program without a console has no usable Console.Out until it's given one (as the apps helper does).
    // Synchronized: the shape watcher writes from a timer thread too.
    var o = new System.IO.StreamWriter(System.Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)); o.AutoFlush = true; System.Console.SetOut(System.IO.TextWriter.Synchronized(o));
    string line;
    while ((line = System.Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      try {
        switch (p[0]) {
          case "mouse": SbInput.Mouse(int.Parse(p[1], inv), int.Parse(p[2], inv), uint.Parse(p[3], inv), int.Parse(p[4], inv)); break;
          // Windows refuses it when the window in front runs above our level (UIPI): say so.
          case "pos": if (!SbInput.SetCursorPos(int.Parse(p[1], inv), int.Parse(p[2], inv))) System.Console.Out.WriteLine("blocked"); break;
          case "probe": System.Console.Out.WriteLine("fg " + p[1] + " " + SbIntegrity.Foreground()); break;
          case "key": SbInput.Key(ushort.Parse(p[1], inv), p[2] == "1", p[3] == "1"); break;
          case "voice": SbInput.Voice(); break;
          case "sc": SbInput.Scan(ushort.Parse(p[1], inv), p[2] == "1", p[3] == "1"); break;
          case "text": SbInput.Text(System.Text.Encoding.UTF8.GetString(System.Convert.FromBase64String(p[1]))); break;
          case "cursor": if (p[1] == "1") SbCursor.Hide(); else SbCursor.Show(); break;
          case "watch": SbCursor.Watch(p[1] == "1"); break;
        }
      } catch {}
    }
    SbCursor.End();
  }
}
`

export const INPUT_HELPER: WinHelper = { file: 'Switchboard Input', title: 'Switchboard remote input', source: CS + INTEGRITY_CS + MAIN, ps: LOOP }

let proc: ChildProcessWithoutNullStreams | null = null
/** Probes waiting for the helper's answer, by number. */
const probes = new Map<number, (f: ForegroundInfo | null) => void>()
let probeId = 0
const blockedListeners = new Set<() => void>()
const shapeListeners = new Set<(s: CursorShape) => void>()
/** What the helper was last told, so a new helper (the old one died) is told again. */
let wantHidden = false
let watching = false

/**
 * One line the helper wrote: `blocked` (Windows refused a pointer move), `shape <name>` (the
 * pointer's shape changed) or `fg <n> <json>` (a probe's answer).
 */
export function helperLine(line: string): void {
  if (line === 'blocked') return void blockedListeners.forEach((f) => f())
  const shape = parseShapeLine(line)
  if (shape) return void shapeListeners.forEach((f) => f(shape))
  const m = /^fg (\d+) (.*)$/.exec(line)
  if (!m) return
  const w = probes.get(Number(m[1]))
  probes.delete(Number(m[1]))
  w?.(parseForeground(m[2]!))
}

function helper(): ChildProcessWithoutNullStreams | null {
  if (!isWin && !isMac) return null
  if (proc && proc.exitCode === null) return proc
  const p = isMac ? spawnMacInput() : spawnWinHelper(INPUT_HELPER)
  if (!p) return null
  proc = p
  if (wantHidden) p.stdin.write('cursor 1\n')
  if (watching) p.stdin.write('watch 1\n')
  let buf = ''
  p.stdout.setEncoding('utf8')
  p.stdout.on('data', (d: string) => {
    buf += d
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      helperLine(buf.slice(0, i).replace(/\r$/, ''))
      buf = buf.slice(i + 1)
    }
    if (buf.length > 65_536) buf = ''
  })
  // Anything else it says (PowerShell's errors) isn't read; drain it so the pipe never fills.
  p.stderr.resume()
  const gone = (): void => {
    if (proc === p) proc = null
    for (const w of probes.values()) w(null)
    probes.clear()
  }
  p.on('error', gone)
  p.on('exit', gone)
  return p
}

/**
 * The window in front and its integrity level, from the input helper (so the answer is about the
 * same program that sends the input). Null off Windows, or when the helper doesn't answer in time
 * (PowerShell's first start compiles the C#, which takes a few seconds).
 */
export function probeForeground(ms = 1500): Promise<ForegroundInfo | null> {
  if (!isWin) return Promise.resolve(null)
  const p = helper()
  if (!p) return Promise.resolve(null)
  const id = ++probeId
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      probes.delete(id)
      resolve(null)
    }, ms)
    probes.set(id, (f) => {
      clearTimeout(t)
      resolve(f)
    })
    p.stdin.write(`probe ${id}\n`)
  })
}

/** Called each time Windows refuses to move the pointer (the window in front is above our level). */
export function onInputBlocked(f: () => void): () => void {
  blockedListeners.add(f)
  return () => blockedListeners.delete(f)
}

/** This computer can be driven from the remote screen (on a Mac, once Accessibility allows it: macAccess). */
export const inputSupported = isWin || isMac

/** Start the helper ahead of time so the first tap isn't late. */
export const warmInput = (): void => void helper()

export function sendInput(e: ScreenInput): void {
  const p = helper()
  if (!p) return
  for (const c of isMac ? macCommandsFor(e) : commandsFor(e)) p.stdin.write(c + '\n')
}

/**
 * Put the pointer at a point in physical screen pixels (e.g. the middle of the monitor being shared).
 * On a Mac, in points (macOS's global display coordinates are Electron's screen coordinates).
 */
export function moveCursorTo(x: number, y: number): void {
  const p = helper()
  if (p) p.stdin.write(`pos ${Math.round(x)} ${Math.round(y)}\n`)
}

/** Win+H opens or closes Windows voice typing in the focused field. */
export function toggleDictation(): boolean {
  if (!isWin) return false
  sendInput({ k: 'key', key: 'h', mods: ['win'] })
  return true
}

/** The same from a key pressed in any app: Windows types what you say wherever you are. */
export function dictateAnywhere(): void {
  if (isWin) helper()?.stdin.write('voice\n')
}

/**
 * Keep Windows' own pointers out of the picture (blank) or bring them back. The helper puts them back
 * by itself when its input closes, so a crash of the app can't leave the pointer invisible.
 */
export function setCursorHidden(hide: boolean): void {
  if (!isWin || (hide === wantHidden && proc)) return
  wantHidden = hide
  helper()?.stdin.write(`cursor ${hide ? 1 : 0}\n`)
}

/** Put the person's own pointers back, whatever this run did (after a crash that left them blank). */
export function restoreCursor(): void {
  if (!isWin) return
  wantHidden = false
  helper()?.stdin.write('cursor 0\n')
}

/** Hear about the pointer's shape while `on` (the helper looks every 16 ms and says when it changes). */
export function watchCursorShape(on: boolean): void {
  if (!isWin || on === watching) return
  watching = on
  helper()?.stdin.write(`watch ${on ? 1 : 0}\n`)
}

export function onCursorShape(f: (s: CursorShape) => void): () => void {
  shapeListeners.add(f)
  return () => shapeListeners.delete(f)
}

export function stopInput(): void {
  const p = proc
  proc = null
  if (!p) return
  // Closing its input lets the helper put the pointer back and end by itself; the kill is the fallback.
  if (wantHidden) p.stdin.write('cursor 0\n')
  p.stdin.end()
  const t = setTimeout(() => p.kill(), 1500)
  t.unref?.()
  p.once('exit', () => clearTimeout(t))
}
