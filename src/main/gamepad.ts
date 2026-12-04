import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { PadState, PadSupport } from '../shared/protocol'
import { isPadState, MAX_PADS } from '../shared/stream'
import { spawnWinHelper, type WinHelper } from './winhelper'

/**
 * Controllers on the shared computer: each one on the viewer becomes a virtual Xbox 360 pad
 * through the ViGEmBus driver, so games see a real controller. The few driver calls needed
 * (connect, plug in, send a report, rumble, unplug) are made from C# in a long-lived
 * PowerShell, like mouse and keyboard input; no native module or extra DLL ships.
 *
 * Driver interface (ViGEmBus, MIT, © Nefarius Software Solutions e.U.): device interface
 * {96E42B22-F5E9-42F8-B043-ED0F932F014F}; METHOD_BUFFERED IOCTLs on FILE_DEVICE_BUS_EXTENDER,
 * base 0x801.
 */
const CS = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class SbPad {
  [StructLayout(LayoutKind.Sequential)] struct SP_DEVICE_INTERFACE_DATA { public int cbSize; public Guid InterfaceClassGuid; public int Flags; public IntPtr Reserved; }
  [DllImport("setupapi.dll", SetLastError = true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr e, IntPtr p, int flags);
  [DllImport("setupapi.dll", SetLastError = true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr info, ref Guid g, int i, ref SP_DEVICE_INTERFACE_DATA d);
  [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA d, IntPtr detail, int size, out int need, IntPtr info);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disp, uint flags, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DeviceIoControl(IntPtr h, uint code, IntPtr inBuf, int inSize, IntPtr outBuf, int outSize, out int ret, IntPtr ov);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetOverlappedResult(IntPtr h, IntPtr ov, out int n, bool wait);
  [DllImport("kernel32.dll")] static extern IntPtr CreateEvent(IntPtr a, bool manual, bool initial, IntPtr name);
  [DllImport("kernel32.dll")] static extern bool ResetEvent(IntPtr e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  const uint PLUGIN = 0x2AA004, UNPLUG = 0x2AA008, CHECK = 0x2AA00C, WAIT_READY = 0x2AA010, NOTIFY = 0x2AE804, REPORT = 0x2AA808;
  static IntPtr dev = IntPtr.Zero;
  static uint[] serial = new uint[4];
  static readonly object outLock = new object();

  public static void Say(string s) { lock (outLock) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  // One synchronous call on the overlapped handle: its own buffer and event.
  static bool Call(uint code, int[] words, int size, out byte[] reply) {
    reply = null;
    IntPtr buf = Marshal.AllocHGlobal(size), ov = Marshal.AllocHGlobal(32), ev = CreateEvent(IntPtr.Zero, true, false, IntPtr.Zero);
    try {
      for (int i = 0; i < size; i++) Marshal.WriteByte(buf, i, 0);
      for (int i = 0; i < words.Length; i++) Marshal.WriteInt32(buf, i * 4, words[i]);
      for (int i = 0; i < 32; i++) Marshal.WriteByte(ov, i, 0);
      Marshal.WriteIntPtr(ov, 24, ev);
      int n;
      bool ok = DeviceIoControl(dev, code, buf, size, buf, size, out n, ov);
      if (!ok && Marshal.GetLastWin32Error() == 997) ok = GetOverlappedResult(dev, ov, out n, true);
      if (ok) { reply = new byte[size]; Marshal.Copy(buf, reply, 0, size); }
      return ok;
    } finally { CloseHandle(ev); Marshal.FreeHGlobal(ov); Marshal.FreeHGlobal(buf); }
  }

  public static string Connect() {
    if (dev != IntPtr.Zero) return "ok";
    Guid g = new Guid("96E42B22-F5E9-42F8-B043-ED0F932F014F");
    IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, 0x12); // PRESENT | DEVICEINTERFACE
    if (set == new IntPtr(-1)) return "driver";
    try {
      var d = new SP_DEVICE_INTERFACE_DATA(); d.cbSize = Marshal.SizeOf(d);
      for (int i = 0; SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref d); i++) {
        int need; SetupDiGetDeviceInterfaceDetail(set, ref d, IntPtr.Zero, 0, out need, IntPtr.Zero);
        IntPtr detail = Marshal.AllocHGlobal(need);
        try {
          Marshal.WriteInt32(detail, IntPtr.Size == 8 ? 8 : 6);
          if (!SetupDiGetDeviceInterfaceDetail(set, ref d, detail, need, out need, IntPtr.Zero)) continue;
          string path = Marshal.PtrToStringUni(new IntPtr(detail.ToInt64() + 4));
          // GENERIC_READ|WRITE, share read|write, OPEN_EXISTING, NORMAL|NO_BUFFERING|WRITE_THROUGH|OVERLAPPED
          IntPtr h = CreateFile(path, 0xC0000000, 3, IntPtr.Zero, 3, 0x80 | 0x20000000 | 0x80000000 | 0x40000000, IntPtr.Zero);
          if (h == new IntPtr(-1)) continue;
          dev = h;
          byte[] r;
          if (Call(CHECK, new int[] { 8, 1 }, 8, out r)) return "ok";
          CloseHandle(h); dev = IntPtr.Zero;
        } finally { Marshal.FreeHGlobal(detail); }
      }
    } finally { SetupDiDestroyDeviceInfoList(set); }
    return "driver";
  }

  static bool Plug(int i) {
    if (serial[i] != 0) return true;
    if (Connect() != "ok") return false;
    for (uint s = 1; s < 32; s++) {
      byte[] r;
      // Size 16, serial, Xbox360Wired (0), vendor 0x045E / product 0x028E.
      if (!Call(PLUGIN, new int[] { 16, (int)s, 0, 0x028E045E }, 16, out r)) continue;
      Call(WAIT_READY, new int[] { 8, (int)s }, 8, out r); // older drivers don't know it; fine
      serial[i] = s;
      int slot = i; uint ser = s;
      var t = new Thread(() => Notify(slot, ser)); t.IsBackground = true; t.Start();
      return true;
    }
    return false;
  }

  // Rumble from the game, for as long as the pad is plugged in.
  static void Notify(int i, uint s) {
    while (serial[i] == s && dev != IntPtr.Zero) {
      byte[] r;
      if (!Call(NOTIFY, new int[] { 12, (int)s }, 12, out r)) { Thread.Sleep(200); continue; }
      if (serial[i] == s) Say("rumble " + i + " " + r[8] + " " + r[9]);
    }
  }

  public static void Report(int i, int b, int lt, int rt, int lx, int ly, int rx, int ry) {
    if (i < 0 || i > 3) return;
    if (!Plug(i)) { Say("err " + i); return; }
    byte[] r;
    // Size 20, serial, then XUSB_REPORT: buttons (u16), triggers (2 bytes), four i16 sticks.
    Call(REPORT, new int[] { 20, (int)serial[i], (b & 0xFFFF) | ((lt & 0xFF) << 16) | ((rt & 0xFF) << 24), (lx & 0xFFFF) | (ly << 16), (rx & 0xFFFF) | (ry << 16) }, 20, out r);
  }

  public static void Unplug(int i) {
    if (i < 0 || i > 3 || serial[i] == 0) return;
    uint s = serial[i]; serial[i] = 0;
    byte[] r; Call(UNPLUG, new int[] { 8, (int)s }, 8, out r);
  }
}
`

const LOOP = `
Add-Type -TypeDefinition @'
${CS}
'@
[SbPad]::Say('ready ' + [SbPad]::Connect())
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split(' ')
  try {
    switch ($p[0]) {
      'pad' { [SbPad]::Report([int]$p[1], [int]$p[2], [int]$p[3], [int]$p[4], [int]$p[5], [int]$p[6], [int]$p[7], [int]$p[8]) }
      'unplug' { [SbPad]::Unplug([int]$p[1]) }
    }
  } catch { [SbPad]::Say('err ' + $_.Exception.Message) }
}
`
/** The same loop as a program of its own (Task Manager: "Switchboard controller bridge"). */
const MAIN = String.raw`
public static class Program {
  public static void Main() {
    var inv = System.Globalization.CultureInfo.InvariantCulture;
    SbPad.Say("ready " + SbPad.Connect());
    string line;
    while ((line = System.Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      try {
        switch (p[0]) {
          case "pad": SbPad.Report(int.Parse(p[1], inv), int.Parse(p[2], inv), int.Parse(p[3], inv), int.Parse(p[4], inv), int.Parse(p[5], inv), int.Parse(p[6], inv), int.Parse(p[7], inv), int.Parse(p[8], inv)); break;
          case "unplug": SbPad.Unplug(int.Parse(p[1], inv)); break;
        }
      } catch (System.Exception e) { SbPad.Say("err " + e.Message); }
    }
  }
}
`

export const PAD_HELPER: WinHelper = { file: 'Switchboard Controllers', title: 'Switchboard controller bridge', source: CS + MAIN, ps: LOOP }


/** Is ViGEmBus installed? Checked from the registry, without starting anything. */
export function padSupport(): Promise<PadSupport> {
  if (process.platform !== 'win32') return Promise.resolve('unsupported')
  return new Promise((resolve) =>
    execFile('reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\ViGEmBus'], { windowsHide: true, timeout: 4000 }, (err) => resolve(err ? 'driver' : 'ok'))
  )
}

/** The line the helper reads for one report. */
export function padCommand(p: PadState): string {
  return `pad ${p.i} ${p.b} ${p.lt} ${p.rt} ${p.lx} ${p.ly} ${p.rx} ${p.ry}`
}

export class Pads {
  private proc: ChildProcessWithoutNullStreams | null = null
  private plugged = new Set<number>()
  private buf = ''
  /** The game asked a pad to rumble (0–255 per motor). */
  onRumble: ((i: number, large: number, small: number) => void) | null = null
  /** The helper said the driver isn't there after all. */
  onMissing: (() => void) | null = null

  private helper(): ChildProcessWithoutNullStreams | null {
    if (process.platform !== 'win32') return null
    if (this.proc && this.proc.exitCode === null) return this.proc
    const p = spawnWinHelper(PAD_HELPER)
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (d: string) => {
      this.buf += d
      let nl: number
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim()
        this.buf = this.buf.slice(nl + 1)
        const [k, a, b, c] = line.split(' ')
        if (k === 'rumble') this.onRumble?.(Number(a), Number(b), Number(c))
        else if (k === 'ready' && a !== 'ok') this.onMissing?.()
      }
    })
    p.on('error', () => (this.proc = null))
    p.on('exit', () => {
      this.proc = null
      this.plugged.clear()
    })
    this.proc = p
    return p
  }

  update(p: PadState): void {
    if (!isPadState(p)) return
    const h = this.helper()
    if (!h) return
    this.plugged.add(p.i)
    h.stdin.write(padCommand(p) + '\n')
  }

  unplug(i: number): void {
    if (!this.plugged.delete(i) || i < 0 || i >= MAX_PADS) return
    this.proc?.stdin.write(`unplug ${i}\n`)
  }

  /** Unplug every pad (the viewer left); the helper stays warm for next time. */
  reset(): void {
    for (const i of [...this.plugged]) this.unplug(i)
  }

  close(): void {
    this.reset()
    this.proc?.stdin.end()
    this.proc = null
  }
}
