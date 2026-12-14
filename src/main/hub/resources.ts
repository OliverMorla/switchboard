import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import type { ResourceDisk, ResourceEnv, ResourceGpu, ResourceInfo, Room } from '../../shared/protocol'
import { spawnWinHelper, type WinHelper } from '../winhelper'
import { sensorInstalled, sensorTemp } from './cputemp'
import { diag } from './diag'
import { lineCpu, lineMemory, lineOwners, parseProcs, parsePs, PROC_LOOP, type CpuSeen, type Owners, type Proc, type Seen } from './line-memory'
import { GiB, parseMeminfo, runningDistro, wslMemNow } from './memory'
import { HID_TEMPS, hwmonTemp, linuxCpuTemp, MonitorApp, parseHidTemps, sane } from './temps'

/**
 * How busy this computer is: memory (Windows and WSL apart, each against its cap), processor,
 * graphics and disks. One sampler for everyone, and only while someone is watching or asks. On
 * Windows the numbers Node can't read come from one small helper that answers a line at a time, and
 * WSL's from one shell inside it, so a sample starts no process.
 */

const round1 = (n: number): number => Math.round(n * 10) / 10
const pct = (n: number): number => Math.max(0, Math.min(100, Math.round(n)))
const gb = (n: number): string => `${n >= 10 || Number.isInteger(n) ? Math.round(n) : n.toFixed(1)} GB`

// ── Is there room for another line? ─────────────────────────────────────────

/** An agent with its MCP servers takes about 1 GB; below this there's no room for one. */
export const FULL_GB = 1.5
/** Below this a line fits, but a build or a test run beside it may not. */
export const TIGHT_GB = 4

/** `size`: what the place may use in all, so a small one isn't called tight while it's mostly empty. */
export const roomFor = (freeGb: number, size: number): Room => (freeGb < FULL_GB ? 'full' : freeGb < Math.min(TIGHT_GB, size / 4) ? 'tight' : 'ok')

const WHERE: Record<string, string> = { Windows: 'on Windows', WSL: 'in WSL', macOS: 'on this Mac', Linux: 'on this computer' }

/** What limits the free memory, when it isn't simply the place's own size. */
type Limit = { by: 'cap'; capGb: number } | { by: 'computer' } | undefined

export function roomNote(room: Room, freeGb: number, name: string, limit?: Limit): string {
  const why = limit?.by === 'cap' ? ` under the ${gb(limit.capGb)} cap` : limit?.by === 'computer' ? ', because the whole computer is short of it' : ''
  const left = `${gb(freeGb)} of memory left ${WHERE[name] ?? 'there'}${why}`
  if (room === 'ok') return `Room for another line: ${left}.`
  if (room === 'tight') return `Getting full: ${left}. One more line fits, but a build or test run may not.`
  return `Nearly full: ${left}. Let a line finish, or stop one, before opening another.`
}

// ── Putting a sample together ───────────────────────────────────────────────

/** What a source reads, in GB. */
export interface Raw {
  totalGb: number
  availGb: number
  cpu?: number
  cpuTemp?: number
  cpuSensor?: 'off' | 'on'
  /** Tests: processors to count with. */
  cores?: number
  gpus: ResourceGpu[]
  disks: ResourceDisk[]
  /** WSL as seen from inside it. */
  wsl?: { totalGb: number; availGb: number }
  /** What WSL's virtual machine holds of the computer's memory (more than it uses: it gives caches back late). */
  wslHeldGb?: number
  /** Running programs, to add up what each line takes: the hub's own side, and inside WSL. */
  procs?: Proc[]
  wslProcs?: Proc[]
}

export interface Around {
  /** The hub's own side: "Windows", "macOS", "Linux", or "WSL" for a hub that runs in it. */
  name: string
  lines: { local: number; wsl: number }
  /** The cap on lines on Windows (0 = none) and what they've committed. */
  capGb: number
  capUsedGb?: number
  /** WSL's size in .wslconfig (0 = its own default); null without WSL. */
  wslCapGb: number | null
  /** The running lines, to say how much memory each takes. */
  owners?: Owners
}

/** Each running line's memory, MB. A line nothing was found for is left out rather than shown as 0. */
function perLine(raw: Raw, o: Owners, seen?: Seen): Record<string, number> {
  const sum = new Map<string, number>()
  const sides = [raw.procs && lineMemory(raw.procs, o, seen), raw.wslProcs && lineMemory(raw.wslProcs, { roots: new Map(), ids: o.ids })]
  for (const side of sides) for (const [id, kb] of side ?? []) sum.set(id, (sum.get(id) ?? 0) + kb)
  return Object.fromEntries([...sum].map(([id, kb]) => [id, Math.max(1, Math.round(kb / 1024))]))
}

/** A look at the processor older than this says what a line used for a while, not what it's using. */
const LOOK_MS = 60_000

/** Processor looks to compare with, one for each side. */
export interface CpuLooks {
  local?: CpuSeen
  wsl?: CpuSeen
  /** The last answer and the list it came from: some systems are asked less often than they're shown. */
  from?: Proc[]
  last?: Record<string, number>
}

/** Each running line's share of the computer's processor since the last look; only those that use some. */
function perLineCpu(raw: Raw, o: Owners, looks: CpuLooks, at: number): Record<string, number> {
  if (raw.procs && raw.procs === looks.from && looks.last) return looks.last
  const sum = new Map<string, number>()
  for (const [side, procs, owners] of [['local', raw.procs, o], ['wsl', raw.wslProcs, { roots: new Map(), ids: o.ids }]] as const) {
    if (!procs) continue
    const was = looks[side]
    const r = lineCpu(procs, lineOwners(procs, owners), was && at - was.at < LOOK_MS ? was : undefined, at, raw.cores ?? os.cpus().length)
    looks[side] = r.seen
    for (const [id, n] of r.cpu) sum.set(id, (sum.get(id) ?? 0) + n)
  }
  looks.from = raw.procs
  return (looks.last = Object.fromEntries([...sum].flatMap(([id, n]) => (n >= 0.5 ? [[id, pct(n)]] : []))))
}

