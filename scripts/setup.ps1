<#
.SYNOPSIS
  Set up a Windows PC for Switchboard: the basics (Node.js, Git, Tailscale) and the agent CLIs
  (Claude Code, Codex, OpenCode, Cursor Agent, Antigravity), each from its vendor's official installer.

.DESCRIPTION
  Shows what's installed, asks before installing anything, and never touches your logins:
  each agent asks you to sign in with your own account the first time you open it.
  Safe to run again; it skips what's already there. The same thing is in the app under
  Settings → Setup.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -All      # install everything missing, no questions
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Wsl      # also install the agents inside WSL
#>
param([switch]$All, [switch]$Wsl)

$ErrorActionPreference = 'Continue'

# Install commands checked against each vendor's docs on 2026-11-28 (same as resources/agents.yaml).
$tools = @(
  @{ id = 'node';      name = 'Node.js';      cmd = 'node';         install = 'winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements' },
  @{ id = 'git';       name = 'Git';          cmd = 'git';          install = 'winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements' },
  @{ id = 'tailscale'; name = 'Tailscale';    cmd = 'tailscale';    install = 'winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements' },
  @{ id = 'claude';    name = 'Claude Code';  cmd = 'claude';       install = 'irm https://claude.ai/install.ps1 | iex';                     linux = 'curl -fsSL https://claude.ai/install.sh | bash' },
  @{ id = 'codex';     name = 'Codex';        cmd = 'codex';        install = 'irm https://chatgpt.com/codex/install.ps1 | iex';             linux = 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' },
  @{ id = 'opencode';  name = 'OpenCode';     cmd = 'opencode';     install = 'npm install -g @opencode/cli';                                linux = 'curl -fsSL https://opencode.ai/v2/install | bash' },
  @{ id = 'cursor';    name = 'Cursor Agent'; cmd = 'cursor-agent'; install = "irm 'https://cursor.com/install?win32=true' | iex";           linux = 'curl https://cursor.com/install -fsS | bash' },
  @{ id = 'agy';       name = 'Antigravity';  cmd = 'agy';          install = 'irm https://antigravity.google/cli/install.ps1 | iex';        linux = 'curl -fsSL https://antigravity.google/cli/install.sh | bash' }
)

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Has($cmd) {
  if ($cmd -eq 'tailscale' -and (Test-Path 'C:\Program Files\Tailscale\tailscale.exe')) { return $true }
  return [bool](Get-Command $cmd -ErrorAction SilentlyContinue)
}

function Ask($q) {
  if ($All) { return $true }
  $a = Read-Host "$q [Y/n]"
  return ($a -eq '' -or $a -match '^[yY]')
}

Write-Host ''
Write-Host '  Switchboard setup' -ForegroundColor White
Write-Host '  Installs only what you say yes to. Sign-ins stay with each agent.' -ForegroundColor DarkGray
Write-Host ''

foreach ($t in $tools) {
  if (Has $t.cmd) {
    Write-Host ("  {0,-14} installed" -f $t.name) -ForegroundColor Green
    continue
  }
  if ($t.id -eq 'opencode' -and -not (Has 'npm')) {
    Write-Host ("  {0,-14} needs Node.js first; run this again after installing it" -f $t.name) -ForegroundColor Yellow
    continue
  }
  if (Ask ("  {0,-14} missing. Install it?" -f $t.name)) {
    Write-Host "    > $($t.install)" -ForegroundColor DarkGray
    Invoke-Expression $t.install
    Refresh-Path
    if (Has $t.cmd) { Write-Host "    $($t.name) installed" -ForegroundColor Green }
    else { Write-Host "    $($t.name) may need a new terminal before it shows up" -ForegroundColor Yellow }
  }
}

$hasWsl = [bool](Get-Command wsl.exe -ErrorAction SilentlyContinue)
if ($hasWsl -and ($Wsl -or (-not $All -and (Ask '  Also install the agents inside WSL (for projects in ~/projects)?')))) {
  foreach ($t in $tools | Where-Object { $_.linux }) {
    $found = wsl.exe -e bash -lic "command -v $($t.cmd)" 2>$null
    if ($found) { Write-Host ("  WSL {0,-10} installed" -f $t.name) -ForegroundColor Green; continue }
    if (Ask ("  WSL {0,-10} missing. Install it?" -f $t.name)) {
      Write-Host "    > $($t.linux)" -ForegroundColor DarkGray
      wsl.exe -e bash -lic $t.linux
    }
  }
}

Write-Host ''
Write-Host '  Next:' -ForegroundColor White
Write-Host '   1. Open each agent once to sign in (claude, codex, opencode auth login, cursor-agent login, agy).'
Write-Host '   2. Sign in to Tailscale on this PC and your phone, then turn on remote access in Switchboard → Devices.'
Write-Host '   3. Optional: LM Studio (https://lmstudio.ai) or Ollama (https://ollama.com) for local models in OpenCode.'
Write-Host '   4. Switchboard → Settings → Setup shows the same list, plus extra accounts and shared tools.'
Write-Host ''
