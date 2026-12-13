import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import type { SpecGroup, SystemSpecs } from '../../shared/protocol'

/**
 * What this computer is made of, for Settings → Performance: the parts, the screens, and the system
 * settings that decide how games run. Serial numbers and hardware ids are never read into it.
 */

const GiB = 1024 ** 3
const capture = (cmd: string, args: string[], timeout = 30_000): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => resolve(String(out ?? ''))))

const size = (bytes: number): string => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1).replace(/\.0$/, '')} TB` : `${Math.round(bytes / 1e9)} GB`)
const clean = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim()
/** A group without the rows nothing is known about; null when that's all of them. */
function group(title: string, rows: [string, string | undefined | false | null | 0][]): SpecGroup | null {
  const known = rows.flatMap(([label, value]) => (value ? [{ label, value }] : []))
  return known.length ? { title, rows: known } : null
}
const groups = (list: (SpecGroup | null)[]): SpecGroup[] => list.filter((g): g is SpecGroup => !!g)
type Tip = SystemSpecs['tips'][number]

// ── Windows ─────────────────────────────────────────────────────────────────

/** Everything in one PowerShell run, as JSON. Screens come from Windows' own list of modes: WMI's refresh rates are unreliable. */
export const WIN_SPECS = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class SbScreens {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct DEV { public int cb; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Text; public int Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Id; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Key; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct MODE { [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; public short Spec, Driver, Size, Extra; public int Fields, X, Y, Orientation, FixedOutput; public short Color, Duplex, YRes, TT, Collate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Form; public short Log; public int Bits, Width, Height, Flags, Hz, i1, i2, i3, i4, i5, i6, i7, i8; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevicesW(string d, uint n, ref DEV v, uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string d, int n, ref MODE m);
  public static List<object> All() {
    var all = new List<object>();
    for (uint i = 0; ; i++) {
      var d = new DEV(); d.cb = Marshal.SizeOf(typeof(DEV));
      if (!EnumDisplayDevicesW(null, i, ref d, 0)) break;
      if ((d.Flags & 1) == 0) continue;
      var m = new MODE(); m.Size = (short)Marshal.SizeOf(typeof(MODE));
      if (!EnumDisplaySettingsW(d.Name, -1, ref m)) continue;
      int w = m.Width, h = m.Height, hz = m.Hz, best = m.Hz;
      for (int k = 0; EnumDisplaySettingsW(d.Name, k, ref m); k++) if (m.Width == w && m.Height == h && m.Hz > best) best = m.Hz;
      var s = new DEV(); s.cb = d.cb; EnumDisplayDevicesW(d.Name, 0, ref s, 0);
      all.Add(new { name = s.Text, code = ((s.Id ?? "") + "\\\\").Split('\\\\')[1], card = d.Text, width = w, height = h, hz = hz, max = best, primary = (d.Flags & 4) != 0 });
    }
    return all;
  }
}
'@
$reg = { param($p, $n) (Get-ItemProperty -LiteralPath $p -Name $n).$n }
$os = Get-CimInstance Win32_OperatingSystem
$guard = Get-CimInstance -Namespace root/Microsoft/Windows/DeviceGuard Win32_DeviceGuard
[ordered]@{
  system = Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer, Model, PCSystemType, TotalPhysicalMemory
  os = [ordered]@{ name = $os.Caption; build = $os.BuildNumber; version = (& $reg 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' 'DisplayVersion') }
  cpu = @(Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed)
  ram = @(Get-CimInstance Win32_PhysicalMemory | Select-Object Capacity, Speed, ConfiguredClockSpeed, SMBIOSMemoryType, PartNumber)
  gpu = @(Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, PNPDeviceID)
  vram = @(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object { $p = Get-ItemProperty -LiteralPath $_.PSPath; if ($p.'HardwareInformation.qwMemorySize') { [ordered]@{ name = $p.DriverDesc; bytes = [double]$p.'HardwareInformation.qwMemorySize' } } })
  screens = @([SbScreens]::All())
  models = @(Get-CimInstance -Namespace root/wmi WmiMonitorID | ForEach-Object { [ordered]@{ code = ($_.InstanceName -split '\\\\')[1]; name = -join ($_.UserFriendlyName | Where-Object { $_ } | ForEach-Object { [char]$_ }) } })
  disks = @(Get-PhysicalDisk | Select-Object FriendlyName, @{ n = 'Media'; e = { "$($_.MediaType)" } }, @{ n = 'Bus'; e = { "$($_.BusType)" } }, Size)
  board = Get-CimInstance Win32_BaseBoard | Select-Object Manufacturer, Product
  bios = (Get-CimInstance Win32_BIOS).SMBIOSBIOSVersion
  plan = ((powercfg /getactivescheme) -join ' ')
  gameMode = (& $reg 'HKCU:\\Software\\Microsoft\\GameBar' 'AutoGameModeEnabled')
  hags = (& $reg 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' 'HwSchMode')
  integrity = (@($guard.SecurityServicesRunning) -contains 2)
} | ConvertTo-Json -Depth 5 -Compress
`