export function buildInfo(raw: Raw, a: Around, at = Date.now(), seen?: Seen, looks?: CpuLooks): ResourceInfo {
  const envs: ResourceEnv[] = []
  {
    const left = Math.max(0, raw.availGb)
    const capLeft = a.capGb > 0 ? Math.max(0, a.capGb - (a.capUsedGb ?? 0)) : Infinity
    const freeGb = round1(Math.min(left, capLeft))
    const room = roomFor(freeGb, a.capGb > 0 ? Math.min(a.capGb, raw.totalGb) : raw.totalGb)
    envs.push({
      id: 'local',
      name: a.name,
      running: true,
      usedGb: round1(raw.totalGb - raw.availGb),
      totalGb: round1(raw.totalGb),
      ...(a.capGb > 0 ? { capGb: a.capGb, capUsedGb: round1(a.capUsedGb ?? 0) } : {}),
      freeGb,
      lines: a.lines.local,
      room,
      note: roomNote(room, freeGb, a.name, capLeft < left ? { by: 'cap', capGb: a.capGb } : undefined)
    })
  }
  if (a.wslCapGb !== null) {
    const running = !!raw.wsl || raw.wslHeldGb !== undefined
    const size = raw.wsl?.totalGb ?? (Math.min(a.wslCapGb || raw.totalGb / 2, raw.totalGb))
    const held = raw.wslHeldGb ?? 0
    const used = raw.wsl ? raw.wsl.totalGb - raw.wsl.availGb : Math.min(held, size)
    // WSL grows into the computer's memory: it can't have more than is left there, beyond what it
    // already holds and isn't using. Seen only from outside, what it holds is mostly old caches (no
    // lines run in it then), so that isn't counted as full.
    const busy = raw.wsl ? used : 0
    const inside = size - busy
    const outside = raw.availGb + Math.max(0, held - busy)
    const freeGb = round1(Math.max(0, Math.min(inside, outside)))
    const room = roomFor(freeGb, size)
    envs.push({
      id: 'wsl',
      name: 'WSL',
      running,
      usedGb: round1(used),
      totalGb: round1(size),
      ...(a.wslCapGb > 0 ? { capGb: a.wslCapGb, capUsedGb: round1(used) } : {}),
      freeGb,
      lines: a.lines.wsl,
      room,
      note: roomNote(room, freeGb, 'WSL', outside < inside && room !== 'ok' ? { by: 'computer' } : undefined)
    })
  }
  const lines = a.owners && (raw.procs || raw.wslProcs) ? perLine(raw, a.owners, seen) : undefined
  const cpuOf = looks && a.owners && (raw.procs || raw.wslProcs) ? perLineCpu(raw, a.owners, looks, at) : undefined
  return { at, ...(lines ? { lines } : {}), ...(cpuOf ? { lineCpu: cpuOf } : {}), ...(raw.cpuSensor ? { cpuSensor: raw.cpuSensor } : {}), ...(raw.cpu !== undefined ? { cpu: pct(raw.cpu) } : {}), ...(raw.cpuTemp !== undefined ? { cpuTemp: raw.cpuTemp } : {}), gpus: raw.gpus, disks: raw.disks, envs }
}

// ── Reading what the tools say ──────────────────────────────────────────────

type CpuTimes = { idle: number; all: number }
export function cpuTimes(cpus = os.cpus()): CpuTimes {
  const t = { idle: 0, all: 0 }
  for (const c of cpus) {
    t.idle += c.times.idle
    t.all += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq
  }
  return t
}
/** Percent busy between two looks; undefined when no time passed. */
export const cpuBetween = (a: CpuTimes, b: CpuTimes): number | undefined => (b.all > a.all ? Math.max(0, Math.min(100, 100 * (1 - (b.idle - a.idle) / (b.all - a.all)))) : undefined)

