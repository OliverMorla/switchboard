# Build and run Switchboard on Windows from this repo (which lives in WSL).
#
# The app is a Windows program: it needs Windows Electron and node-pty (ConPTY) to start
# Windows agents. Installing those into the WSL folder would give Linux binaries, so this
# mirrors the source to a Windows-side folder and runs it from there.
#
#   npm run win                          build and start
#   npm run win -- -Dist                 build the Windows installer (lands in dist\ of the build folder)
#   npm run win -- -Dest sb-test -NoStart   build a separate copy without starting it (for testing)
param([switch]$Dist, [string]$Dest = 'switchboard-build', [switch]$NoStart)

$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $PSScriptRoot
$dst = Join-Path $env:LOCALAPPDATA $Dest

New-Item -ItemType Directory -Force $dst | Out-Null
# /MIR keeps the mirror exact; excluded folders are neither copied nor deleted.
robocopy $src $dst /MIR /XD node_modules out dist .git .worktrees /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Copying the source failed (robocopy exit $LASTEXITCODE)." }

Push-Location $dst
try {
  # Reinstall only when the lockfile changes.
  $stamp = Join-Path $dst 'node_modules\.switchboard-lock'
  $hash = (Get-FileHash package-lock.json).Hash
  if (-not (Test-Path $stamp) -or (Get-Content $stamp) -ne $hash) {
    npm ci
    if ($LASTEXITCODE) { throw 'npm ci failed.' }
    Set-Content $stamp $hash
  }
  # Electron fetches its binary on first use; make sure it's there for -NoStart copies too.
  if (-not (Test-Path 'node_modules\electron\dist')) { node node_modules\electron\install.js }
  if ($Dist) {
    npm run dist:win
  } else {
    npm run build
    if ($LASTEXITCODE) { throw 'Build failed.' }
    if (-not $NoStart) { npm start }
  }
} finally {
  Pop-Location
}
