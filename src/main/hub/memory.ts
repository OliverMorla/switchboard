import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MEMORY_STEPS, type MemoryInfo } from '../../shared/protocol'
import { spawnWinHelper, type WinHelper } from '../winhelper'

/**
 * A ceiling on the memory agents may take, so the rest of the computer (a game, say) always has
 * room. Two parts, both hard limits enforced by Windows itself:
 *
 * - Lines that run on Windows go into one job object with a commit limit for all of them
 *   together. Their child processes join it as they start, so an agent's tools count too. At the
 *   limit, the next allocation fails (the agent reports it's out of memory) instead of Windows
 *   paging the whole computer to a crawl.
 * - Lines in WSL run in WSL's virtual machine, whose size `.wslconfig` sets (`[wsl2] memory=`).
 *   That caps everything in WSL, and takes effect the next time WSL starts.
 */

export const GiB = 1024 ** 3
export const CAP_STEPS = MEMORY_STEPS

const round1 = (n: number): number => Math.round(n * 10) / 10

/** A size as WSL writes it (`32GB`, `512MB`, `8G`), in GB; null when it isn't one. */
export function parseSize(v: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?\s*$/i.exec(v)
  if (!m) return null
  const n = Number(m[1])
  const unit = m[2]!.toLowerCase()
  // A bare number is bytes.
  const gb = unit === 't' ? n * 1024 : unit === 'g' ? n : unit === 'm' ? n / 1024 : unit === 'k' ? n / 1024 ** 2 : n / GiB
  return round1(gb)
}