/** The Windows helper's answer: processor, graphics cards, drives, and what WSL's machine holds. */
export function parseWinSample(line: string): Pick<Raw, 'cpu' | 'gpus' | 'disks' | 'wslHeldGb' | 'procs'> | null {
  let j: { procs?: [number, number, number, number, number?][]; cpu?: number; gpus?: { name: string; pct: number; used: number; total: number; temp?: number }[]; disks?: { name: string; total: number; free: number; temp?: number }[]; wsl?: number }
  try {
    j = JSON.parse(line)
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  // Virtual displays list the same card again, idle and empty: keep the one that does the work.
  const cards = (j.gpus ?? []).filter((g, i, all) => g.used > 0 || g.pct > 0 || !all.some((x, k) => k !== i && x.name === g.name && (x.used > 0 || k < i)))
  return {
    ...(typeof j.cpu === 'number' ? { cpu: j.cpu } : {}),
    gpus: cards
      .sort((a, b) => b.total - a.total)
      .map((g) => ({
        name: g.name,
        pct: pct(g.pct),
        ...sane(g.temp),
        // Built-in graphics use the computer's own memory: their few hundred MB of "own" say nothing.
        ...(g.total >= 3 * GiB ? { usedGb: round1(g.used / GiB), totalGb: round1(g.total / GiB) } : {})
      })),
    disks: (j.disks ?? []).filter((d) => d.total > 0).map((d) => ({ name: d.name, usedGb: round1((d.total - d.free) / GiB), totalGb: round1(d.total / GiB), ...sane(d.temp) })),
    ...(typeof j.wsl === 'number' && j.wsl > 0 ? { wslHeldGb: round1(j.wsl / GiB) } : {}),
    ...(j.procs?.length ? { procs: j.procs.map(([pid, ppid, kb, at, ms]) => ({ pid, ppid, kb, at, ...(ms !== undefined ? { ms } : {}) })) } : {})
  }
}

/** A line of `nvidia-smi --query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits`. */
export function parseNvidia(line: string): { index: number; gpu: ResourceGpu } | null {
  const c = line.split(',').map((x) => x.trim())
  if (c.length < 6 || !/^\d+$/.test(c[0]!)) return null
  const n = (s: string | undefined): number | undefined => (s && /^[\d.]+$/.test(s) ? Number(s) : undefined)
  const [used, total, util, temp] = [n(c[c.length - 2]), n(c[c.length - 1]), n(c[c.length - 3]), n(c[c.length - 4])]
  return {
    index: Number(c[0]),
    gpu: {
      name: c.slice(1, -4).join(', '),
      ...(util !== undefined ? { pct: pct(util) } : {}),
      ...sane(temp),
      ...(used !== undefined && total ? { usedGb: round1(used / 1024), totalGb: round1(total / 1024) } : {})
    }
  }
}

/** macOS's `vm_stat`: what Activity Monitor counts as used (apps, wired and compressed), in GB. */
export function parseVmStat(text: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? NaN)
  const n = (k: string): number => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0)
  const pages = n('Anonymous pages') - n('Pages purgeable') + n('Pages wired down') + n('Pages occupied by compressor')
  return Number.isFinite(page) && pages > 0 ? (pages * page) / GiB : null
}

/** macOS's `ioreg -r -d 1 -w 0 -c IOAccelerator`. */
export function parseIoreg(text: string): ResourceGpu[] {
  return text
    .split(/^\+-o /m)
    .slice(1)
    .flatMap((t) => {
      const used = /"Device Utilization %"=(\d+)/.exec(t)?.[1]
      return used === undefined ? [] : [{ name: /"model"\s*=\s*<?"([^"]+)"/.exec(t)?.[1] ?? 'Graphics', pct: pct(Number(used)) }]
    })
}

// ── The Windows helper ──────────────────────────────────────────────────────

/**
 * Reads what Task Manager shows through Windows' performance counters (any brand of graphics card),
 * one JSON line for each line it's sent. It ends when the hub closes its input.
 */
