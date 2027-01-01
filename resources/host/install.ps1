# Turns Switchboard Host on or off. Runs elevated (the app starts it through a UAC prompt).
#
#   -Action install    compile the service from SwitchboardHost.cs, copy its page, write its settings,
#                      register and start it, and point a Tailscale HTTPS port at it
#   -Action uninstall  undo all of that
#
# The service runs as SYSTEM, so everything it runs or reads lives where only administrators can
# write: the exe and page in Program Files, the PIN and remembered devices in a ProgramData folder
# that only SYSTEM and Administrators can open. -Config is a temporary file from the app (deleted
# here as soon as it's read); -Result is where this script reports back.
param(
  [ValidateSet('install', 'uninstall')][string]$Action = 'install',
  [string]$Source,
  [string]$Icon,
  [string]$Config,
  [string]$Result
)

# Only Windows' own modules: your Documents folder is searched first otherwise, and any program can put one there.
$env:PSModulePath = "$PSHOME\Modules"
$ErrorActionPreference = 'Stop'
$name = 'SwitchboardHost'
$dir = Join-Path $env:ProgramFiles 'Switchboard Host'
$data = Join-Path $env:ProgramData 'Switchboard Host'
$tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
$policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$warnings = New-Object System.Collections.ArrayList

# A real folder (not a link to another one) that SYSTEM or Administrators own.
function Test-Ours($folder, $owners = @('S-1-5-18', 'S-1-5-32-544')) {
  if (-not (Test-Path -LiteralPath $folder)) { return $false }
  if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
  return $owners -contains (Get-Acl -LiteralPath $folder).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
}

# rd removes a link itself and never what it points at.
function Remove-Folder($folder) {
  if (Test-Path -LiteralPath $folder) { & "$([Environment]::SystemDirectory)\cmd.exe" /d /c rd /s /q "$folder" | Out-Null }
  if (Test-Path -LiteralPath $folder) { throw "Couldn't clear $folder. Restart the PC, then try again." }
}

function Report($o) {
  if ($Result) { $o | ConvertTo-Json -Compress | Set-Content -LiteralPath $Result -Encoding UTF8 }
}

function StopService {
  $s = Get-Service -Name $name -ErrorAction SilentlyContinue
  if ($s -and $s.Status -ne 'Stopped') {
    Stop-Service -Name $name -Force
    $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20))
  }
  # The helper it started in the console session goes with it; make sure nothing holds the exe.
  Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}

function Tailscale([string[]]$argv) {
  if (-not (Test-Path -LiteralPath $tailscale)) { [void]$warnings.Add('Tailscale isn''t installed in the usual place, so its settings were left alone.'); return }
  $out = & $tailscale @argv 2>&1 | Out-String
  if ($LASTEXITCODE) { [void]$warnings.Add("tailscale $($argv -join ' '): $($out.Trim())") }
}