interface WinFacts {
  system?: { Manufacturer?: string; Model?: string; TotalPhysicalMemory?: number }
  os?: { name?: string; build?: string; version?: string }
  cpu?: { Name?: string; NumberOfCores?: number; NumberOfLogicalProcessors?: number; MaxClockSpeed?: number }[]
  ram?: { Capacity?: number; Speed?: number; ConfiguredClockSpeed?: number; SMBIOSMemoryType?: number; PartNumber?: string }[]
  gpu?: { Name?: string; DriverVersion?: string; PNPDeviceID?: string }[]
  vram?: { name?: string; bytes?: number }[]
  /** Screens' own model names, by the code Windows knows them by. */
  models?: { code?: string; name?: string }[]
  screens?: { name?: string; code?: string; card?: string; width: number; height: number; hz: number; max: number; primary?: boolean }[]
  disks?: { FriendlyName?: string; Media?: string; Bus?: string; Size?: number }[]
  board?: { Manufacturer?: string; Product?: string }
  bios?: string
  plan?: string
  gameMode?: number | null
  hags?: number | null
  integrity?: boolean
}

const RAM_KIND: Record<number, string> = { 20: 'DDR', 21: 'DDR2', 24: 'DDR3', 26: 'DDR4', 30: 'LPDDR4', 34: 'DDR5', 35: 'LPDDR5' }
/** Placeholders boards and shops leave in the name fields. */
const BLANK = /^(to be filled|default string|system (manufacturer|product)|o\.e\.m|unknown|not specified|n\/a)/i
const named = (s: unknown): string => (BLANK.test(clean(s)) ? '' : clean(s))
/** NVIDIA's own driver number (621.47) is the last five digits of Windows' (32.0.16.2147). */
const driver = (name: string, v: string): string => {
  const d = /nvidia/i.test(name) ? v.replace(/\D/g, '').slice(-5) : ''
  return d.length === 5 ? `${d.slice(0, 3)}.${d.slice(3)}` : v
}