const CS = String.raw`
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class SbRes {
  [StructLayout(LayoutKind.Sequential)] struct LUID { public uint Low; public int High; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct DESC1 { [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description; public uint VendorId, DeviceId, SubSysId, Revision; public UIntPtr DedicatedVideoMemory, DedicatedSystemMemory, SharedSystemMemory; public LUID Luid; public uint Flags; }
  // Only the methods used have their real shape; the rest keep the order of the interface.
  [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAdapter1 { void a1(); void a2(); void a3(); void a4(); void a5(); void a6(); void a7(); [PreserveSig] int GetDesc1(out DESC1 d); }
  [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFactory1 { void f1(); void f2(); void f3(); void f4(); void f5(); void f6(); void f7(); void f8(); void f9(); [PreserveSig] int EnumAdapters1(uint i, out IAdapter1 a); }
  [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid riid, out IFactory1 f);

  [StructLayout(LayoutKind.Explicit, Size = 16)] struct VALUE { [FieldOffset(0)] public uint Status; [FieldOffset(8)] public double Double; }
  [StructLayout(LayoutKind.Sequential)] struct ITEM { public IntPtr Name; public VALUE Value; }
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string src, IntPtr user, out IntPtr q);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr q, string path, IntPtr user, out IntPtr c);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr q);
  [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterValue(IntPtr c, uint fmt, IntPtr type, out VALUE v);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArrayW(IntPtr c, uint fmt, ref uint size, out uint count, IntPtr buf);
  const uint DOUBLE = 0x200, NOCAP100 = 0x8000, MORE_DATA = 0x800007D2;

  // The temperatures Task Manager shows: the card's from its driver (any brand), a drive's from itself.
  [StructLayout(LayoutKind.Sequential)] struct OPEN { public LUID Luid; public uint Handle; }
  [StructLayout(LayoutKind.Sequential)] struct ASK { public uint Handle; public int Type; public IntPtr Data; public uint Size; }
  [StructLayout(LayoutKind.Sequential)] struct PERF { public uint Phys; public ulong MemHz, MemMax, MemMaxOc, MemBw, PcieBw; public uint Fan, Power, Temp; public byte Over; }
  [DllImport("gdi32.dll")] static extern int D3DKMTOpenAdapterFromLuid(ref OPEN o);
  [DllImport("gdi32.dll")] static extern int D3DKMTQueryAdapterInfo(ref ASK a);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sec, uint how, uint flags, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle h, uint code, byte[] i, int il, byte[] o, int ol, out int n, IntPtr x);

  static double GpuTemp(uint handle) {
    if (handle == 0) return 0;
    int size = Marshal.SizeOf(typeof(PERF));
    IntPtr b = Marshal.AllocHGlobal(size);
    try {
      for (int i = 0; i < size; i++) Marshal.WriteByte(b, i, 0);
      var a = new ASK { Handle = handle, Type = 62, Data = b, Size = (uint)size };
      return D3DKMTQueryAdapterInfo(ref a) == 0 ? ((PERF)Marshal.PtrToStructure(b, typeof(PERF))).Temp / 10.0 : 0;
    } catch { return 0; } finally { Marshal.FreeHGlobal(b); }
  }

  sealed class Heat { public double Temp; public int At, Fails; }
  static readonly Dictionary<string, Heat> heat = new Dictionary<string, Heat>();
  // No rights are asked for (access 0), so it works without an administrator. Every ten seconds is plenty.
  static double DiskTemp(string drive) {
    Heat t;
    if (!heat.TryGetValue(drive, out t)) heat[drive] = t = new Heat { At = Environment.TickCount - 20000 };
    if (t.Fails >= 3 || unchecked(Environment.TickCount - t.At) < 10000) return t.Temp;
    t.At = Environment.TickCount; t.Temp = 0;
    try {
      using (var h = CreateFileW(@"\\.\" + drive, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
        if (h.IsInvalid) { t.Fails++; return 0; }
        int n; var o = new byte[560]; var q = new byte[560];
        // STORAGE_PROPERTY_QUERY: the device's NVMe health page (SMART, log page 2), temperature in kelvin at byte 1.
        BitConverter.GetBytes(50).CopyTo(q, 0); BitConverter.GetBytes(3).CopyTo(q, 8); BitConverter.GetBytes(2).CopyTo(q, 12); BitConverter.GetBytes(2).CopyTo(q, 16); BitConverter.GetBytes(40).CopyTo(q, 24); BitConverter.GetBytes(512).CopyTo(q, 28);
        if (DeviceIoControl(h, 0x2D1400, q, q.Length, o, o.Length, out n, IntPtr.Zero) && n > 51) t.Temp = BitConverter.ToUInt16(o, 49) - 273;
        if (t.Temp <= 0 || t.Temp > 120) {
          // Others (SATA): StorageDeviceTemperatureProperty, degrees of the first sensor.
          t.Temp = 0; q = new byte[12]; BitConverter.GetBytes(52).CopyTo(q, 0); o = new byte[512];
          if (DeviceIoControl(h, 0x2D1400, q, q.Length, o, o.Length, out n, IntPtr.Zero) && n >= 28 && BitConverter.ToUInt16(o, 12) > 0) t.Temp = BitConverter.ToInt16(o, 26);
        }
      }
    } catch { }
    if (t.Temp > 0) t.Fails = 0; else t.Fails++;
    return t.Temp;
  }

  sealed class Gpu { public string Name; public uint Handle; public ulong Total; public double Used; public Dictionary<string, double> Engines = new Dictionary<string, double>(); }
  static IntPtr query, cpu, engines, memory;
  static readonly Dictionary<string, Gpu> gpus = new Dictionary<string, Gpu>();
  static int last;
  public static void Say(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }

  static void Adapters() {
    try {
      Guid id = typeof(IFactory1).GUID; IFactory1 f; IAdapter1 a;
      if (CreateDXGIFactory1(ref id, out f) != 0) return;
      for (uint i = 0; f.EnumAdapters1(i, out a) == 0; i++) {
        DESC1 d;
        // Flag 2: drawn by the processor (Microsoft Basic Render Driver).
        if (a.GetDesc1(out d) == 0 && (d.Flags & 2) == 0) {
          var o = new OPEN { Luid = d.Luid };
          try { if (D3DKMTOpenAdapterFromLuid(ref o) != 0) o.Handle = 0; } catch { o.Handle = 0; }
          gpus[string.Format("luid_0x{0:X8}_0x{1:X8}", d.Luid.High, d.Luid.Low)] = new Gpu { Name = d.Description, Handle = o.Handle, Total = d.DedicatedVideoMemory.ToUInt64() };
        }
        Marshal.ReleaseComObject(a);
      }
      Marshal.ReleaseComObject(f);
    } catch { }
  }

  public static string Init() {
    Adapters();
    if (PdhOpenQueryW(null, IntPtr.Zero, out query) != 0) { query = IntPtr.Zero; return "err"; }
    // "Utility" is the number Task Manager shows. The names are English on every Windows this way.
    PdhAddEnglishCounterW(query, @"\Processor Information(_Total)\% Processor Utility", IntPtr.Zero, out cpu);
    if (gpus.Count > 0) {
      PdhAddEnglishCounterW(query, @"\GPU Engine(*)\Utilization Percentage", IntPtr.Zero, out engines);
      PdhAddEnglishCounterW(query, @"\GPU Adapter Memory(*)\Dedicated Usage", IntPtr.Zero, out memory);
    }
    PdhCollectQueryData(query);
    last = Environment.TickCount;
    return "ok";
  }

  static void Each(IntPtr counter, Action<string, double> f) {
    if (counter == IntPtr.Zero) return;
    uint size = 0, n;
    if (PdhGetFormattedCounterArrayW(counter, DOUBLE | NOCAP100, ref size, out n, IntPtr.Zero) != MORE_DATA) return;
    IntPtr buf = Marshal.AllocHGlobal((int)size);
    try {
      if (PdhGetFormattedCounterArrayW(counter, DOUBLE | NOCAP100, ref size, out n, buf) != 0) return;
      int w = Marshal.SizeOf(typeof(ITEM));
      for (int i = 0; i < n; i++) {
        var it = (ITEM)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + (long)i * w), typeof(ITEM));
        if (it.Value.Status <= 1) f(Marshal.PtrToStringUni(it.Name), it.Value.Double);
      }
    } finally { Marshal.FreeHGlobal(buf); }
  }

  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int cls, IntPtr buf, int size, out int need);
  static int room = 1 << 20;
  // Every program in one call, as Task Manager reads them: [id, parent, own memory kB, start, processor time ms]. The
  // offsets are SYSTEM_PROCESS_INFORMATION's on 64-bit Windows.
  static void Procs(StringBuilder o) {
    if (IntPtr.Size != 8) return;
    IntPtr buf = IntPtr.Zero;
    try {
      int need = 0, r = -1;
      for (int i = 0; i < 5; i++) {
        buf = Marshal.AllocHGlobal(room);
        r = NtQuerySystemInformation(5, buf, room, out need);
        if (r == 0) break;
        Marshal.FreeHGlobal(buf); buf = IntPtr.Zero;
        // 0xC0000004: the buffer is too small.
        if (r != unchecked((int)0xC0000004)) return;
        room = Math.Max(room * 2, need + 65536);
      }
      if (r != 0) return;
      o.Append(",\"procs\":[");
      string sep = "";
      for (long at = buf.ToInt64(); ; ) {
        var p = new IntPtr(at);
        long id = Marshal.ReadInt64(p, 80);
        if (id > 4) {
          // Tenths of a second are plenty to tell a reused id apart, and keep the numbers short.
          o.Append(sep).Append('[').Append(N(id)).Append(',').Append(N(Marshal.ReadInt64(p, 88))).Append(',').Append(N(Marshal.ReadInt64(p, 8) / 1024)).Append(',').Append(N(Marshal.ReadInt64(p, 32) / 1000000)).Append(',').Append(N((Marshal.ReadInt64(p, 40) + Marshal.ReadInt64(p, 48)) / 10000)).Append(']');
          sep = ",";
        }
        int next = Marshal.ReadInt32(p, 0);
        if (next == 0) break;
        at += next;
      }
      o.Append(']');
    } finally { if (buf != IntPtr.Zero) Marshal.FreeHGlobal(buf); }
  }

  static string Str(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s.Trim()) { if (c == '"' || c == '\\') b.Append('\\'); if (c >= ' ') b.Append(c); }
    return b.Append('"').ToString();
  }
  static string N(double v) { return Math.Round(v, 1).ToString(CultureInfo.InvariantCulture); }
  static string N(long v) { return v.ToString(CultureInfo.InvariantCulture); }

  public static string Sample() {
    // Percentages are over the time since the last look: give the first one something to measure.
    int since = unchecked(Environment.TickCount - last);
    if (since >= 0 && since < 500) Thread.Sleep(500 - since);
    var o = new StringBuilder("{");
    foreach (var g in gpus.Values) { g.Used = 0; g.Engines.Clear(); }
    if (query != IntPtr.Zero && PdhCollectQueryData(query) == 0) {
      VALUE v;
      if (cpu != IntPtr.Zero && PdhGetFormattedCounterValue(cpu, DOUBLE, IntPtr.Zero, out v) == 0 && v.Status <= 1) o.Append("\"cpu\":").Append(N(Math.Min(100, v.Double))).Append(',');
      // "pid_4_luid_0x00000000_0x0000C8F1_phys_0_eng_0_engtype_3D": each engine's use, over every program.
      Each(engines, (name, x) => {
        int l = name.IndexOf("luid_"), e = name.IndexOf("_phys_"); Gpu g;
        if (l < 0 || e < l || !gpus.TryGetValue(name.Substring(l, e - l), out g)) return;
        string k = name.Substring(e); double had; g.Engines.TryGetValue(k, out had); g.Engines[k] = had + x;
      });
      Each(memory, (name, x) => {
        int e = name.IndexOf("_phys_"); Gpu g;
        if (e > 0 && gpus.TryGetValue(name.Substring(0, e), out g)) g.Used += x;
      });
    }
    last = Environment.TickCount;
    o.Append("\"gpus\":[");
    string sep = "";
    foreach (var g in gpus.Values) {
      // Like Task Manager: the busiest engine is how busy the card is.
      double top = 0; foreach (double x in g.Engines.Values) top = Math.Max(top, x);
      o.Append(sep).Append("{\"name\":").Append(Str(g.Name)).Append(",\"pct\":").Append(N(Math.Min(100, top))).Append(",\"used\":").Append(N((long)g.Used)).Append(",\"total\":").Append(N((long)g.Total)).Append(",\"temp\":").Append(N(GpuTemp(g.Handle))).Append('}');
      sep = ",";
    }
    o.Append("],\"disks\":[");
    sep = "";
    string system = Path.GetPathRoot(Environment.SystemDirectory);
    var drives = new List<DriveInfo>(DriveInfo.GetDrives());
    drives.Sort((a, b) => a.Name == b.Name ? 0 : a.Name == system ? -1 : b.Name == system ? 1 : string.CompareOrdinal(a.Name, b.Name));
    foreach (var d in drives) {
      try {
        // Fixed only: asking a network drive that's away would hang.
        if (d.DriveType != DriveType.Fixed || !d.IsReady) continue;
        o.Append(sep + "{\"name\":" + Str(d.Name.TrimEnd('\\')) + ",\"total\":" + N(d.TotalSize) + ",\"free\":" + N(d.TotalFreeSpace) + ",\"temp\":" + N(DiskTemp(d.Name.TrimEnd('\\'))) + "}");
        sep = ",";
      } catch { }
    }
    o.Append(']');
    try {
      long held = 0;
      foreach (string n in new string[] { "vmmemWSL", "vmmem" })
        foreach (var p in System.Diagnostics.Process.GetProcessesByName(n)) { held += p.WorkingSet64; p.Dispose(); }
      if (held > 0) o.Append(",\"wsl\":").Append(N(held));
    } catch { }
    int good = o.Length;
    try { Procs(o); } catch { o.Length = good; }
    return o.Append('}').ToString();
  }
}
`