try {
  if ($Action -eq 'uninstall') {
    $public = $null
    if (Test-Path -LiteralPath (Join-Path $dir 'public.json')) { $public = Get-Content -LiteralPath (Join-Path $dir 'public.json') -Raw | ConvertFrom-Json }
    StopService
    if (Get-Service -Name $name -ErrorAction SilentlyContinue) { & sc.exe delete $name | Out-Null }
    if ($public -and $public.mode -eq 'serve' -and $public.httpsPort) { Tailscale @('serve', "--https=$($public.httpsPort)", 'off') }
    Remove-NetFirewallRule -Name 'SwitchboardHost-Tailnet' -ErrorAction SilentlyContinue
    # Put Ctrl+Alt+Del back the way it was.
    $saved = Join-Path $data 'sas.txt'
    if (Test-Path -LiteralPath $saved) {
      $prev = (Get-Content -LiteralPath $saved -Raw).Trim()
      if ($prev -eq 'none') { Remove-ItemProperty -Path $policy -Name SoftwareSASGeneration -ErrorAction SilentlyContinue }
      else { Set-ItemProperty -Path $policy -Name SoftwareSASGeneration -Value ([int]$prev) -Type DWord }
    }
    Start-Sleep -Milliseconds 500
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    try { Remove-Folder $data } catch { [void]$warnings.Add("$_") }
    Report @{ ok = $true; warnings = @($warnings) }
    exit 0
  }

  $cfg = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json
  Remove-Item -LiteralPath $Config -Force

  # The settings folder: SYSTEM and Administrators only (by SID, so it works in every language).
  # Anyone may make folders in ProgramData, and whoever owns one can change who gets in. So one that
  # isn't an administrator's is somebody else's: it goes, with what's in it, and is made anew.
  if (-not (Test-Ours $data)) { Remove-Folder $data }
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in 'S-1-5-18', 'S-1-5-32-544') {
    $who = New-Object System.Security.Principal.SecurityIdentifier($sid)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($who, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
  }
  $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))
  # Made with its permissions already on it. When it was there before, they're set again.
  [void][IO.Directory]::CreateDirectory($data, $acl)
  if (-not (Test-Ours $data)) { throw "Another program is holding $data. Restart the PC, then try again." }
  Set-Acl -LiteralPath $data -AclObject $acl

  # Keep the PIN already set when the app didn't send a new one (an update).
  $hostFile = Join-Path $data 'host.json'
  $pin = $cfg.pin
  if (-not $pin) {
    if (-not (Test-Path -LiteralPath $hostFile)) { throw 'Choose a PIN first.' }
    $pin = (Get-Content -LiteralPath $hostFile -Raw | ConvertFrom-Json).pin
  }
  if (-not $cfg.keepDevices) { Remove-Item -LiteralPath (Join-Path $data 'tickets.json') -Force -ErrorAction SilentlyContinue }

  StopService

  # Compile with the .NET Framework's own compiler: nothing prebuilt is installed.
  New-Item -ItemType Directory -Force -Path (Join-Path $dir 'web') | Out-Null
  $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  if (-not (Test-Path -LiteralPath $csc)) { throw 'The .NET Framework 4 compiler isn''t on this PC.' }
  $exe = Join-Path $dir 'SwitchboardHost.exe'
  # /unsafe: the frame scaler works on the pixels in place (SwitchboardHost.cs, Frame).
  $out = & $csc /nologo /optimize /unsafe /target:exe "/out:$exe" /r:System.ServiceProcess.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll (Join-Path $Source 'SwitchboardHost.cs') 2>&1 | Out-String
  if ($LASTEXITCODE) { throw "The service didn't compile: $($out.Trim())" }
  foreach ($f in 'page.html', 'page.js', 'inter.woff2') { Copy-Item -LiteralPath (Join-Path $Source $f) -Destination (Join-Path $dir 'web') -Force }
  if ($Icon) { Copy-Item -LiteralPath $Icon -Destination (Join-Path $dir 'web\icon.png') -Force }

  $bind = if ($cfg.mode -eq 'direct') { 'tailnet' } else { '127.0.0.1' }
  $settings = [ordered]@{ version = $cfg.version; port = [int]$cfg.port; bind = $bind; owner = $cfg.owner; ancestors = $cfg.ancestors; pin = $pin; tailscale = $tailscale }
  $settings | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $hostFile -Encoding UTF8
  # What the app may know (no secrets): readable by everyone, like the rest of Program Files.
  [ordered]@{ version = $cfg.version; port = [int]$cfg.port; mode = $cfg.mode; httpsPort = [int]$cfg.httpsPort } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $dir 'public.json') -Encoding UTF8

  # Ctrl+Alt+Del from a service needs this policy (1 = services may send it). Remember the old value.
  $saved = Join-Path $data 'sas.txt'
  $now = (Get-ItemProperty -Path $policy -Name SoftwareSASGeneration -ErrorAction SilentlyContinue).SoftwareSASGeneration
  if (-not (Test-Path -LiteralPath $saved)) { Set-Content -LiteralPath $saved -Value $(if ($null -eq $now) { 'none' } else { "$now" }) }
  if ($now -ne 1 -and $now -ne 3) { Set-ItemProperty -Path $policy -Name SoftwareSASGeneration -Value 1 -Type DWord }

  if (-not (Get-Service -Name $name -ErrorAction SilentlyContinue)) {
    New-Service -Name $name -BinaryPathName "`"$exe`"" -DisplayName 'Switchboard Host' -StartupType Automatic `
      -Description 'Lets your devices reach this PC''s sign-in screen, lock screen and admin prompts through Switchboard.' | Out-Null
  }
  & sc.exe failure $name reset= 86400 actions= restart/5000/restart/10000/restart/60000 | Out-Null
  Start-Service -Name $name

  if ($cfg.mode -eq 'serve') { Tailscale @('serve', '--bg', "--https=$($cfg.httpsPort)", "http://127.0.0.1:$($cfg.port)") }
  # Direct mode listens on the tailnet address: let in tailnet devices (100.64.0.0/10), on this port only.
  Remove-NetFirewallRule -Name 'SwitchboardHost-Tailnet' -ErrorAction SilentlyContinue
  if ($cfg.mode -eq 'direct') {
    New-NetFirewallRule -Name 'SwitchboardHost-Tailnet' -DisplayName 'Switchboard Host (tailnet)' -Direction Inbound -Action Allow -Protocol TCP `
      -LocalPort ([int]$cfg.port) -RemoteAddress '100.64.0.0/10' -Program $exe | Out-Null
  }
  if ($cfg.unattended) { Tailscale @('set', '--unattended=true') }

  Report @{ ok = $true; warnings = @($warnings) }
  exit 0
}
catch {
  Report @{ ok = $false; error = $_.Exception.Message; warnings = @($warnings) }
  exit 1
}