export function windowsSpecs(f: WinFacts): Pick<SystemSpecs, 'groups' | 'tips'> {
  const tips: Tip[] = []
  const ram = f.ram ?? []
  const total = ram.reduce((n, r) => n + (r.Capacity ?? 0), 0) || (f.system?.TotalPhysicalMemory ?? 0)
  const now = Math.max(0, ...ram.map((r) => r.ConfiguredClockSpeed ?? 0))
  const rated = Math.max(0, ...ram.map((r) => r.Speed ?? 0))
  const cpu = f.cpu?.[0]
  // Real cards sit on the PCI bus; virtual screens (Parsec, remote desktops) don't.
  const cards = (f.gpu ?? []).filter((g) => /^PCI\\/i.test(g.PNPDeviceID ?? ''))
  const screens = (f.screens ?? []).map((s) => ({ ...s, name: f.models?.find((m) => m.code && m.code === s.code)?.name || s.name }))
  for (const s of screens)
    if (s.max >= s.hz + 10)
      tips.push({ title: `${named(s.name) || 'A screen'} runs at ${s.hz} Hz but can do ${s.max} Hz`, text: 'Raise it in Windows: Settings → System → Display → Advanced display. Games that sync to the screen can’t show more frames than that.' })
  if (now && rated > now + 100)
    tips.push({ title: `Memory runs at ${now} MT/s, below its ${rated} MT/s`, text: 'Turn on its profile (EXPO or XMP) in the BIOS. It helps games that wait on the processor.' })
  if (ram.length === 1 && !/^LP/.test(RAM_KIND[ram[0]!.SMBIOSMemoryType ?? 0] ?? '')) tips.push({ title: 'There’s only one memory stick', text: 'Two matching sticks give the processor twice the bandwidth, which many games notice.' })
  if (f.integrity) tips.push({ title: 'Memory integrity is on', text: 'It costs some games a few percent, and it protects Windows from malicious drivers. Some anti-cheat systems need it. Switchboard leaves it alone; it’s in Windows Security → Device security.' })
  const plan = /\(([^()]*)\)\s*$/.exec(clean(f.plan))?.[1]
  return {
    tips,
    groups: groups([
      group('Computer', [
        ['Model', [named(f.system?.Manufacturer), named(f.system?.Model)].filter(Boolean).join(' ')],
        ['System', f.os?.name && `${clean(f.os.name).replace(/^Microsoft /, '')}${f.os.version ? ` ${f.os.version}` : ''}${f.os.build ? ` (build ${f.os.build})` : ''}`],
        ['Motherboard', [named(f.board?.Manufacturer), named(f.board?.Product)].filter(Boolean).join(' ')],
        ['BIOS', named(f.bios)]
      ]),
      group('Processor', [
        ['Name', clean(cpu?.Name)],
        ['Cores', cpu?.NumberOfCores && `${cpu.NumberOfCores} cores, ${cpu.NumberOfLogicalProcessors ?? cpu.NumberOfCores} threads`],
        ['Base speed', cpu?.MaxClockSpeed && `${(cpu.MaxClockSpeed / 1000).toFixed(1)} GHz`]
      ]),
      group('Memory', [
        ['Installed', total > 0 && `${Math.round(total / GiB)} GB${ram.length ? ` (${ram.length} × ${Math.round((ram[0]!.Capacity ?? 0) / GiB)} GB)` : ''}`],
        ['Speed', now > 0 && `${[RAM_KIND[ram[0]?.SMBIOSMemoryType ?? 0], `${now} MT/s`].filter(Boolean).join(', ')}`]
      ]),
      group(
        'Graphics',
        cards.map((g) => {
          const vram = f.vram?.find((v) => clean(v.name) === clean(g.Name))?.bytes ?? 0
          return [clean(g.Name), [vram >= 2.5 * GiB && `${Math.round(vram / GiB)} GB`, g.DriverVersion && `driver ${driver(g.Name ?? '', g.DriverVersion)}`].filter(Boolean).join(', ') || 'Found']
        })
      ),
      group(
        'Screens',
        screens.map((s, i) => [`${named(s.name) || `Screen ${i + 1}`}${s.primary && screens.length > 1 ? ' (main)' : ''}`, `${s.width} × ${s.height}, ${s.hz} Hz${s.max > s.hz + 1 ? ` (up to ${s.max})` : ''}`])
      ),
      group(
        'Drives',
        (f.disks ?? []).map((d) => [clean(d.FriendlyName), [d.Size && size(d.Size), [d.Bus, d.Media].filter((x) => x && !/unspecified|unknown/i.test(x)).join(' ')].filter(Boolean).join(', ')])
      ),
      group('Settings that affect games', [
        ['Power plan', plan],
        ['Game Mode', f.gameMode === 0 ? 'Off' : 'On'],
        ['GPU scheduling', f.hags === 2 ? 'On' : f.hags === 1 ? 'Off' : 'Windows decides'],
        ['Memory integrity', f.integrity === undefined ? undefined : f.integrity ? 'On' : 'Off']
      ])
    ])
  }
}

// ── macOS ───────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : [])