const LOOP = `
Add-Type -TypeDefinition @'
${CS}
'@
[void][SbRes]::Init()
while ($null -ne [Console]::In.ReadLine()) { try { [SbRes]::Say([SbRes]::Sample()) } catch { [SbRes]::Say('{}') } }
`
const MAIN = String.raw`
public static class Program {
  public static void Main() {
    SbRes.Init();
    while (System.Console.In.ReadLine() != null) { try { SbRes.Say(SbRes.Sample()); } catch (System.Exception) { SbRes.Say("{}"); } }
  }
}
`
export const RESOURCES_HELPER: WinHelper = { file: 'Switchboard Resources', title: 'Switchboard resource readings', source: CS + MAIN, ps: LOOP }

/** A program that answers each line with a line. Started on the first question, again after it dies (not at once). */
export class Asker {
  private proc?: ChildProcess
  private buf = ''
  private waiting: { done: (s: string | null) => void; timer: NodeJS.Timeout }[] = []
  private notBefore = 0

  constructor(
    private start: () => Promise<ChildProcess | null> | ChildProcess | null,
    private retryMs = 30_000
  ) {}

  async ask(ms = 8000, question = ''): Promise<string | null> {
    if (!this.proc) {
      if (Date.now() < this.notBefore) return null
      this.notBefore = Date.now() + this.retryMs
      const p = await Promise.resolve(this.start()).catch(() => null)
      if (!p?.stdin || !p.stdout) return null
      this.proc = p
      this.buf = ''
      p.stdin.on('error', () => {})
      p.stdout.setEncoding('utf8')
      p.stdout.on('data', (d: string) => {
        if (this.proc !== p) return
        this.buf += d
        for (let nl = this.buf.indexOf('\n'); nl >= 0; nl = this.buf.indexOf('\n')) {
          const line = this.buf.slice(0, nl).trim()
          this.buf = this.buf.slice(nl + 1)
          const w = line ? this.waiting.shift() : undefined
          if (!w) continue
          clearTimeout(w.timer)
          w.done(line)
        }
      })
      const gone = (): void => void (this.proc === p && this.drop())
      p.on('error', gone)
      p.on('exit', gone)
    }
    const p = this.proc
    return new Promise((done) => {
      // Too late: its answer would be taken for the next one's, so start over.
      const timer = setTimeout(() => this.stop(), ms)
      this.waiting.push({ done, timer })
      p.stdin!.write(`${question}\n`)
    })
  }

