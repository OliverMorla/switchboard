import fs from 'node:fs'
import path from 'node:path'

/**
 * The processor's temperature on Windows. Windows gives it only to programs with a signed driver, so
 * this is set up when someone asks for it: the PawnIO driver, and Libre Hardware Monitor's library
 * read by one small task that runs as the system. No window, no tray icon, no web server.
 *
 * Everything it runs sits in Program Files, where only an administrator can change it, and the
 * downloads are checked against the checksums below before anything is opened. The one thing
 * Switchboard reads back is a number in a text file.
 */

const LHM = { url: 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip', sha256: '086d9f1b5a99e643edc2cfaaac16051685b551e4c5ac0b32a57c58c0e529c001' }
const PAWNIO = { url: 'https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe', sha256: '1f519a22e47187f70a1379a48ca604981c4fcf694f4e65b734aaa74a9fba3032' }
const TASK = 'Switchboard processor temperature'
/** A reading older than this is from a task that stopped. */
const FRESH_MS = 20_000

const dir = (): string => path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files', 'Switchboard Sensors')

/**
 * Runs as the system for as long as the computer is on. Reads the one sensor every 3 seconds while
 * Switchboard runs, and otherwise only looks now and then whether it does.
 */
export const SENSOR = `$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$lib = Join-Path $here 'lhm'
$out = Join-Path $here 'cpu.txt'
$log = Join-Path $here 'sensor.log'
function Say($t) { Set-Content -LiteralPath $log -Value ("{0:o} {1}" -f (Get-Date), $t) }
try {
  Say 'starting'
  # The library names exact versions of its parts; the ones beside it are right whatever their number.
  Add-Type -TypeDefinition @'
using System; using System.IO; using System.Reflection;
public static class SbParts {
  static string dir;
  public static void Use(string d) { dir = d; AppDomain.CurrentDomain.AssemblyResolve += (s, e) => { var f = Path.Combine(dir, new AssemblyName(e.Name).Name + ".dll"); return File.Exists(f) ? Assembly.LoadFrom(f) : null; }; }
}
'@
  [SbParts]::Use($lib)
  [void][Reflection.Assembly]::LoadFrom((Join-Path $lib 'LibreHardwareMonitorLib.dll'))
  $pc = New-Object LibreHardwareMonitor.Hardware.Computer
  $pc.IsCpuEnabled = $true
  Say 'asking the processor'
  $pc.Open()
  $kind = [LibreHardwareMonitor.Hardware.SensorType]::Temperature
  $said = ''
  while ($true) {
    if (-not (Get-Process -Name 'Switchboard' -ErrorAction SilentlyContinue)) { Start-Sleep -Seconds 20; continue }
    $all = @(foreach ($h in $pc.Hardware) { $h.Update(); foreach ($s in $h.Sensors) { if ($s.SensorType -eq $kind -and $s.Value -gt 0 -and $s.Value -lt 130 -and $s.Name -notmatch 'Distance|Critical|Max|Average') { $s } } })
    $main = @($all | Where-Object { $_.Name -match 'Tctl|Tdie|Package' }) | Select-Object -First 1
    if (-not $main) { $main = $all | Sort-Object Value -Descending | Select-Object -First 1 }
    if ($main) { [IO.File]::WriteAllText($out, [math]::Round($main.Value, 1).ToString([Globalization.CultureInfo]::InvariantCulture)); $now = 'reading ' + $main.Name } else { $now = 'no temperature sensor answers' }
    if ($now -ne $said) { Say $now; $said = $now }
    Start-Sleep -Seconds 3
  }
} catch { Say ('stopped: ' + $_.Exception.Message); throw }
`

const q = (s: string): string => `'${s.replace(/'/g, "''")}'`

/** Sets it all up, as administrator. What went wrong, if anything, is left in `setup.txt` there. */
export const installScript = (at = dir()): string => `$ErrorActionPreference = 'Stop'
$at = ${q(at)}
function Get-Checked($url, $sum, $file) {
  (New-Object Net.WebClient).DownloadFile($url, $file)
  if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $sum) { throw "the download from $(([Uri]$url).Host) isn't the one that was expected" }
}
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Stop-ScheduledTask -TaskName ${q(TASK)} -ErrorAction SilentlyContinue
  [void](New-Item -ItemType Directory -Force -Path $at)
  Set-Content -LiteralPath (Join-Path $at 'setup.txt') -Value 'working'
  Remove-Item -LiteralPath (Join-Path $at 'cpu.txt'), (Join-Path $at 'sensor.log') -Force -ErrorAction SilentlyContinue
  if (-not (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PawnIO' -ErrorAction SilentlyContinue)) {
    $setup = Join-Path $at 'PawnIO_setup.exe'
    Get-Checked ${q(PAWNIO.url)} ${q(PAWNIO.sha256)} $setup
    $p = Start-Process -FilePath $setup -ArgumentList '-install', '-silent' -Wait -PassThru
    if (@(0, 3010) -notcontains $p.ExitCode) { throw "the driver's installer answered $($p.ExitCode)" }
    Set-Content -LiteralPath (Join-Path $at 'driver-ours.txt') -Value 'PawnIO was installed for Switchboard'
  }
  $zip = Join-Path $at 'lhm.zip'
  Get-Checked ${q(LHM.url)} ${q(LHM.sha256)} $zip
  Start-Sleep -Seconds 1
  Remove-Item -LiteralPath (Join-Path $at 'lhm') -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $at 'lhm') -Force
  Remove-Item -LiteralPath $zip -Force
  $script = Join-Path $at 'sensor.ps1'
  [IO.File]::WriteAllText($script, ${q(SENSOR)}, (New-Object Text.UTF8Encoding $true))
  $run = New-ScheduledTaskAction -Execute ([Environment]::SystemDirectory + '\\WindowsPowerShell\\v1.0\\powershell.exe') -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script + '"')
  # Not the usual background priority: the number matters most when the processor is full.
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -Priority 4
  [void](Register-ScheduledTask -TaskName ${q(TASK)} -Action $run -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $set -User 'SYSTEM' -RunLevel Highest -Force)
  Start-ScheduledTask -TaskName ${q(TASK)}
  Set-Content -LiteralPath (Join-Path $at 'setup.txt') -Value 'done'
} catch { Set-Content -LiteralPath (Join-Path $at 'setup.txt') -Value ('failed: ' + $_.Exception.Message) }
`

/** Takes all of it away again; the driver only if it came with this. */
export const removeScript = (at = dir()): string => `$at = ${q(at)}
Stop-ScheduledTask -TaskName ${q(TASK)} -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName ${q(TASK)} -Confirm:$false -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
$setup = Join-Path $at 'PawnIO_setup.exe'
if ((Test-Path -LiteralPath (Join-Path $at 'driver-ours.txt')) -and (Test-Path -LiteralPath $setup)) { Start-Process -FilePath $setup -ArgumentList '-uninstall', '-silent' -Wait }
Remove-Item -LiteralPath $at -Recurse -Force -ErrorAction SilentlyContinue
`

const read = (name: string): string | undefined => {
  try {
    return fs.readFileSync(path.join(dir(), name), 'utf8').trim()
  } catch {
    return undefined
  }
}

export const sensorInstalled = (): boolean => process.platform === 'win32' && fs.existsSync(path.join(dir(), 'sensor.ps1'))
/** How a setup is going: "working", "done" or "failed: why"; nothing when there's been none since `since`. */
export function setupResult(since = 0): string | undefined {
  try {
    return fs.statSync(path.join(dir(), 'setup.txt')).mtimeMs >= since ? read('setup.txt') : undefined
  } catch {
    return undefined
  }
}
/** What the task said last, for the log and for telling someone why there's no number. */
export const sensorSays = (): string | undefined => read('sensor.log')?.replace(/^\S+\s/, '')

/** The last reading, while it's fresh. */
export async function sensorTemp(now = Date.now(), file = path.join(dir(), 'cpu.txt')): Promise<number | undefined> {
  try {
    const st = await fs.promises.stat(file)
    if (now - st.mtimeMs > FRESH_MS) return undefined
    const t = Number((await fs.promises.readFile(file, 'utf8')).trim())
    return t > 0 && t < 130 ? Math.round(t) : undefined
  } catch {
    return undefined
  }
}