export function macSpecs(o: { profiler: string; version: string; perf: string; efficient: string; power: string }): Pick<SystemSpecs, 'groups' | 'tips'> {
  let p: Json = {}
  try {
    p = JSON.parse(o.profiler) as Json
  } catch {
    /* only what the rest says */
  }
  const hw = list(p.SPHardwareDataType)[0] ?? {}
  const cards = list(p.SPDisplaysDataType)
  const screens = cards.flatMap((c) => list(c.spdisplays_ndrvs))
  const drives = list(p.SPNVMeDataType).flatMap((c) => list(c._items))
  const memory = list(p.SPMemoryDataType)[0] ?? {}
  const counts = /proc (\d+)/.exec(clean(hw.number_processors))?.[1] ?? clean(hw.number_processors)
  const [fast, small] = [Number(o.perf), Number(o.efficient)]
  const saving = /^\s*lowpowermode\s+1/m.test(o.power)
  return {
    tips: saving ? [{ title: 'Low Power Mode is on', text: 'It slows the processor and graphics down. Gaming mode turns it off, or use System Settings → Energy.' }] : [],
    groups: groups([
      group('Computer', [
        ['Model', clean(hw.machine_name)],
        ['System', o.version.trim() && `macOS ${o.version.trim()}`]
      ]),
      group('Processor', [
        ['Name', clean(hw.chip_type ?? hw.cpu_type)],
        ['Cores', counts && `${counts} cores${fast && small ? ` (${fast} of the fastest kind, ${small} others)` : ''}`]
      ]),
      group('Memory', [['Installed', [clean(hw.physical_memory), clean(memory.dimm_type)].filter(Boolean).join(', ')]]),
      group(
        'Graphics',
        cards.map((c) => [
          clean(c.sppci_model ?? c._name),
          [c.sppci_cores && `${clean(c.sppci_cores)} cores`, clean(c.spdisplays_vram ?? c.spdisplays_vram_shared), /metal(\d)/i.exec(clean(c.spdisplays_mtlgpufamilysupport))?.[1] && `Metal ${/metal(\d)/i.exec(clean(c.spdisplays_mtlgpufamilysupport))![1]}`].filter(Boolean).join(', ') || 'Found'
        ])
      ),
      group(
        'Screens',
        screens.map((s) => [clean(s._name), clean(s._spdisplays_resolution).replace(/ x /, ' × ').replace(/ @ ([\d.]+)Hz/, (_m, hz: string) => `, ${Math.round(Number(hz))} Hz`)])
      ),
      group(
        'Drives',
        drives.map((d) => [clean(d._name), typeof d.size_in_bytes === 'number' ? size(d.size_in_bytes) : clean(d.size)])
      ),
      group('Settings that affect games', [['Low Power Mode', /lowpowermode/.test(o.power) && (saving ? 'On' : 'Off')]])
    ])
  }
}

// ── Linux ───────────────────────────────────────────────────────────────────

function linuxSpecs(nvidia: string): Pick<SystemSpecs, 'groups' | 'tips'> {
  const read = (f: string): string => {
    try {
      return fs.readFileSync(f, 'utf8')
    } catch {
      return ''
    }
  }
  const cpus = os.cpus()
  return {
    tips: [],
    groups: groups([
      group('Computer', [
        ['Model', named(read('/sys/class/dmi/id/product_name'))],
        ['System', /^PRETTY_NAME="?([^"\n]+)/m.exec(read('/etc/os-release'))?.[1]],
        ['Kernel', os.release()]
      ]),
      group('Processor', [
        ['Name', clean(cpus[0]?.model)],
        ['Threads', cpus.length > 0 && String(cpus.length)]
      ]),
      group('Memory', [['Installed', `${Math.round(os.totalmem() / GiB)} GB`]]),
      group(
        'Graphics',
        nvidia
          .split('\n')
          .map((l) => l.split(',').map((x) => x.trim()))
          .filter((c) => c.length >= 3)
          .map((c) => [c[0]!, `${Math.round(Number(c[1]) / 1024)} GB, driver ${c[2]}`])
      )
    ])
  }
}

// ── Asking ──────────────────────────────────────────────────────────────────

let last: SystemSpecs | undefined
let now: Promise<SystemSpecs> | undefined

/** The specs; read again after a minute, since screens and settings change. */
export function systemSpecs(): Promise<SystemSpecs> {
  if (last && Date.now() - last.at < 60_000) return Promise.resolve(last)
  return (now ??= read().then(
    (s) => ((now = undefined), (last = { at: Date.now(), ...s })),
    (e) => {
      now = undefined
      throw e
    }
  ))
}

async function read(): Promise<Pick<SystemSpecs, 'groups' | 'tips'>> {
  if (process.platform === 'win32') {
    const out = await capture('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WIN_SPECS, 'utf16le').toString('base64')])
    const at = out.indexOf('{')
    if (at < 0) throw new Error('Windows didn’t answer what this computer is made of. Try again.')
    return windowsSpecs(JSON.parse(out.slice(at)) as WinFacts)
  }
  if (process.platform === 'darwin') {
    const [profiler, version, perf, efficient, power] = await Promise.all([
      capture('/usr/sbin/system_profiler', ['-json', 'SPHardwareDataType', 'SPDisplaysDataType', 'SPNVMeDataType', 'SPMemoryDataType']),
      capture('/usr/bin/sw_vers', ['-productVersion']),
      capture('/usr/sbin/sysctl', ['-n', 'hw.perflevel0.physicalcpu']),
      capture('/usr/sbin/sysctl', ['-n', 'hw.perflevel1.physicalcpu']),
      capture('/usr/bin/pmset', ['-g'])
    ])
    return macSpecs({ profiler, version, perf, efficient, power })
  }
  return linuxSpecs(await capture('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'], 5000))
}