  private drop(): void {
    this.proc = undefined
    for (const w of this.waiting.splice(0)) {
      clearTimeout(w.timer)
      w.done(null)
    }
  }

  /** End the program (it can be asked again later). */
  stop(quick = false): void {
    const p = this.proc
    if (quick) this.notBefore = 0
    if (!p) return
    this.drop()
    p.stdin?.end()
    p.kill()
  }
}

// ── Where the numbers come from ─────────────────────────────────────────────

export interface Source {
  sample(o: { wslLines: number; asked: boolean }): Promise<Raw>
  stop(): void
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const capture = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 4000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_e, out) => resolve(String(out ?? ''))))

/** Percent of the processor used since the last call (the first one waits a moment to have something to measure). */
class Cpu {
  private prev?: CpuTimes
  async read(): Promise<number | undefined> {
    if (!this.prev) {
      this.prev = cpuTimes()
      await sleep(400)
    }
    const now = cpuTimes()
    const v = cpuBetween(this.prev, now)
    this.prev = now
    return v
  }
  reset(): void {
    this.prev = undefined
  }
}

/** Linux file systems that live in memory, not on a drive: tmpfs and ramfs. */
const IN_MEMORY = new Set([0x01021994, 0x858458f6])

/** Used and total space the way `df` counts it (space only root may use is neither); null for what isn't a drive. */
export async function disk(dir: string, name: string): Promise<Raw['disks'][number] | null> {
  try {
    const s = await fs.promises.statfs(dir)
    if (process.platform === 'linux' && IN_MEMORY.has(s.type)) return null
    const used = (s.blocks - s.bfree) * s.bsize
    const total = used + s.bavail * s.bsize
    return total > 0 ? { name, usedGb: round1(used / GiB), totalGb: round1(total / GiB) } : null
  } catch {
    return null
  }
}
const some = <T>(list: (T | null)[]): T[] => list.filter((x): x is T => x !== null)

class WindowsSource implements Source {
  private cpu = new Cpu()
  private helper = new Asker(() => spawnWinHelper(RESOURCES_HELPER))
  private monitor = new MonitorApp()
  private wsl = new Asker(async () => {
    const distro = await runningDistro()
    return distro ? spawn('wsl.exe', ['-d', distro, '-e', 'sh', '-c', PROC_LOOP], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }) : null
  })

  async sample({ wslLines, asked }: { wslLines: number; asked: boolean }): Promise<Raw> {
    // The shell in WSL would keep it from ever shutting down, so it's only there while lines are.
    // Without them, what its machine holds is enough to show; someone who asks gets a single look.
    if (!wslLines) this.wsl.stop(true)
    const [line, cpu, cpuTemp, inside] = await Promise.all([this.helper.ask(), this.cpu.read(), sensorTemp().then((t) => t ?? this.monitor.cpuTemp()), wslLines ? this.wsl.ask(8000, 'p') : asked ? wslMemNow() : undefined])
    const wsl = typeof inside === 'string' ? parseWslLine(inside) : (inside ?? undefined)
    const wslProcs = typeof inside === 'string' ? parseProcs(inside) : undefined
    const h = line ? parseWinSample(line) : null
    return {
      totalGb: os.totalmem() / GiB,
      availGb: os.freemem() / GiB,
      cpu: h?.cpu ?? cpu,
      ...(cpuTemp !== undefined ? { cpuTemp } : {}),
      cpuSensor: cpuTemp !== undefined || sensorInstalled() ? 'on' : 'off',
      gpus: h?.gpus ?? [],
      disks: h?.disks?.length ? h.disks : some([await disk(`${process.env.SystemDrive ?? 'C:'}\\`, process.env.SystemDrive ?? 'C:')]),
      ...(wsl ? { wsl } : {}),
      ...(h?.wslHeldGb !== undefined ? { wslHeldGb: h.wslHeldGb } : {}),
      ...(h?.procs ? { procs: h.procs } : {}),
      ...(wslProcs ? { wslProcs } : {})
    }
  }

  stop(): void {
    this.helper.stop(true)
    this.wsl.stop(true)
    this.cpu.reset()
  }
}