const SECTION = /^\s*\[([^\]]*)\]\s*$/
const MEMORY = /^\s*memory\s*=\s*(.*?)\s*(?:[#;].*)?$/i

/** Where a section (`[wsl2]`) starts and ends in .wslconfig's lines, or null when it has none. */
function sectionOf(lines: string[], name: string): { start: number; end: number } | null {
  const start = lines.findIndex((l) => SECTION.exec(l)?.[1]?.trim().toLowerCase() === name)
  if (start < 0) return null
  let end = start + 1
  while (end < lines.length && !SECTION.test(lines[end]!)) end++
  return { start, end }
}
const wsl2Section = (lines: string[]): { start: number; end: number } | null => sectionOf(lines, 'wsl2')

/** The `[wsl2] memory=` in .wslconfig, in GB: 0 when it isn't set (WSL then takes half the computer's). */
export function wslMemoryOf(text: string): number {
  const lines = text.split(/\r?\n/)
  const s = wsl2Section(lines)
  if (!s) return 0
  for (let i = s.start + 1; i < s.end; i++) {
    const m = MEMORY.exec(lines[i]!)
    if (m) return parseSize(m[1]!) ?? 0
  }
  return 0
}

/** Does [wsl2] have a memory= line, whatever it says? */
export function hasWslMemory(text: string): boolean {
  const lines = text.split(/\r?\n/)
  const s = wsl2Section(lines)
  return !!s && lines.slice(s.start + 1, s.end).some((l) => MEMORY.test(l))
}

/** .wslconfig with `[wsl2] memory=` set to `gb` (0 removes it), everything else as it was. */
export function withWslMemory(text: string, gb: number): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.length ? text.split(/\r?\n/) : []
  const value = `memory=${gb}GB`
  const s = wsl2Section(lines)
  if (s) {
    const body = lines.slice(s.start + 1, s.end)
    const at = body.findIndex((l) => MEMORY.test(l))
    // One line, where the first one was: a second memory= would say something else.
    const rest = body.filter((l) => !MEMORY.test(l))
    if (gb > 0) rest.splice(Math.max(0, at), 0, value)
    return [...lines.slice(0, s.start + 1), ...rest, ...lines.slice(s.end)].join(eol)
  }
  if (!(gb > 0)) return text
  // No [wsl2] yet: add it at the end, after a blank line if the file has anything.
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return [...lines, ...(lines.length ? [''] : []), '[wsl2]', value, ''].join(eol)
}

const RECLAIM = /^\s*autoMemoryReclaim\s*=/i

/**
 * .wslconfig with `[experimental] autoMemoryReclaim=dropCache`, unless it already says how WSL
 * gives memory back (whatever it says: that's someone's choice). dropCache is WSL's own default
 * today (learn.microsoft.com/windows/wsl/wsl-config); written down, it stays so if that changes.
 * Memory WSL only keeps as cache then goes back to Windows when WSL is idle, which is what the
 * shared budget counts.
 */
export function withReclaim(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.length ? text.split(/\r?\n/) : []
  const s = sectionOf(lines, 'experimental')
  if (s) {
    if (lines.slice(s.start + 1, s.end).some((l) => RECLAIM.test(l))) return text
    // Right after its last setting, before any blank lines that end the section.
    let at = s.end
    while (at > s.start + 1 && !lines[at - 1]!.trim()) at--
    return [...lines.slice(0, at), 'autoMemoryReclaim=dropCache', ...lines.slice(at)].join(eol)
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return [...lines, ...(lines.length ? [''] : []), '[experimental]', 'autoMemoryReclaim=dropCache', ''].join(eol)
}

/**
 * Is WSL still on an older size than the one in .wslconfig? WSL reports a little less than it was
 * given (the kernel keeps some), so only a clear difference counts.
 */
export function wslPending(capGb: number, nowGb: number | undefined, totalGb: number): boolean {
  if (nowGb === undefined) return false
  const want = capGb > 0 ? Math.min(capGb, totalGb) : totalGb / 2
  return Math.abs(nowGb - want) > Math.max(1.5, want * 0.06)
}

export const wslconfigFile = (): string => path.join(os.homedir(), '.wslconfig')

/**
 * .wslconfig's text: empty when there's no file. Any other failure throws, so a file that's there
 * but can't be read right now is never replaced by one with only our line. PowerShell and Notepad
 * can save it as UTF-16 (it starts with FF FE); it's written back the same way.
 */
function readConfig(f: string): { text: string; encoding: 'utf8' | 'utf16le' | 'latin1' } {
  let b: Buffer
  try {
    b = fs.readFileSync(f)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', encoding: 'utf8' }
    throw e
  }
  if (b[0] === 0xff && b[1] === 0xfe) return { text: b.toString('utf16le'), encoding: 'utf16le' }
  const text = b.toString('utf8')
  // Not UTF-8 (an old editor's accents in a comment): latin1 keeps every byte as it was.
  return Buffer.from(text).equals(b) ? { text, encoding: 'utf8' } : { text: b.toString('latin1'), encoding: 'latin1' }
}

/** WSL's size in .wslconfig, GB: 0 when it isn't set or can't be read. */
export function wslCapGb(file = wslconfigFile()): number {
  try {
    return wslMemoryOf(readConfig(file).text)
  } catch {
    return 0
  }
}

/**
 * The memory this computer was sold with: Windows reports a little less than that (61.4 of 64 GB,
 * say), because hardware keeps some. Rounded up to the next 4 GB.
 */
export const installedGb = (totalGb: number): number => Math.ceil(totalGb / 4) * 4

/**
 * The caps Switchboard starts with, until someone picks their own: 16 GB for lines on Windows and
 * 32 GB for WSL, made for a 64 GB computer, where they leave a quarter of it free.
 *
 * Smaller computers keep those proportions. Lines on Windows get a quarter of the memory, but at
 * least 8 GB (less stops ordinary builds) and never more than half. WSL already takes half by
 * itself, so below 64 GB `.wslconfig` is left alone (0).
 */
export const WINDOWS_DEFAULT_GB = 16
export const WSL_DEFAULT_GB = 32

export function windowsDefaultFor(totalGb: number): number {
  const all = installedGb(totalGb)
  const quarter = Math.floor(all / 4 / 4) * 4
  return Math.max(4, Math.min(WINDOWS_DEFAULT_GB, Math.max(8, quarter), Math.floor(all / 2 / 4) * 4))
}

export const wslDefaultFor = (totalGb: number): number => (installedGb(totalGb) >= WSL_DEFAULT_GB * 2 ? WSL_DEFAULT_GB : 0)

/**
 * The shared budget, for a PC with WSL: lines on Windows and WSL together get three quarters of the
 * memory it was sold with, on the steps Settings offers (48 GB of 64, 24 of 32, 12 of 16, 96 of 128).
 */
export function sharedDefaultFor(totalGb: number): number {
  const want = installedGb(totalGb) * 0.75
  return Math.max(4, ...MEMORY_STEPS.filter((n) => n > 0 && n <= want))
}

/** Lines on Windows always get at least this much of a shared budget, GB, however much WSL holds. */
export const SHARED_FLOOR_GB = 4

/**
 * The cap on lines on Windows under a shared budget: what WSL leaves of it now, in half-GB steps.
 * WSL can't be made smaller while it runs, so it's Windows' side that gives way; with the floor the
 * two can pass the budget by at most that much.
 */
export function sharedWindowsLimit(sharedGb: number, wslHeldGb: number): number {
  if (!(sharedGb > 0)) return 0
  const left = Math.floor((sharedGb - Math.max(0, wslHeldGb || 0)) * 2) / 2
  return Math.min(sharedGb, Math.max(SHARED_FLOOR_GB, left))
}

/**
 * Give WSL Switchboard's default size when .wslconfig says nothing about memory. Never touches a
 * line that's there, even one WSL itself can't read. Returns the size written, 0 when nothing changed.
 */
export function applyWslDefault(totalGb: number, file = wslconfigFile()): number {
  if (hasWslMemory(readConfig(file).text)) return 0
  const gb = wslDefaultFor(totalGb)
  if (gb) setWslMemory(gb, file)
  return gb
}

/** Write .wslconfig's memory line, keeping the rest of the file (and its encoding). */
export function setWslMemory(gb: number, file = wslconfigFile()): void {
  editConfig(file, (t) => withWslMemory(t, gb))
}

/** Ask WSL to give back what it only keeps as cache, unless .wslconfig already says. True: written. */
export function ensureReclaim(file = wslconfigFile()): boolean {
  return editConfig(file, withReclaim)
}

function editConfig(file: string, edit: (text: string) => string): boolean {
  const { text, encoding } = readConfig(file)
  const after = edit(text)
  if (after === text) return false
  // A linked .wslconfig (kept with someone's dotfiles) stays a link: write what it points to.
  let real = file
  try {
    real = fs.realpathSync(file)
  } catch {
    /* new file */
  }
  const tmp = `${real}.switchboard.tmp`
  fs.writeFileSync(tmp, after, encoding)
  fs.renameSync(tmp, real)
  return true
}

const run = (cmd: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) =>
    // WSL_UTF8: wsl.exe's own messages come out as UTF-16 otherwise.
    execFile(cmd, args, { windowsHide: true, timeout: 6000, env: { ...process.env, WSL_UTF8: '1' } }, (e, out) => resolve(e ? null : String(out)))
  )

let wslSeen: { yes: boolean; at: number } | undefined
/**
 * Does this PC have WSL with a Linux in it? `wsl.exe` ships with every Windows, so ask it what's
 * installed (that doesn't start anything). Yes stays yes; no is asked again after a minute.
 */
export async function hasWsl(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  if (wslSeen && (wslSeen.yes || Date.now() - wslSeen.at < 60_000)) return wslSeen.yes
  const yes = !!(await run('wsl.exe', ['--list', '--quiet']))?.replace(/\0/g, '').trim()
  wslSeen = { yes, at: Date.now() }
  return yes
}

/** A Linux that's running in WSL now (its name), if any. Doesn't start WSL. */
export async function runningDistro(): Promise<string | undefined> {
  const names = ((await run('wsl.exe', ['--list', '--running', '--quiet'])) ?? '')
    .replace(/\0/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return names.find((n) => !/^docker-desktop/i.test(n)) ?? names[0]
}

/** MemTotal and MemAvailable from /proc/meminfo, in GB. */
export function parseMeminfo(text: string): { totalGb: number; availGb: number } | null {
  const kb = (k: string): number => Number(new RegExp(`^${k}:\\s+(\\d+)\\s*kB`, 'm').exec(text)?.[1] ?? NaN)
  const total = kb('MemTotal')
  const avail = kb('MemAvailable')
  return Number.isFinite(total) && Number.isFinite(avail) ? { totalGb: total / 1024 ** 2, availGb: avail / 1024 ** 2 } : null
}

/** WSL's memory now, when it's running (it isn't started just to ask). Two short-lived processes. */
export async function wslMemNow(): Promise<{ totalGb: number; availGb: number } | undefined> {
  const distro = await runningDistro()
  if (!distro) return undefined
  return parseMeminfo((await run('wsl.exe', ['-d', distro, '-e', 'cat', '/proc/meminfo'])) ?? '') ?? undefined
}

// WSL's size only changes when it restarts, and Settings asks every few seconds while it's open.
let wslSize: { at: number; gb: Promise<number | undefined> } | undefined
function wslNowGb(): Promise<number | undefined> {
  if (!wslSize || Date.now() - wslSize.at > 20_000) wslSize = { at: Date.now(), gb: wslMemNow().then((m) => (m ? round1(m.totalGb) : undefined)) }
  return wslSize.gb
}

// ---------------------------------------------------------------------------------------------
// The Windows side: one job object for every line, held by a small helper program.

const CS = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
public static class SbMem {
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct IOC { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)] struct EXT { public BASIC Basic; public IOC Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PE32 { public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
  [StructLayout(LayoutKind.Sequential)] struct PMC { public uint cb; public uint PageFaultCount; public UIntPtr PeakWorkingSetSize; public UIntPtr WorkingSetSize; public UIntPtr QuotaPeakPagedPoolUsage; public UIntPtr QuotaPagedPoolUsage; public UIntPtr QuotaPeakNonPagedPoolUsage; public UIntPtr QuotaNonPagedPoolUsage; public UIntPtr PagefileUsage; public UIntPtr PeakPagefileUsage; public UIntPtr PrivateUsage; }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr sec, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXT info, int size);
  [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")] static extern bool QueryExt(IntPtr job, int cls, ref EXT info, int size, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")] static extern bool QueryList(IntPtr job, int cls, IntPtr buf, int size, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr proc, IntPtr job, out bool result);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr proc, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr from, IntPtr h, IntPtr to, out IntPtr copy, uint access, bool inherit, uint options);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PE32 e);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PE32 e);
  [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "K32GetProcessMemoryInfo")] static extern bool GetProcessMemoryInfo(IntPtr proc, ref PMC c, uint cb);

  const int EXTENDED = 9, PID_LIST = 3;
  const uint JOB_MEMORY = 0x200;
  const uint SET_QUOTA = 0x0100, TERMINATE = 0x0001, QUERY_LIMITED = 0x1000, VM_READ = 0x0010, DUP_HANDLE = 0x0040, JOB_QUERY = 0x0004;
  static IntPtr job = IntPtr.Zero;
  static readonly object outLock = new object(), jobLock = new object();

  public static void Say(string s) { lock (outLock) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  // Named after this Switchboard, so a helper that starts again finds the same job: otherwise the
  // lines already in it would stay under its old limit for good, whatever the new one is.
  public static string Init(string name) {
    if (job != IntPtr.Zero) return "ok";
    job = CreateJobObject(IntPtr.Zero, name);
    if (job == IntPtr.Zero) job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return "err " + Marshal.GetLastWin32Error();
    var t = new Thread(() => { while (true) { Thread.Sleep(2000); try { Sweep(); } catch { } } });
    t.IsBackground = true; t.Start();
    return "ok";
  }

  // 0 lifts the limit; the processes stay in the job, so turning it on again covers them.
  public static string Limit(ulong bytes) {
    var x = new EXT();
    if (!QueryExt(job, EXTENDED, ref x, Marshal.SizeOf(typeof(EXT)), IntPtr.Zero)) return "err " + Marshal.GetLastWin32Error();
    if (bytes > 0) { x.Basic.LimitFlags |= JOB_MEMORY; x.JobMemoryLimit = new UIntPtr(bytes); }
    else { x.Basic.LimitFlags &= ~JOB_MEMORY; x.JobMemoryLimit = UIntPtr.Zero; }
    if (!SetInformationJobObject(job, EXTENDED, ref x, Marshal.SizeOf(typeof(EXT)))) return "err " + Marshal.GetLastWin32Error();
    return "ok";
  }

  static long Created(IntPtr h) { long c, e, k, u; return GetProcessTimes(h, out c, out e, out k, out u) ? c : 0; }

  // "line": one of Switchboard's own, not something a line started.
  static bool Assign(int pid, bool line) {
    IntPtr h = OpenProcess(SET_QUOTA | TERMINATE | QUERY_LIMITED | (line ? DUP_HANDLE : 0), false, pid);
    if (h == IntPtr.Zero) return false;
    try {
      bool inJob;
      if (IsProcessInJob(h, job, out inJob) && inJob) return true;
      if (!AssignProcessToJobObject(job, h)) return false;
      // Windows forgets a job's name with its last handle: each line keeps a look-only one, so the
      // name lasts as long as any line does, also while there's no helper.
      IntPtr copy;
      if (line) DuplicateHandle(GetCurrentProcess(), job, h, out copy, JOB_QUERY, false, 0);
      return true;
    } finally { CloseHandle(h); }
  }

  public static void Add(int pid) {
    lock (jobLock) { Assign(pid, true); }
    Sweep();
  }

  static List<int> Members() {
    var list = new List<int>();
    int cap = 4096, size = 8 + cap * IntPtr.Size;
    IntPtr buf = Marshal.AllocHGlobal(size);
    try {
      if (!QueryList(job, PID_LIST, buf, size, IntPtr.Zero)) return list;
      int n = Marshal.ReadInt32(buf, 4);
      for (int i = 0; i < n && i < cap; i++) list.Add((int)Marshal.ReadIntPtr(buf, 8 + i * IntPtr.Size).ToInt64());
    } finally { Marshal.FreeHGlobal(buf); }
    return list;
  }

  // A process started by a line in the moment before the line joined the job isn't in it: find
  // children of members that aren't members yet and add them (and theirs, on the next pass).
  public static void Sweep() {
    lock (jobLock) {
      var members = new HashSet<int>(Members());
      if (members.Count == 0) return;
      for (int pass = 0; pass < 4; pass++) {
        var found = new List<int[]>();
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        if (snap == new IntPtr(-1)) return;
        try {
          var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32));
          for (bool ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e)) {
            int pid = (int)e.th32ProcessID, parent = (int)e.th32ParentProcessID;
            if (pid != 0 && members.Contains(parent) && !members.Contains(pid)) found.Add(new int[] { pid, parent });
          }
        } finally { CloseHandle(snap); }
        if (found.Count == 0) return;
        foreach (var f in found) {
          // A parent id can belong to a newer process that reused it: the child must be younger.
          IntPtr c = OpenProcess(QUERY_LIMITED, false, f[0]), p = OpenProcess(QUERY_LIMITED, false, f[1]);
          try {
            if (c == IntPtr.Zero || p == IntPtr.Zero || Created(c) < Created(p)) continue;
          } finally { if (c != IntPtr.Zero) CloseHandle(c); if (p != IntPtr.Zero) CloseHandle(p); }
          if (Assign(f[0], false)) members.Add(f[0]);
        }
      }
    }
  }

  // "wsl <bytes>": what WSL's virtual machine holds of this computer's memory, as Task Manager shows it.
  public static string Wsl() {
    long held = 0;
    foreach (string n in new string[] { "vmmemWSL", "vmmem" })
      foreach (var p in System.Diagnostics.Process.GetProcessesByName(n)) { try { held += p.WorkingSet64; } catch { } p.Dispose(); }
    return "wsl " + held;
  }

  // "usage <committed bytes now> <peak> <processes>"
  public static string Usage() {
    var x = new EXT();
    QueryExt(job, EXTENDED, ref x, Marshal.SizeOf(typeof(EXT)), IntPtr.Zero);
    ulong used = 0; int n = 0;
    foreach (int pid in Members()) {
      IntPtr h = OpenProcess(QUERY_LIMITED | VM_READ, false, pid);
      if (h == IntPtr.Zero) continue;
      try {
        var c = new PMC(); c.cb = (uint)Marshal.SizeOf(typeof(PMC));
        if (GetProcessMemoryInfo(h, ref c, c.cb)) { used += c.PrivateUsage.ToUInt64(); n++; }
      } finally { CloseHandle(h); }
    }
    return "usage " + used + " " + x.PeakJobMemoryUsed.ToUInt64() + " " + n;
  }
}
`

const LOOP = `
Add-Type -TypeDefinition @'
${CS}
'@
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split(' ')
  try {
    switch ($p[0]) {
      'open' { [SbMem]::Say('ready ' + [SbMem]::Init($p[1])) }
      'limit' { [SbMem]::Say('limit ' + [SbMem]::Limit([UInt64]$p[1])) }
      'add' { [SbMem]::Add([int]$p[1]) }
      'usage' { [SbMem]::Say([SbMem]::Usage()) }
      'wsl' { [SbMem]::Say([SbMem]::Wsl()) }
    }
  } catch { [SbMem]::Say('err ' + $_.Exception.Message) }
}
`
const MAIN = String.raw`
public static class Program {
  public static void Main() {
    var inv = System.Globalization.CultureInfo.InvariantCulture;
    string line;
    while ((line = System.Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      try {
        switch (p[0]) {
          case "open": SbMem.Say("ready " + SbMem.Init(p[1])); break;
          case "limit": SbMem.Say("limit " + SbMem.Limit(ulong.Parse(p[1], inv))); break;
          case "add": SbMem.Add(int.Parse(p[1], inv)); break;
          case "usage": SbMem.Say(SbMem.Usage()); break;
          case "wsl": SbMem.Say(SbMem.Wsl()); break;
        }
      } catch (System.Exception e) { SbMem.Say("err " + e.Message); }
    }
  }
}
`

export const MEMORY_HELPER: WinHelper = { file: 'Switchboard Memory', title: 'Switchboard memory cap', source: CS + MAIN, ps: LOOP }

/** Turn one of the helper's lines into what it means. */
export function parseHelperLine(line: string): { k: 'ready' | 'limit'; ok: boolean; err?: string } | { k: 'usage'; used: number; peak: number; count: number } | { k: 'wsl'; bytes: number } | { k: 'err'; err: string } | null {
  const [k, ...rest] = line.trim().split(' ')
  // "limit ok", or "limit err <Windows error code>".
  if (k === 'ready' || k === 'limit') return rest[0] === 'ok' ? { k, ok: true } : { k, ok: false, err: (rest[0] === 'err' ? rest.slice(1) : rest).join(' ') }
  if (k === 'usage') {
    const [used, peak, count] = rest.map(Number)
    return [used, peak, count].every((n) => Number.isFinite(n)) ? { k, used: used!, peak: peak!, count: count! } : null
  }
  if (k === 'wsl') {
    const bytes = Number(rest[0])
    return Number.isFinite(bytes) && bytes >= 0 ? { k, bytes } : null
  }
  if (k === 'err') return { k, err: rest.join(' ') }
  return null
}

/** Lines on Windows share one job object with a memory limit (Windows only; elsewhere it does nothing). */
export class AgentMemoryCap {
  private proc: ChildProcessWithoutNullStreams | null = null
  private bytes = 0
  private buf = ''
  private closed = false
  private again?: NodeJS.Timeout
  private startedAt = 0
  private usageWaiters: ((u: { used: number; peak: number; count: number } | null) => void)[] = []
  private wslWaiters: ((bytes: number | null) => void)[] = []
  /** What went wrong last, for Settings. Cleared when the limit takes. */
  problem?: string

  /**
   * `livePids`: the process ids of the lines running on Windows now (re-added if the helper
   * restarts). `id`: what makes this Switchboard's job its own (its data folder).
   */
  constructor(
    private livePids: () => number[],
    private platform: NodeJS.Platform = process.platform,
    private id: () => string = () => String(process.pid),
    private spawn: () => ChildProcessWithoutNullStreams = () => spawnWinHelper(MEMORY_HELPER)
  ) {}

  get supported(): boolean {
    return this.platform === 'win32'
  }

  get limitGb(): number {
    return this.bytes / GiB
  }

  private helper(): ChildProcessWithoutNullStreams | null {
    if (!this.supported) return null
    if (this.proc && this.proc.exitCode === null) return this.proc
    const p = this.spawn()
    this.proc = p
    this.startedAt = Date.now()
    this.buf = ''
    // Writing to a helper that just died is an error event here, not a crash of the hub.
    p.stdin.on('error', () => {})
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (d: string) => {
      this.buf += d
      let nl: number
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const r = parseHelperLine(this.buf.slice(0, nl))
        this.buf = this.buf.slice(nl + 1)
        if (!r) continue
        if (r.k === 'usage') this.usageWaiters.shift()?.({ used: r.used, peak: r.peak, count: r.count })
        else if (r.k === 'wsl') this.wslWaiters.shift()?.(r.bytes)
        else if (r.k === 'err') this.problem = r.err
        else if (!r.ok) this.problem = r.k === 'ready' ? `Windows wouldn’t make the job object (${r.err}).` : `Windows wouldn’t set the limit (${r.err}).`
        else if (r.k === 'limit') this.problem = undefined
      }
    })
    const gone = (): void => {
      if (this.proc !== p) return
      this.proc = null
      for (const w of this.usageWaiters.splice(0)) w(null)
      for (const w of this.wslWaiters.splice(0)) w(null)
      // It went by itself (a crash, Task Manager) while a cap is on: lines started from now on
      // would be outside it. Start it again, slowly when it keeps dying.
      if (this.closed || !this.bytes) return
      clearTimeout(this.again)
      this.again = setTimeout(() => this.bytes && !this.closed && this.helper(), Date.now() - this.startedAt > 60_000 ? 1000 : 30_000)
      this.again.unref()
    }
    p.on('error', (e) => {
      this.problem = `The memory helper couldn’t start: ${e.message}`
      gone()
    })
    p.on('exit', gone)
    // Its job: give it the limit and every line running now.
    p.stdin.write(`open Local\\SwitchboardLines-${crypto.createHash('sha256').update(this.id()).digest('hex').slice(0, 16)}\n`)
    p.stdin.write(`limit ${this.bytes}\n`)
    for (const pid of this.livePids()) p.stdin.write(`add ${pid}\n`)
    return p
  }

  /** Set the cap for all Windows lines together, in GB (0 = none). Applies to running lines too. */
  setLimit(gb: number): void {
    const had = this.bytes
    this.bytes = Math.max(0, Math.round(gb * GiB))
    if (!this.supported) return
    // Nothing to lift when no helper ever started.
    if (!this.bytes && !this.proc) return
    const fresh = !this.proc || this.proc.exitCode !== null
    const h = this.helper()
    if (!h || fresh) return
    h.stdin.write(`limit ${this.bytes}\n`)
    // Lines started while there was no cap never joined.
    if (!had) for (const pid of this.livePids()) h.stdin.write(`add ${pid}\n`)
  }

  /** A line started on Windows: into the job with it. */
  add(pid: number | undefined): void {
    if (!pid || !this.supported || !this.bytes) return
    const fresh = !this.proc || this.proc.exitCode !== null
    const h = this.helper()
    // A fresh helper already added every live line.
    if (h && !fresh) h.stdin.write(`add ${pid}\n`)
  }

  /** What the lines in the job use now, in bytes. */
  usage(): Promise<{ used: number; peak: number; count: number } | null> {
    return this.ask('usage', this.usageWaiters)
  }

  /** What WSL's virtual machine holds now, bytes (0 while it's stopped); null without a helper. */
  wslHeld(): Promise<number | null> {
    return this.ask('wsl', this.wslWaiters)
  }

  /** The helper answers in order, so each kind of question has its own queue. */
  private ask<T>(cmd: string, waiters: ((v: T | null) => void)[]): Promise<T | null> {
    const h = this.proc && this.proc.exitCode === null ? this.proc : null
    if (!h) return Promise.resolve(null)
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        const i = waiters.indexOf(done)
        if (i >= 0) waiters.splice(i, 1)
        resolve(null)
      }, 4000)
      const done = (v: T | null): void => (clearTimeout(t), resolve(v))
      waiters.push(done)
      h.stdin.write(`${cmd}\n`)
    })
  }

  close(): void {
    this.closed = true
    clearTimeout(this.again)
    this.proc?.stdin.end()
    // Right away, not when this process is gone: a hub that's slow to end would keep it.
    this.proc?.kill()
    this.proc = null
  }
}

/** Everything Settings shows about memory caps. `sharedGb`: the shared budget's size (0: two caps). */
export async function memoryInfo(cap: AgentMemoryCap, sharedGb = 0): Promise<MemoryInfo> {
  const totalGb = round1(os.totalmem() / GiB)
  if (!cap.supported) return { supported: false, totalGb, windowsGb: 0, wslGb: null }
  const wsl = await hasWsl()
  const [u, now, held] = await Promise.all([cap.usage(), wsl ? wslNowGb() : Promise.resolve(undefined), wsl ? cap.wslHeld() : Promise.resolve(null)])
  const wslGb = wsl ? wslCapGb() : null
  return {
    supported: true,
    totalGb,
    windowsGb: cap.limitGb,
    windowsDefaultGb: windowsDefaultFor(totalGb),
    wslDefaultGb: wslDefaultFor(totalGb),
    ...(u ? { windowsUsedGb: round1(u.used / GiB), windowsPeakGb: round1(u.peak / GiB), windowsProcesses: u.count } : {}),
    wslGb,
    ...(now !== undefined ? { wslNowGb: now } : {}),
    wslPending: wslGb !== null && wslPending(wslGb, now, totalGb),
    ...(wsl ? { sharedGb, sharedDefaultGb: sharedDefaultFor(totalGb) } : {}),
    ...(held !== null ? { wslHeldGb: round1(held / GiB) } : {}),
    ...(cap.problem ? { problem: cap.problem } : {})
  }
}
