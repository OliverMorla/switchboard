#!/usr/bin/env bash
# Set up a Mac, Linux box or WSL distro for Switchboard: Node.js, Git, Tailscale and the agent CLIs
# (Claude Code, Codex, OpenCode, Cursor Agent, Antigravity), each from its vendor's official installer.
#
# Asks before installing anything and never touches your logins: each agent asks you to sign in
# with your own account the first time you open it. Safe to run again.
#
#   bash scripts/setup.sh          # ask for each missing tool
#   bash scripts/setup.sh --all    # install everything missing
set -u

ALL=0
[ "${1:-}" = "--all" ] && ALL=1
mac=0
[ "$(uname -s)" = "Darwin" ] && mac=1

# id|name|command|install   (checked against each vendor's docs on 2026-11-28, as in resources/agents.yaml)
if [ $mac = 1 ]; then
  NODE='brew install node'; GIT='xcode-select --install'; TS='brew install --cask tailscale'; OC='curl -fsSL https://opencode.ai/v2/install | bash'
else
  NODE='curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - && sudo apt-get install -y nodejs'
  GIT='sudo apt-get install -y git'; TS='curl -fsSL https://tailscale.com/install.sh | sh'; OC='curl -fsSL https://opencode.ai/v2/install | bash'
fi
TOOLS=(
  "node|Node.js|node|$NODE"
  "git|Git|git|$GIT"
  "tailscale|Tailscale|tailscale|$TS"
  "claude|Claude Code|claude|curl -fsSL https://claude.ai/install.sh | bash"
  "codex|Codex|codex|curl -fsSL https://chatgpt.com/codex/install.sh | sh"
  "opencode|OpenCode|opencode|$OC"
  "cursor|Cursor Agent|cursor-agent|curl https://cursor.com/install -fsS | bash"
  "agy|Antigravity|agy|curl -fsSL https://antigravity.google/cli/install.sh | bash"
)

# Inside WSL, Tailscale runs on Windows; skip it here.
if grep -qi microsoft /proc/version 2>/dev/null; then wsl=1; else wsl=0; fi

ask() {
  [ $ALL = 1 ] && return 0
  read -r -p "$1 [Y/n] " a
  [ -z "$a" ] || [[ "$a" =~ ^[yY] ]]
}

printf '\n  \033[1mSwitchboard setup\033[0m\n  \033[2mInstalls only what you say yes to. Sign-ins stay with each agent.\033[0m\n\n'
for t in "${TOOLS[@]}"; do
  IFS='|' read -r id name cmd install <<<"$t"
  [ "$id" = tailscale ] && [ $wsl = 1 ] && continue
  if command -v "$cmd" >/dev/null 2>&1; then
    printf '  \033[32m%-14s installed\033[0m\n' "$name"
    continue
  fi
  if ask "  $(printf '%-14s' "$name") missing. Install it?"; then
    printf '    \033[2m> %s\033[0m\n' "$install"
    bash -c "$install" && hash -r
    export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$PATH"
    command -v "$cmd" >/dev/null 2>&1 && printf '    \033[32m%s installed\033[0m\n' "$name" || printf '    \033[33m%s may need a new shell before it shows up\033[0m\n' "$name"
  fi
done

cat <<'EOF'

  Next:
   1. Open each agent once to sign in (claude, codex, opencode auth login, cursor-agent login, agy).
   2. Sign in to Tailscale on this computer and your phone, then turn on remote access in Switchboard → Devices.
   3. Optional: LM Studio (https://lmstudio.ai) or Ollama (https://ollama.com) for local models in OpenCode.
   4. Switchboard → Settings → Setup shows the same list, plus extra accounts and shared tools.

EOF