export function parseWslLine(line: string | null): { totalGb: number; availGb: number } | undefined {
  const m = /^(\d+) (\d+)(?= |$)/.exec(line ?? '')
  return m ? { totalGb: Number(m[1]) / 1024 ** 2, availGb: Number(m[2]) / 1024 ** 2 } : undefined
}

class LinuxSource implements Source {
  private cpu = new Cpu()
  private smi?: ChildProcess
  private smiAfter = 0
  private cards = new Map<number, ResourceGpu>()
  private procs = new Asker(() => spawn('sh', ['-c', PROC_LOOP], { stdio: ['pipe', 'pipe', 'ignore'] }))

  /** NVIDIA: one `nvidia-smi` that keeps printing. */
  private nvidia(): void {
    if (this.smi || Date.now() < this.smiAfter) return
    this.smiAfter = Date.now() + 60_000
    const bin = ['/usr/lib/wsl/lib/nvidia-smi', '/usr/bin/nvidia-smi'].find((f) => fs.existsSync(f))
    if (!bin) return
    const p = spawn(bin, ['--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits', '-l', '3'], { stdio: ['ignore', 'pipe', 'ignore'] })
    this.smi = p
    let buf = ''
    p.stdout!.setEncoding('utf8')
    p.stdout!.on('data', (d: string) => {
      const lines = (buf + d).split('\n')
      buf = lines.pop()!
      for (const l of lines) {
        const g = parseNvidia(l)
        if (g && this.smi === p) this.cards.set(g.index, g.gpu)
      }
    })
    const gone = (): void => {
      if (this.smi !== p) return
      this.smi = undefined
      this.cards.clear()
    }
    p.on('error', gone)
    p.on('exit', gone)
  }

  /** AMD cards say it in /sys. */
  private amd(): ResourceGpu[] {
    const read = (f: string): number | undefined => {
      try {
        return Number(fs.readFileSync(f, 'utf8'))
      } catch {
        return undefined
      }
    }
    let cards: string[] = []
    try {
      cards = fs.readdirSync('/sys/class/drm').filter((n) => /^card\d+$/.test(n))
    } catch {
      return []
    }
    return cards.flatMap((n) => {
      const d = `/sys/class/drm/${n}/device`
      const busy = read(`${d}/gpu_busy_percent`)
      const total = read(`${d}/mem_info_vram_total`)
      const used = read(`${d}/mem_info_vram_used`)
      if (busy === undefined) return []
      return [{ name: 'AMD graphics', pct: pct(busy), ...sane(hwmonTemp(`${d}/hwmon`)), ...(total && used !== undefined && total >= 3 * GiB ? { usedGb: round1(used / GiB), totalGb: round1(total / GiB) } : {}) }]
    })
  }

  async sample(): Promise<Raw> {
    const first = !this.smi
    this.nvidia()
    const [cpu, programs] = await Promise.all([this.cpu.read(), this.procs.ask(8000, 'p').then(parseProcs)])
    // Its first line takes a moment.
    for (let i = 0; first && this.smi && !this.cards.size && i < 10; i++) await sleep(100)
    const m = parseMeminfo(fs.readFileSync('/proc/meminfo', 'utf8'))
    const cpuTemp = linuxCpuTemp()
    const seen = new Set<number>()
    const places = [['/', '/'], [os.homedir(), os.homedir()], ...(inWsl() ? [['/mnt/c', 'C:']] : [])].filter(([d]) => {
      try {
        const dev = fs.statSync(d!).dev
        return !seen.has(dev) && !!seen.add(dev)
      } catch {
        return false
      }
    })
    return {
      totalGb: m?.totalGb ?? os.totalmem() / GiB,
      availGb: m?.availGb ?? os.freemem() / GiB,
      cpu,
      ...(cpuTemp !== undefined ? { cpuTemp } : {}),
      gpus: [...[...this.cards.entries()].sort((a, b) => a[0] - b[0]).map(([, g]) => g), ...this.amd()],
      disks: some(await Promise.all(places.map(([d, n]) => disk(d!, n!)))),
      ...(programs ? { procs: programs } : {})
    }
  }

  stop(): void {
    const p = this.smi
    this.smi = undefined
    this.smiAfter = 0
    this.cards.clear()
    p?.kill()
    this.procs.stop(true)
    this.cpu.reset()
  }
}

/** macOS has no tool that keeps answering: four small ones per sample, at most every ten seconds. */
class MacSource implements Source {
  private cpu = new Cpu()
  private slow?: { at: number; usedGb: number | null; gpus: ResourceGpu[]; procs: Proc[]; heat: ReturnType<typeof parseHidTemps> }

  async sample(): Promise<Raw> {
    const totalGb = os.totalmem() / GiB
    if (!this.slow || Date.now() - this.slow.at > 10_000) {
      const [vm, io, ps, hid] = await Promise.all([capture('/usr/bin/vm_stat', []), capture('/usr/sbin/ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']), capture('/bin/ps', ['-axo', 'pid=,ppid=,rss=,time=']), process.arch === 'arm64' ? capture('/usr/bin/osascript', ['-l', 'JavaScript', '-e', HID_TEMPS]) : ''])
      this.slow = { at: Date.now(), usedGb: parseVmStat(vm), gpus: parseIoreg(io), procs: parsePs(ps), heat: parseHidTemps(hid) }
    }
    const { usedGb, gpus, procs, heat } = this.slow
    const drive = await disk('/', 'Macintosh HD')
    return {
      totalGb,
      availGb: usedGb === null ? os.freemem() / GiB : Math.max(0, totalGb - usedGb),
      cpu: await this.cpu.read(),
      ...(heat.chip !== undefined ? { cpuTemp: heat.chip } : {}),
      // Processor and graphics are one chip; only the first Apple chips gave the graphics part its own sensor.
      gpus: gpus.map((g, i) => (i ? g : { ...g, ...sane(heat.gpu ?? heat.chip) })),
      disks: some([drive && { ...drive, ...sane(heat.disk) }]),
      ...(procs.length ? { procs } : {})
    }
  }

  stop(): void {
    this.slow = undefined
    this.cpu.reset()
  }
}

let wslHub: boolean | undefined
/** This hub itself runs inside WSL. */
const inWsl = (): boolean => (wslHub ??= process.platform === 'linux' && /microsoft/i.test(os.release()))

const sourceFor = (platform: NodeJS.Platform): Source => (platform === 'win32' ? new WindowsSource() : platform === 'darwin' ? new MacSource() : new LinuxSource())
export const placeName = (platform: NodeJS.Platform = process.platform, wsl = inWsl()): string => (platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : wsl ? 'WSL' : 'Linux')

// ── The sampler ─────────────────────────────────────────────────────────────

/** Samples while someone watches or just asked, and stops everything it started soon after. */
export class ResourceMonitor<W extends object = object> {
  private watchers = new Map<W, (i: ResourceInfo) => void>()
  private last?: ResourceInfo
  private now?: Promise<ResourceInfo>
  private looping = false
  private seen: Seen = new Map()
  private looks: CpuLooks = {}
  /** Readings in a row with the processor full, and when that was last put in the log. */
  private full = 0
  private fullSaid = 0
  private timer?: NodeJS.Timeout
  private rest?: NodeJS.Timeout
  private closed = false
  private source: Source

  constructor(
    private around: () => Promise<Around> | Around,
    private o: { every?: number | (() => number); linger?: number; source?: Source } = {}
  ) {
    this.source = o.source ?? sourceFor(process.platform)
  }

  private get every(): number {
    const e = this.o.every ?? 3000
    return typeof e === 'function' ? e() : e
  }

  private take(asked: boolean): Promise<ResourceInfo> {
    return (this.now ??= (async () => {
      try {
        const a = await this.around()
        this.last = buildInfo(await this.source.sample({ wslLines: a.lines.wsl, asked }), a, Date.now(), this.seen, this.looks)
        this.noteFull(this.last)
        return this.last
      } finally {
        this.now = undefined
      }
    })())
  }

  /** For "why was it slow then?": the processor was full, and these lines kept it busy. */
  private noteFull(i: ResourceInfo): void {
    this.full = (i.cpu ?? 0) >= 95 ? this.full + 1 : 0
    if (this.full < 5 || i.at - this.fullSaid < 10 * 60_000) return
    this.fullSaid = i.at
    diag.info('computer', `the processor is at ${i.cpu}%`, { lines: Object.fromEntries(Object.entries(i.lineCpu ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 5)), temp: i.cpuTemp })
  }

  /**
   * One reading, always a new one: whoever asks may have just opened a line, and a watcher's sample
   * may not have looked inside WSL.
   */
  async read(busy = false): Promise<ResourceInfo> {
    await this.now?.catch(() => {})
    try {
      const i = await this.take(true)
      // What each line uses of the processor takes two looks.
      if (!busy || i.cpu === undefined || Object.keys(i.lineCpu ?? {}).length) return i
      await new Promise((r) => setTimeout(r, 1000))
      return await this.take(true)
    } finally {
      this.settle()
    }
  }

  /** Every program of a line on the computer's own side (not in WSL). */
  async programs(): Promise<number[]> {
    try {
      const a = await this.around()
      const { procs } = await this.source.sample({ wslLines: a.lines.wsl, asked: false })
      return procs && a.owners ? [...lineOwners(procs, a.owners, this.seen)].flatMap(([pid, who]) => (who ? [pid] : [])) : []
    } finally {
      this.settle()
    }
  }

  watch(who: W, send: (i: ResourceInfo) => void): void {
    this.watchers.set(who, send)
    if (this.last && Date.now() - this.last.at < this.every * 2) send(this.last)
    clearTimeout(this.rest)
    if (!this.looping) void this.loop()
  }

  unwatch(who: W): void {
    if (this.watchers.delete(who)) this.settle()
  }

  private async loop(): Promise<void> {
    this.looping = true
    while (this.watchers.size && !this.closed) {
      const i = await this.take(false).catch(() => undefined)
      if (i) for (const send of this.watchers.values()) send(i)
      await new Promise<void>((r) => (this.timer = setTimeout(r, this.every)))
    }
    this.looping = false
  }

  /** Nobody left: keep the helpers a little (an agent often asks twice), then end them. */
  private settle(): void {
    clearTimeout(this.rest)
    if (this.watchers.size || this.closed) return
    this.rest = setTimeout(() => !this.watchers.size && this.source.stop(), this.o.linger ?? 20_000)
    this.rest.unref()
  }

  close(): void {
    this.closed = true
    this.watchers.clear()
    clearTimeout(this.timer)
    clearTimeout(this.rest)
    this.source.stop()
  }
}
