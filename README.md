# Switchboard

**One board for every coding agent, on every device you own.**

Run Claude Code, Codex, OpenCode, Gemini, Cursor Agent, Antigravity and local open-weight models side by side, as real terminals. Let them message and hand work to each other. Then pick up the same live sessions from your phone or another computer, and watch or drive the host's screen to test what they built.

[![License: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/OliverMorla/switchboard?color=ff5a1f)](https://github.com/OliverMorla/switchboard/releases/latest)
![Windows · macOS](https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS-555)

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/lines-dark.png">
    <img src="docs/media/switchboard-loop.webp" width="900" alt="Typing @codex in a Claude Code line sends the work to Codex. A page opens beside the line and updates. A question is answered from a phone.">
  </picture>
</p>

<p align="center"><a href="https://cdn.jsdelivr.net/gh/OliverMorla/switchboard@main/docs/media/switchboard-demo.mp4">Watch the demo (1:14)</a></p>

## Why Switchboard

You already pay for more than one agent, and each is best at something different. Switchboard is the switchboard operator between them. It doesn't replace any of them.

- **Every agent, unmodified.** Each line is the vendor's own CLI in a real PTY, with its own sign-in, its own slash commands and its own updates. Switchboard never reads or copies logins.
- **Agents that talk to each other.** Type `@codex review this` in any line, or let an agent call `switchboard_handoff` / `switchboard_ask` over MCP. The other agent gets a brief with the context, not a copy-paste.
- **Out of quota, or a refusal? Keep going.** When a line hits its usage limit (or declines a task), Switchboard offers to continue in your second account, another agent, or a local model, with a handoff brief. When only one model runs out (say Fable, with the plan at 81%), the line switches to the next best model for its task and keeps its conversation. Usage meters show where each plan stands.
- **Open-weight models as first-class lines.** LM Studio and Ollama on this machine, or a model server on another machine on your tailnet (a Mac Studio running Qwen, say), become `@qwen`-style lines that other agents can hand work to.
- **Your sessions follow you.** A background hub owns the terminals, so closing the window never ends a line. Your phone (an installable PWA), your laptop or your Mac connects to the same live screens over Tailscale.
- **See the screen, not a screenshot.** From your phone, view and control the host computer's desktop (trackpad mode, several monitors) to check what an agent just built. Publish a dev server port to your tailnet with a QR code and open it on the phone.
- **Stay in control from anywhere.** Approve `git push`, `rm -r` or deploys from the app, a push notification or Telegram. Set a daily spending cap, and use **Stop all**.
- **Built for Windows and WSL too.** Most agent tools are Mac-first. Switchboard runs Windows and WSL agents side by side, and moves a line between them with its conversation.
- **Private by default.** No telemetry, no account, no cloud relay. It also turns off each agent's own telemetry.

## Download

Get the latest installer from [**Releases**](https://github.com/OliverMorla/switchboard/releases/latest):

| | File |
|---|---|
| Windows 10/11 (x64) | `Switchboard-Setup-<version>.exe` |
| macOS, Apple Silicon | `Switchboard-<version>-arm64.dmg` |
| macOS, Intel | `Switchboard-<version>-x64.dmg` |

The builds aren't code-signed yet, so the first launch needs one extra step:

- **Windows:** SmartScreen says "Windows protected your PC". Click **More info → Run anyway**.
- **macOS:** open the app once, then go to **System Settings → Privacy & Security → Open Anyway**. Or run `xattr -dr com.apple.quarantine /Applications/Switchboard.app`.

Every release's installers are scanned on VirusTotal; the links are in the [release notes](https://github.com/OliverMorla/switchboard/releases).

**You'll also need:** at least one agent CLI signed in with your own account (Setup installs them for you), and, to reach it from your phone or other machines, either [Tailscale](https://tailscale.com) (secure from anywhere) or the **Local network** option in Settings → Devices (home Wi-Fi, no account needed). Installed apps update themselves from GitHub Releases.

## See it

**Your agents, side by side.** Lines are grouped by project, and each one is a real terminal.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/media/lines-light.png">
  <img src="docs/media/lines-dark.png" alt="Claude Code and Codex working side by side on the same project, with lines from three more projects in the sidebar">
</picture>

**Pass work along.** Type `@codex` and your message, in the palette or inside any line.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/media/mention-light.png">
  <img src="docs/media/mention-dark.png" alt="The command palette with “@codex write tests for the checkout form”, ready to send to Codex">
</picture>

**See the page beside the work.** Dev servers open next to the line that runs them.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/media/browser-light.png">
  <img src="docs/media/browser-dark.png" alt="A Claude Code line on the left and the checkout page it built in the browser panel on the right">
</picture>

**Pick it up on your phone.** The same lines, in a Home Screen app over your tailnet: a chat view, one-tap answers, voice mode and push notifications.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/media/phone-light.png">
  <img src="docs/media/phone-dark.png" alt="Three phone screens: the list of lines, a line as a chat, and a question with Yes and No buttons">
</picture>

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: light)" srcset="docs/media/limit-light.png"><img src="docs/media/limit-dark.png" alt="A line that ran out of quota, with a button to continue in another agent"></picture> | <picture><source media="(prefers-color-scheme: light)" srcset="docs/media/groups-light.png"><img src="docs/media/groups-dark.png" alt="The memory menu of a project in the sidebar: pause the idle line, pause both, or end both"></picture> |
| Out of quota? Continue in another agent | See what a project’s lines use, and pause them |
| <picture><source media="(prefers-color-scheme: light)" srcset="docs/media/start-light.png"><img src="docs/media/start-dark.png" alt="An empty pane offering a project and an agent to start"></picture> | <picture><source media="(prefers-color-scheme: light)" srcset="docs/media/history-light.png"><img src="docs/media/history-dark.png" alt="Past chats from Claude Code and Codex, newest first"></picture> |
| Start any agent in any project | Find any past chat, from any agent |
| <picture><source media="(prefers-color-scheme: light)" srcset="docs/media/editor-light.png"><img src="docs/media/editor-dark.png" alt="The file editor beside a line, with the project’s files and an example .env.local open"></picture> | <picture><source media="(prefers-color-scheme: light)" srcset="docs/media/guide-light.png"><img src="docs/media/guide-dark.png" alt="Step three of the setup guide: what the sidebar shows"></picture> |
| Edit any file, `.env` too | A six-step guide sets it up |

<sub>Real captures of the app with a demo workspace: the projects are invented and the agents follow a script.</sub>

## Set up a new machine

The app walks you through it: the first time it opens on the hub computer it starts at **Settings → Setup**, which shows what's installed (on Windows and in WSL), installs what's missing in a visible line, opens each agent's own sign-in, and shows whether each agent and extra account is signed in (from the CLI's own status command). From a terminal instead:

```bash
bash scripts/setup.sh                                                  # macOS, Linux, WSL
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1             # Windows (-All: no questions, -Wsl: also inside WSL)
```

Both ask before installing anything, use each vendor's own installer (Claude Code, Codex, OpenCode, Cursor Agent, Antigravity, plus Node.js, Git and Tailscale), and never touch logins: every agent signs in with your own account the first time you open it.

## Build from source

**Windows, with the repo in WSL**: the app is a Windows program, since it starts Windows agents through ConPTY. From the repo in WSL:

```bash
npm run win            # mirror to %LOCALAPPDATA%\switchboard-build, install if needed, build, start
npm run win -- -Dist   # build the Windows installer there
npm run check          # typecheck and tests (in WSL)
```

**macOS, or a repo on the machine's own disk:**

```bash
npm install
npm run dev        # hot-reload development
npm run build && npm start
```

Package: `npm run dist:win` (NSIS installer) on Windows, `npm run dist:mac` (dmg) on a Mac. node-pty ships prebuilt binaries for both, so no compiler is needed.

Design, roadmap and checklists: [docs/design.md](docs/design.md).

## How it fits together

```
Hub (background process) ─┬─ node-pty sessions (ConPTY / forkpty) ── headless xterm mirror per line
                          ├─ HTTP + WebSocket on 127.0.0.1:47317 (token required)
                          ├─ inbox folder ← `sb` command inside lines (works from Windows and WSL)
                          └─ optional: `tailscale serve --https=7317` → https://<machine>.<tailnet>.ts.net:7317
Electron window ── a client of the hub, plus screen capture and input for the phone's remote screen
Renderer (React) ── same UI in the window, in a phone browser, or in another machine's app
```

- The hub runs on its own (Electron in Node mode), so closing or crashing the window never ends a line. The tray menu has "Stop hub". Lines and their last screen are saved, and agents that support it resume their conversation after a restart.
- The hub owns the terminals; every window and device is just a client. A device that connects late gets the exact screen through the headless mirror, not a replay.
- The last device you focus a line on sets its size.
- Settings changes (lines, remote access, pairing) are accepted only from the hub machine.

## Shortcuts

| | Windows / Linux | macOS |
|---|---|---|
| New line (default agent) | Ctrl ⇧ T | ⌘ T |
| Duplicate this line (same agent and project) | Ctrl ⇧ L | ⌘ ⇧ L |
| Duplicate it with a copy of its conversation | Ctrl Alt ⇧ L | ⌘ ⌥ ⇧ L |
| Line 1–9 from your list | Ctrl ⇧ 1–9 | ⌘ ⇧ 1–9 |
| Jump to open line 1–9 | Ctrl Alt 1–9 | ⌘ 1–9 |
| Command palette | Ctrl ⇧ P | ⌘ K |
| Open a project | Ctrl ⇧ O | ⌘ O |
| Open the current project in your editor | Ctrl ⇧ E | ⌘ E |
| Split / close pane | Ctrl ⇧ D / W | ⌘ D / W |
| Search history | Ctrl ⇧ F | ⌘ ⇧ F |
| Switch branch or worktree | Ctrl ⇧ B | ⌘ ⇧ B |
| Hand this work to another agent | Ctrl ⇧ H | ⌘ ⇧ H |
| Message an agent (`@…`) | Ctrl ⇧ M | ⌘ ⇧ M |
| Activity and stop all | Ctrl ⇧ A | ⌘ ⇧ A |
| Browser panel, and back to the line (desktop app) | Ctrl ⇧ U | ⌘ ⇧ U |
| File editor | Ctrl ⇧ I | ⌘ ⇧ I |
| Hide or show the sidebar | Ctrl ⇧ S | ⌘ ⇧ S |
| Hide the line, so the editor or browser panel gets its room | Ctrl ⇧ X | ⌘ ⇧ X |
| New window | Ctrl ⇧ N | ⌘ ⇧ N |
| Settings | Ctrl , | ⌘ , |
| All shortcuts (also the keyboard button in the sidebar) | F1 or Ctrl Alt H | F1 or ⌘ / |
| Hold to dictate | Right Alt (configurable) | Right Alt |
| Dictate in any app: press, talk, press again (desktop app) | Ctrl Alt ⇧ Space (or Scroll Lock, F9) | |

Plain Ctrl+C/D/K/W/T always reach the agent. Ctrl+C copies only when text is selected. Shift+Enter inserts a newline in agent lines.

## Projects

Switchboard scans folders of projects (by default `~/projects` inside WSL and `~/Projects` on the machine itself; change them in **Settings → Projects**). Each project shows its git branch, framework and when it was last touched, most recent first. A folder you add that is itself a project (it has `.git`, `package.json`, `Cargo.toml`…) shows as that one project, so a repo kept somewhere else, like `C:\Users\me\Games\space-game`, can be added on its own (or with `sb projects add <folder>`).

- **Ctrl ⇧ O** opens the picker: Enter opens your default line there, Shift+Enter picks another agent or an editor, Ctrl+Enter opens it in your editor.
- The **Start in** chips on an empty pane choose where new lines open. A new line opened while you're in a project line opens in the same project.
- WSL projects run the agent inside WSL (`claude` on Windows becomes `claude` in the distro), so it sees Linux paths and tools.
- **Windows | WSL switch** in each line's header (Windows hub): moves the line to the other side, with the conversation or starting fresh without it, in the same folder (`/mnt/c/…` ⇄ `C:\…`, `~/x` ⇄ `\\wsl.localhost\<distro>\…`). Claude Code and Codex keep the exact conversation: each side has its own `~/.claude` / `~/.codex`, so the transcript is copied across and resumed. Other agents get a handoff brief. Turn it off in Settings → Interface.
- **Continue in Chrome** (globe button on a line, Windows hub): Claude in Chrome's extension can't reach agents inside WSL, so this hands the work to Windows Claude Code started with `--chrome`. A WSL Claude Code line moves across with its conversation; any other agent hands off with a brief and keeps running. For browser control from inside WSL itself, Chrome DevTools MCP with `--autoConnect` (run through `cmd.exe /c npx …`) attaches to your running Chrome after you allow it at `chrome://inspect/#remote-debugging`.
- Editors: VS Code, Cursor, Windsurf, Antigravity, Kiro, Zed, JetBrains IDEs and Sublime are detected; pick yours in Settings → Projects. A folder opens where its files are: in WSL for a WSL folder (VS Code-family editors use their WSL support), on Windows for a Windows one, `/mnt/c/…` included, whichever side the line runs on.
- **Terminals:** PowerShell, Command Prompt, Ubuntu or your shell are under *Terminals* where you open a line, also in an empty pane after a split. PowerShell and Command Prompt stay Windows terminals in a WSL project too; Command Prompt can't open WSL folders, so there it starts in your Windows home folder. *PowerShell as administrator* is in the command palette: it opens in a window of its own, after Windows asks. It isn't a line on purpose: agents can type into lines, and mustn't reach an administrator's prompt.
- **File editor:** `Ctrl+Shift+I` opens a small editor beside your lines, for the line's own folder: env files first, then the folder tree, with tabs, colours, find and replace, and go to file (`Ctrl+P`). It reads and saves through the hub, so it works for WSL projects and from your other computers too. If an agent changed the file meanwhile, it asks whether to reload or overwrite. Files stay inside the project (links out of it are refused), up to 2 MB, and the timeline names each save but never what's in it. Whoever may type into a line may edit its files. `Ctrl+Shift+S` hides the sidebar and `Ctrl+Shift+X` hides the lines, so the editor or browser gets the whole window; press again to bring them back. On a Mac, use Cmd.
- **Open git repo:** a line's ⋯ menu and its right-click menu open the project's page on GitHub, GitLab, Bitbucket or your own server, when it has one.
- **Memory per group:** beside each group in the sidebar is what its running lines take, with everything they started (tools, MCP servers, dev servers). Click it to pause, end or clear them. **Pausing** ends a line's program, which frees its memory, and keeps its place and conversation; Resume (or Enter in the line) brings it back, and a paused line stays paused over a restart. Text you typed but didn't send isn't kept. An **ended** line uses no memory or processor either: it stays in the list only to show its last screen and to be resumed. Terminals can be ended, not paused. Agents can pause lines with `sb pause <line>`. A message to a paused line wakes it with its conversation, instead of opening a new one that knows nothing.
- **Pausing on its own:** Settings → Performance → *Pause unused lines* (after 5 minutes unless you pick another time, or never) pauses lines nobody has used. A line stays on if it's working, has a question open, runs something in the background, has text you haven't sent, answers on a dev server port, or is open on a screen; a line of yours that finished stays on until you've seen it, while a finished helper pauses (the line that opened it still lists it, and a message wakes it). *Pause idle lines now* does it at once and says how much memory came free. The *Lines* heading's ⋯ menu pauses, resumes or removes every line at once.
- **After a restart:** lines that were running come back paused, so nothing starts while the computer is still booting; each starts when you open it and press Enter, or when a message reaches it. *Start lines again after a restart* in Settings → Performance starts them all, one at a time.
- **Several lines at once:** Ctrl (⌘ on a Mac) + click picks lines in the sidebar, Shift + click takes everything between. Right-click one of them to pause, end or remove them together; *Select it with those lines* in a line's menu picks it and every helper under it.
- **Removed lines come back:** Undo puts a removed line back as it was. Later, *Put back removed lines* (in the sidebar's view menu and the command palette) lists them by project, the one you worked in last first, with helpers under the line that opened them. They return with their last screen and nothing starts until you resume one. An empty sidebar offers the last project's lines right away. The newest 300 are kept, on this computer only; *Clear this list* forgets them, and the bin beside a project (or *Delete* for the ones you tick) deletes them for good, with their last screens and everything they printed.
- **Setup guide:** Settings → Setup → Start goes through the choices people change most in six steps: look, default agent and editor, sidebar, alerts, microphone, and this computer. It opens by itself the first time.
- **Removing a line** takes it out of the list and keeps its chat: Undo in the message that follows, or find it in past chats.

## Conversations

- **Each line keeps its own conversation.** Claude Code lines start under an id Switchboard picks (`--session-id`), so a restart, the hub coming back, or Resume opens exactly that chat, even with two Claude lines in one folder (before, both picked up the folder's newest chat). Codex and OpenCode lines get their id from the agent's own files once they've answered.
- **History in every line's header** (clock icon): the project's past conversations from every agent, Claude Code, Codex and OpenCode, on Windows and in WSL, newest first. Type to filter; 3+ letters also searches inside them. Enter switches this line to that chat when it's the same agent, side and folder and the line isn't working; otherwise it opens beside (Shift+Enter always does).
- **Search history → Chats** (Ctrl ⇧ F) finds any chat on the machine by project, words or branch.
- **Duplicate** (Ctrl ⇧ L, or the line's menu) opens the same agent in the same project. **Duplicate with this conversation** (Ctrl Alt ⇧ L) starts the copy with everything the first line knows (`claude --resume <id> --fork-session`, `codex fork <id>`, `opencode --session <id> --fork`); the two then go their own ways.
- **Lines that share a project know about each other:** `sb peers` (or the `switchboard_peers` tool) shows what every other line on the project is doing, the files it changed and the end of its screen. Each agent line is told to check before larger edits.

## Agents working together

Every line has a call sign (`@claude`, `@codex`, `@codex-2`; rename it from the line's header).

- **Type `@codex …` right in a line:** at the start of any agent's prompt, `@codex fix the failing test` + Enter goes to codex with this line's recent output as context, instead of to the agent you're in. `@codex` on its own hands the whole task over with a brief. (Setup → *Catch @agent in a line*.)
- **Agents talk natively (MCP):** each Claude, Codex, OpenCode and Gemini line gets Switchboard's MCP server for that launch only (`--mcp-config`, `-c mcp_servers…`, `OPENCODE_CONFIG_CONTENT`, and for Gemini an extension of the line's own that's off everywhere else and removed with the line), so "hand this to codex" or "ask opencode for a second opinion" just works: `switchboard_handoff`, `switchboard_send`, `switchboard_ask`, `switchboard_reply`, `switchboard_lines`, `switchboard_resources`, `switchboard_status`, `switchboard_attach_image`. Your own agent configs aren't edited, apart from that Gemini extension. Cursor and Antigravity use the `sb` command below.
- **Message a line:** type `@codex fix the failing test` in the palette. It goes to that agent's line in the same project, or starts one. Shift+Enter also attaches the current line's last reply.
- **Hand work over:** the line's menu → *Hand this work to*, or `/continue @codex` inside Claude Code or Codex (Settings → Agents → Install). Switchboard writes a brief to `~/.agents/handoffs` in the `/pickup` format, sends it to the other line, and marks the first one "Handed to @codex".
- **Declined:** when an agent ends by saying it can't help, the line offers *Continue in @opencode* (open-weight or local models) with a brief. You tap it; Switchboard never does it on its own. Choose other agents per agent with `declineTo` in agents.yaml.
- **Usage meter:** Claude Code (on a plan) and Codex report how much of their 5-hour and weekly limits each sign-in has used. Each line shows its own in its header; Activity lists every sign-in with reset times. At 90% (Settings → Limits) you're offered the hand-over before the agent's own warning.
- **Out of quota:** when a line's plan runs out (or passes the mark in Settings → Limits, 90% by default; the agent's own "close to your limit" notes count only from 90%), you get "Continue in @next". Next means another account of the same agent first, then the agent best at the line's task (coding, reasoning or agentic, from the benchmark scores in `models.yaml`), with the fallback list breaking ties, skipping any that are out too. Turn on automatic hand-over in Settings → Setup.
- **One model out:** when the limit is one model's ("You've hit your Fable limit"), or a line stops while its plan is still under the mark, the line offers *Switch to Opus 5.5* (the best model left for its task): `/model` in the same conversation, then it carries on.
- **Default model:** Claude Code lines start on Opus 5.5 at high effort unless the line picks its own (`--model`, `--effort`, or `defaults` in agents.yaml).
- **Inside a line,** agents can also use every command in the next section, and run `sb send <name> <text>`, `sb continue <name>`, `sb status <text>`, `sb shot [file] [-m caption]` (no file: a screenshot of this computer's screen), `sb lines`, and `sb ask <name> <question>` (the answer arrives as a message; add `--wait 60` to block for it), answered with `sb reply <id> <answer>`.

### Any agent, from any terminal: the `sb` command

`sb` also works **outside** Switchboard, so Claude Code in another window, a Codex run, a script, or any other agent harness on the hub machine can drive it. It finds the hub on its own (its config file on Windows, from WSL, or on a Mac) and talks to it over the hub's local connection.

```bash
sb lines --all                                   # every line: call sign, agent, state, project, id
sb logs [--problems] [-n 200]                    # Switchboard's own log: errors, crashes, freezes, memory over time
sb resources                                     # memory on Windows and in WSL, CPU, GPU, disks: room for another line?
sb projects add "C:\Users\me\Games\space-game"  # a project outside ~/projects (also /mnt/c/… or a WSL path)
sb open codex --in space-game "Fix the build in apps/launcher" --wait 600   # start it, prompt it, wait for the answer
sb send @claude --in space-game "Now run the tests" --wait 300
sb read claude --in space-game -n 80           # its screen as plain text
sb input claude "yes" ; sb press claude esc     # answer a prompt on that line
sb wait codex --timeout 600 ; sb stop codex ; sb close codex ; sb resume codex
sb open claude --in space-game --model opus --effort high   # any agent that takes them (agents.yaml model/effort)
sb children claude ; sb children --all           # the lines a line opened, closed ones too, with their chats
sb duplicate claude --fork                       # a second line with a copy of this conversation
sb chats --in webshop ; sb chats open <id> --here # every agent's past chats for a project; switch to one
sb chats read --in space-game launcher notes      # read the newest chat that mentions them: what was said,
                                                 # the files it changed, the commands it ran (no reopening)
sb chats read <id> --from 40 --count 20          # page through a long one; --files lists every file it touched
sb chats --since 2d --agent codex ; sb search "cargo build"   # recent chats; what any line printed, ended ones too
sb chats delete <id> --dry-run                   # what deleting a chat would remove, and what stays; then without --dry-run
sb chats delete --project webshop ; sb removed delete <id>    # every chat of a project; a removed line and its output
sb split plan.json --wait 1800                   # one line per task, each with its prompt (see /split)
```

- Every command takes `--json` and prints `{ "ok", "message", "data" }`. Exit codes: 0 ok, 1 error (the message says what to do next), 2 timed out, 3 the hub isn't running.
- `send` and `open` with a prompt tell the other agent the text came from an agent, not you (`--as "Desktop Claude"` names the sender). `input` types exactly as you would.
- `--wait N` returns when the line has stopped working and its screen has been still for 1.5 s, and prints the screen.
- `sb mcp` serves the same as MCP tools for agents outside Switchboard, e.g. `claude mcp add switchboard -- sb mcp`.
- **Past conversations for agents:** say "check the last chat about the launcher" and the agent finds it (`switchboard_chats`) and reads it (`switchboard_read_chat`): your prompts and its replies (only the turns that match, with a search), the files it changed, which it can then open, and the commands it ran. It works for Claude Code, Codex and OpenCode chats on Windows and in WSL, and for a line that's open now. `switchboard_search_output` searches what every line printed, for agents that keep no transcript.
- **`/split <task>`** (a Claude Code and Codex skill, from Settings → Agents → Install): the agent reads the code, cuts the task into pieces that own separate files, writes a complete prompt for each, and runs `sb split` to open one line per piece, with the agent, model, effort and (optionally) git worktree each needs. Add `--plan` to get copy-paste prompts instead. Each piece is told it's part of a split, works only on its part and reports back to the lead.
- **Settings → Agents → Install** puts `sb` in `~/.local/bin` (on Windows and in WSL; it won't replace an `sb` that isn't Switchboard's) and adds a `/switchboard` skill to Claude Code and Codex that teaches them all of this. Inside a line `sb` is already on PATH.
- Inside a line, `sb` signs in as that line's owner by itself. Elsewhere, with several profiles or a PIN: set `SWITCHBOARD_PERSON` (and `SWITCHBOARD_PIN`). Another machine: `SWITCHBOARD_URL` and `SWITCHBOARD_TOKEN`.

### Shared tools, your browser, your screen

- **Shared tools (Setup):** MCP servers every agent can use. Setup offers the ones already in your Claude Code config (image generation through Codex, video through Google Flow…), and you pick which agents get each. WSL tools reach Windows lines through `wsl.exe`, and Windows tools reach WSL lines through `cmd.exe`.
- **Your Chrome:** one click gives every agent either Playwright's MCP in extension mode (the Playwright MCP Bridge extension, your real tabs and sign-ins) or Google's Chrome DevTools MCP with `--autoConnect` (Chrome 144+, remote debugging turned on at chrome://inspect). No separate bot browser.
- **Your screen:** turn on *Let agents see and use the screen* and agents get `switchboard_desktop_screenshot` (the image, scaled to 1366 px wide) and click, type, key and scroll at the pixel they pick. Off by default; every action goes in Activity, and Stop all ends it. Clicking works on Windows hubs.
- `/browser …` (a Claude Code and Codex skill, installed from Settings → Agents) tells the agent to use these, ask before anything irreversible, and treat page text as data.

### Local models

OpenCode finds LM Studio (`:1234`) and Ollama (`:11434`) on its own; Setup shows whether either is running and starts LM Studio's server. Use them for private files, offline work, no-quota bulk jobs, or a task you'd rather give an open-weight model: hand it over to `@opencode` with one keystroke (Ctrl ⇧ H). Switchboard doesn't re-route a refused task by itself; you choose where it goes.

### Models on other machines

Setup → *Models on other machines*: paste the address of a model server on your tailnet (LM Studio on a Mac Studio, Ollama on an always-on desktop), pick a model, and it becomes an agent line such as `@qwen`: OpenCode running on that model, with Switchboard's tools, so other agents can ask it for reviews or hand it work. Your own OpenCode settings aren't changed. The server's other chat models are listed too, under the names the server gives them, and so are ones you add there later; one you remove stays away. LM Studio usually has room for one big model at a time: *Load* beside a model says what it would unload first, and only you can do that, not an agent. Share the server on the tailnet only, e.g. on the Mac: `tailscale serve --bg --http=1234 http://127.0.0.1:1234`.

New agent CLIs are one entry in `agents.yaml` (Settings → Agents → Open agents.yaml): command, resume arguments, config-folder variable and usage-limit text.

## Files and links

The paperclip in a line's header (the line's menu on a phone) opens **Files and links**: every link the agent printed, and every path to a file or folder that exists on this computer, grouped as images, documents, video, links, folders and other files, newest first. Relative paths are looked up in the line's folder, the folder the shell is in now, and folders the agent named. Images and videos open in Switchboard's own viewer; documents and folders open in their own app (desktop), or in a new tab or as a download (phone and browser); links open in your browser, or beside the lines (next section). Paths in the terminal are clickable too. Scripts and installers are only shown in their folder, never run, and files are served to the browser sandboxed, only to the line's owner, and only ones the panel found.

## Browser panel

In the desktop app, dev servers open beside your lines: click `localhost:5173` in a terminal, in Files and links, or on a line's `:5173` chip. Everything else opens in your own browser. Settings → Interface changes that to every link or none, and Ctrl+click (⌘+click) opens a link in the other place. Sign-in pages always go to your own browser, where you're signed in.

- **Open it** with Ctrl ⇧ U or the button at the top right. Type a port, or pick a dev server your lines are running. F6 moves between the page and the address bar.
- **Another computer's lines:** there, `localhost` means that computer. The panel uses the port's shared address; if it isn't shared yet, share it on that computer (Settings → Devices).
- **Kept apart:** pages run in their own sandbox, with their own cookies. They can't reach Switchboard or its hub, use the camera, microphone, notifications or location, read your clipboard, or save files. Certificate errors can't be skipped. *Clear the panel's data* is in Settings → Interface.

## General and Research

- **General chat** (Ctrl ⇧ G, or the General chip under Start in): any agent in a folder of its own (`~/.switchboard/general`) for questions that aren't about a project, even while a project line is focused. `sb open claude --in general` does the same.
- **Research** (Ctrl ⇧ R, or Research on the phone's new-line sheet): type a question and pick an agent. It opens a Research line (`~/.switchboard/research`) with extra MCP servers the agents' own web search doesn't cover: Context7 (library docs), DeepWiki (GitHub repos), Exa (semantic search and full pages) and Firecrawl (JavaScript pages and PDFs), none of which need a key. arXiv, Microsoft Learn and Hugging Face can be turned on, and free Tavily, Exa or Jina keys add deep research (Settings → Research). The agent writes a report with sources to `reports/` there.

## Limits

Settings → Limits:

- **Ask before risky steps** (off unless you turn it on in Settings → Limits; the agents' own permission modes, like Claude Code's auto mode, already decide, and a line left overnight shouldn't stop on a question): a Claude Code line holds `git push`, `rm -r` (build output like `node_modules` excepted), `git reset --hard`, deploys and publishes, and `DROP`/`TRUNCATE`/`DELETE` without `WHERE` until you allow it, from the app, your phone or Telegram (with control from Telegram on). No answer in 10 minutes means no. It's a Claude Code hook added for that launch only; your own settings aren't changed. Codex and the others ask in their own line.
- **Daily spending cap:** paid API use (Claude Code on an API key, and what OpenCode records for paid providers). A heads-up at 80%; at the cap, the lines that are spending are stopped until you raise it.
- **Memory for agents (Windows):** hard limits Windows enforces, so a game or anything else keeps its room. Lines on Windows share one cap together with every tool they start (16 GB to begin with; it applies right away, also to running lines). WSL's size is the `memory=` line in `.wslconfig` (32 GB to begin with, when you have none; it applies when WSL next starts). Those fit a 64 GB computer. On a smaller one, lines on Windows start with a quarter of the memory, at least 8 GB and at most half, and WSL keeps its own default of half. A size you picked, "No cap" included, is never changed.

## How busy the computer is

The foot of the sidebar shows memory, processor, graphics and disk use, for the computer the hub runs on. Click it for memory on Windows and in WSL apart, how much of its cap your lines use, each graphics card and each drive, and whether there's room for another line. The phone has the same in its menu. To hide it, use Hide in that panel, or the switch in Settings → Limits or Settings → Interface. The hub only measures while someone is looking or an agent asks.

**What's using the processor** is under its percentage: the line that keeps it busy, or that it's other programs. `sb resources` lists the busiest lines.

**Temperatures** stand beside the percentages: graphics cards of any brand and NVMe drives on Windows, and the chip and drive on Macs with Apple silicon. Windows gives the processor's temperature only to a program with a driver for it, so that one is a button: Settings → Limits → Processor temperature → **Set up** installs the signed [PawnIO](https://pawnio.eu) driver and reads the sensor with [Libre Hardware Monitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)'s library, in a small task of its own, after Windows asks for permission. Both downloads are checked against a fixed checksum first. There's no window, tray icon or open port, it reads nothing but the processor's temperature, and **Remove** takes it all out again. A few games with strict anti-cheat object to sensor drivers. If you already run Libre Hardware Monitor with its web server on, Switchboard uses that. The thermometer in the panel turns them off, as does the switch in Settings → Interface.

Agents see it too: `switchboard_resources`, or `sb resources` in any terminal, gives the numbers with a plain answer on whether another line fits. Opening a line (`switchboard_open`, `sb open`, `sb duplicate`, `sb split`) says so when memory there is nearly full, and opens it anyway.

## Work and gaming mode

**Standard**, **Work** and **Gaming** sit at the foot of the sidebar, in the command palette and in Settings → Performance, for the admin of the computer the hub runs on. A mode stays on, restarts included, until you switch back. The first time, Switchboard shows what a mode does before it does it, and each step has its own switch.

| | Windows | macOS |
| --- | --- | --- |
| **Gaming** | Pauses idle agent lines (busy ones when they finish) and says how much memory that freed, puts the rest behind your game, fastest power plan (Balanced on Ryzens with two halves and 3D cache, which need it), Game Mode on, background recording off, and stops the Microsoft services that are safe to do without (search indexing, SysMain with 16 GB or more, usage reporting, compatibility scans, offline maps). If you choose it: shut down WSL and close programs you pick | Pauses lines, puts the rest in the background, Game Mode for every game (needs Xcode), full power, and closes programs you pick |
| **Work** | Keeps the computer awake while lines run, and the fastest power plan if you choose it | Keeps the Mac awake while lines run, and full power if you choose it |

Each setting's old value is written down before it changes and put back when you return to Standard, unless you changed it yourself meanwhile. Stopping services, and changing power on a Mac, asks for an administrator once. Programs are asked to close, never forced, so one with unsaved work stays open. Security, updates, sound and networking are never touched. No mode can promise a number of frames: it helps most when the processor or memory is the limit, and little when the graphics card already runs flat out.

**Switch back to Standard before you uninstall Switchboard**, or the settings stay as the mode left them.

**System specs**, in the same tab, lists the computer's parts, screens and drivers, and points out what costs frames, like a screen below its top refresh rate or memory below its rated speed. It leaves out serial numbers, and Copy specs puts it all on the clipboard.

## Branches and worktrees

Click the branch chip in a line's header (or press Ctrl+Shift+B, ⌘⇧B on a Mac) to search branches and worktrees.

Every worktree (and every branch open in one) shows what's uncommitted there: **staged**, **edited** (not staged), **new** (untracked), conflicts, and commits not pushed (↑) or pulled (↓). The panel at the bottom lists the files the way `git status` groups them, for the row under your cursor. On a branch that isn't checked out anywhere, it shows which of your uncommitted changes would come along if you switched.

- **Enter** switches the line's folder to that branch, or moves the chat into that worktree.
- **Alt+Enter** opens the branch in its own worktree, under `<repo>/.worktrees/`, which git is told to ignore.
- An agent moves with a hand-over brief to a fresh line; a shell just changes folder.
- When other agents are editing the same folder, the picker offers to give this chat its own worktree.

## Activity and stop all

**Lines in the sidebar** are grouped by project by default, each group with its count and a + for a new line there. The menu next to "Lines" groups them by status (needs you, working, idle, ended), by agent, or not at all; sorts them by recent use (when you last typed into a line; agents working don't reshuffle the list), newest, oldest or name; and hides ended lines. Click a group's name to fold it; a dot on a folded group means a line inside needs you. Ctrl Alt 1–9 count the rows as you see them. The choice is kept on each device. Drag the sidebar's edge to make it wider or narrower (or focus it and use the arrow keys; double-click resets it). On Windows, a **WSL** or **Win** tag says where a project's lines run, on the group or on the line itself when a group mixes both.

**Helper lines** sit under the line that opened them. When an agent starts another line (`switchboard_open`, `sb open`, `sb split`, a duplicate, an `@name` message that opens a new line, or a handoff it starts), the new line is drawn indented under its parent, with guide lines, and the parent shows how many it opened: click that count to fold them. A helper whose parent is in another group says "for @parent" instead, and its header has a "for @parent" link back. `sb lines` marks them "(opened by you)" or "(opened by @parent)". Right-click a line and choose **Lines it opened** for all of them, also the ones that left the sidebar: click one to go to it, or to reopen its chat. Agents can read the same list: ask a line which sub-agents it opened or closed and it answers with `switchboard_children` (`sb children`), which also works for a parent that's closed itself. Only a line's own key can claim it as a parent, and the link survives restarts. Subagents an agent runs inside its own terminal (Claude Code's Task agents) aren't separate lines, so they don't show here. To get a line rather than one of those, ask for a **line**, a **helper line** (or sub-line) or a **Switchboard agent**: Switchboard's tools tell agents those words mean a new line, and that a plain "subagent" means their own.

**Activity** in the sidebar shows what's running and a timeline of starts, hand-overs, messages, questions and branch moves. The log lives in your data folder (`audit/audit.jsonl`), and each entry is hash-chained to the one before, so edits show. **Stop all** ends every line at once; admins can also stop everyone's.

## Profiles

Several people can share one computer. Profiles keep things tidy between people who trust each other; they aren't a wall. Every line runs as the same Windows or Mac user, so anyone who can open a terminal here can read everything that user can, other profiles and their PINs included. People who shouldn't see each other's work need accounts of their own on the computer. Each profile has its own lines, projects, history and agent sign-ins (its own `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, …, under `~/.switchboard/people/`), and an optional PIN. Personal Claude and ChatGPT plans are for one person, so each person signs in with their own account inside their lines. The first profile manages devices, remote access and other profiles. History search covers only your own lines unless both you and another person turn on "Share my history".

**Face ID instead of the PIN:** on your phone, open Switchboard at its Tailscale address (the `https://…ts.net` link), sign in to your profile, then Settings → Profiles → *Add Face ID on this device*: type your PIN once, then confirm with Face ID. From then on the profile picker on that phone shows *Use Face ID* (*Use Touch ID*, *Use Windows Hello* or *Use passkey* elsewhere), with the PIN under it. It's a passkey (WebAuthn), kept by the phone, so the computer never sees your face or fingerprint; it stores only the passkey's public key, the device's name and when it was added and last used.

- It needs a PIN on the profile, and the PIN stays: you can't remove it while passkeys exist, since it's the way in when a phone is lost.
- It works only at the hub's Tailscale HTTPS address. Over plain HTTP (*Local network* or *direct* mode) the button doesn't show, and the PIN screen says why.
- Settings → Profiles lists each device's passkey with *Remove*, which asks for your PIN and signs that device out: its open session, its remembered sign-in, its notifications (so it can't answer approvals) and any screen share, plus the PIN sign-in Face ID was added from (unless you're removing it from that same phone with your PIN). Changing or removing your PIN always asks for the current one. A change also removes every passkey (someone who learnt the old PIN could have added one), so add Face ID again afterwards, and it signs your other devices out and turns their notifications off. *Reset pairing* removes everyone's passkeys too, and removing a profile removes its passkeys with it.
- **Lost a phone?** Remove its passkey. If it was ever signed in with your PIN some other way (in Safari as well as from the Home Screen, say), change your PIN too, since Switchboard can't tell those sign-ins are the same phone. *Reset pairing* stops it connecting at all. None of these stops lines that phone started: they keep running, so look through your lines and stop any you didn't start (anything they already ran isn't undone).
- A wrong passkey counts like a wrong PIN: five lock the profile for a while. Agents (`sb`) can't add, remove or use passkeys, or turn notifications on or off.
- A sign-in with the PIN lasts 12 hours and renews itself each time the device reconnects. Until then the device doesn't need Face ID; *Switch profile* ends it.
- Face ID opens your lines, not the locks. A session it opened can't change the PIN or passkeys without the PIN, and Switchboard refuses it pairing, remote access, Telegram, other profiles, agents' setup, options, power and memory settings, and the administrator window. Sign in with the PIN for those; docs/design.md 8.2 goes through every action. It can still open lines, and a shell line can do whatever the computer's user can, which is why profiles aren't a wall.

**A second account of your own:** Settings → Setup → *Add account* next to the agent. It makes a line (`@claude-work`) with its own config folder and opens it so you sign in once. When the first account runs out, Switchboard offers (or, if you allow it, does) the hand-over to the other one before trying a different agent. Switchboard only starts the official CLIs; it never reads or copies logins.

## Phone

**No Tailscale?** Settings → Devices → *Local network* makes the hub reachable on your Wi-Fi or Ethernet address (only from private network addresses), and the same QR code pairs your phone. It's plain HTTP, so use it on networks you trust, like home Wi-Fi; notifications, the microphone and installing to the Home Screen need Tailscale HTTPS. On Windows, allow Switchboard through the firewall on private networks the first time.

Turning on access when Tailscale isn't ready says why and offers the fix: *Install Tailscale*, *Sign in to Tailscale* (opens Tailscale's sign-in page, then carries on), or *Turn on Tailscale*. Turning on HTTPS certificates for your tailnet is a one-time switch in Tailscale's admin console; Switchboard links you there when it's needed.

Open the hub's Tailscale address and pair: type the PIN you set in Settings → Devices (like Chrome Remote Desktop; only devices signed in to your own Tailscale account may try, and wrong PINs lock out and notify you), or scan the QR code there. The pairing page also lists your other computers running Switchboard, and the Machines list pairs another computer by its PIN. From the phone you can use every line, talk to it, hand work over, and (the managing profile only) see and control the computer's screen. The first time, the computer asks you to allow that device, and a bar on its screen shows while it's being viewed. Remote control works on Windows; on macOS it's view-only.

**Chat instead of a terminal:** lines are grouped by project, with the ones waiting for you on top and their questions as buttons. Claude Code, Codex and OpenCode lines open as a chat, read from the agent's own transcript: formatted replies, what it ran and changed folded into one line, and a box to answer in. Attach photos and files (or paste an image); they're saved on the computer for that line and removed with it. The terminal is one tap away under ⋯, and other agents open in it. Hold a line in the list for everything else you can do with it.

**Refresh:** the list keeps itself up to date, also after the phone was asleep. To be sure, pull it down at the top, or Menu → *Refresh lines*; if the connection died in the meantime, that makes a new one.

**Sideways:** turn the phone and the list stays beside the open line. **Menu** (top right) has search, past chats, activity, scheduled lines, how busy the computer is, its screen, notifications, voice, theme and settings.

**Voice mode:** tap the sound-wave button in a line and talk. Switchboard sends what you said, reads the answer aloud and listens again, with the screen kept on. It reads out questions too, and takes the number of your answer. Approvals that are hard to undo, that apply for good, or that are too long to read out need a tap. Say “repeat that”, “stop” or “hang up” at any time. It needs HTTPS (Settings → Devices), and replies use the phone's own voices. Turning speech into text uses the browser; an iPhone's Home Screen app can't do that, so there, add a key for an OpenAI-compatible speech server in Settings → Voice, or open Switchboard in Safari. Pick the microphone, and test that it hears you, in the setup guide or Settings → Voice. Claude Code's own voice mode and Windows voice typing always use the computer's default microphone, so if that's another one, *Use this one everywhere* changes it (Windows and macOS, in the desktop app).

**Home Screen:** the phone shows how to add Switchboard to the Home Screen (iPhone: Share → Add to Home Screen; Android: Install). It then opens full screen, like an app, and stays paired: an iPhone gives a Home Screen app storage of its own, so the install carries this phone's pairing with it. If it ever opens unpaired, paste the pairing link from Settings → Devices.

**Notifications when Switchboard is closed:** turn them on from the card on the phone's line list, or in Settings → Notifications. Approvals, questions, finished work and usage limits arrive like Telegram's (Settings → Notifications → What to send applies to both). On Android, an approval has Allow and Deny right in the notification; on iPhone, tap it to answer. They travel through Apple's or Google's push service, encrypted so only your device can read them, and need Switchboard opened over https (the tailnet link) and, on iPhone, from the Home Screen.

**Text size:** pinch the terminal with two fingers to make its text bigger or smaller; the lines rewrap instead of the page zooming.

On the remote screen, turn the phone sideways for the full picture. The screen works as a trackpad (tap to click, two fingers to scroll, hold to drag). Beside the picture (below it, upright) are Select all, Ctrl C, Ctrl V, Delete (hold to keep deleting), Enter, Alt Tab, Alt F4 (tap twice) and a microphone that types what you say; the keyboard button in the controls hides them. In a terminal, Ctrl+A goes to the start of the line, so hold Delete there instead. A Bluetooth keyboard connected to the phone types on the computer, with ⌘ as Ctrl; Ctrl+Alt+Shift hands it back to the phone. For games, the controller button puts a see-through Xbox controller on the screen: two sticks (double-tap and hold one to click it), a D-pad, A B X Y (slide between them), bumpers, triggers, View, Xbox and Menu, all usable at once. The computer sees a real Xbox controller, so it needs the ViGEmBus driver like a plugged-in controller does, and a direct connection. With several monitors, the monitor button flips between them and brings the pointer along.

**Clipboard and files on the remote screen:** text you copy on the computer lands on your device's clipboard (or behind a Copy button, where the browser asks first), and Ctrl+V on a PC, or the paste button, pastes your device's clipboard there. Drop files on the screen, or use the send button, to put them in Downloads\Switchboard on the computer; files you copy in Explorer show up as download links for ten minutes.

**Sign-in screen, lock screen and admin prompts (Windows):** screen capture can't see these, so a small Windows service shows them instead. Turn it on in Settings → Devices → Sign-in screen access with a PIN of its own (one Windows permission prompt). It starts with Windows, before anyone signs in, so after a restart you can open its page on your phone (Switchboard offers the link when it can't reach the computer), type the PIN, then sign in to Windows. While you're watching the screen, a lock screen or admin prompt opens that page over the stream. Only devices on your Tailscale account can reach it, wrong PINs lock it for longer each time, and it needs Tailscale's *Run unattended* so Tailscale stays connected before sign-in.

**Remote screen from another PC, and gaming:** open the remote screen from Switchboard on another computer (switch to that machine in the Machines list, then the command palette's *Screen*). The picture streams directly between the two computers (WebRTC over Tailscale or your local network), encoded in hardware where the computer can. Mouse and keyboard work as if plugged in: the pointer goes where you point, and keys go as physical keys, so games read them. They take over only once you click into the screen, and stop when you click elsewhere, so another remote tool on the same computer (Parsec, say) keeps its pointer and keys; the pointer is only moved to the monitor you show when it's on another one. Ctrl+Alt+Shift gives the keyboard back. The sliders button opens **Stream** settings:

- **Mode:** *Balanced* for desktop work; *Gaming* puts frame rate and low delay first, sends the computer's sound, and a click captures the mouse for raw movement (Esc frees it; in full screen it also takes Esc, Alt+Tab and the Windows key, so hold Esc to leave); *Sharp text* sends full 4:4:4 color, so small and colored text stays crisp. It is encoded on the shared computer's processor, so it suits work more than games, and the viewing device must be able to decode it (Chrome and the Switchboard app can).
- **Resolution** (native, this screen's size, or 2160p down to 720p), **frame rate** (30, 60 or 120 fps; 120 needs a 120 Hz display), **bitrate** (automatic, or a fixed 5 to 150 Mbps), **codec** (Auto picks H.264; AV1 or VP9 if you prefer), **sound**, and **stats** (resolution, frame rate, bitrate, hardware or software encoding and decoding, network delay, and what's holding quality back).
- **Controllers:** controllers on the viewing device become Xbox controllers on the shared computer, rumble included. This needs Windows and the free [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases/latest) driver installed there once.

If a direct connection can't be made, the picture falls back to images sent through Switchboard (slower, and without sound).

**Machines:** the sidebar lists your other computers on the tailnet and whether Switchboard runs there. Once you've paired one (Settings → Other hubs, with the link from that machine's Devices page), it shows that machine's lines; click one to switch this window there and open it.

**Terminals on your other computers:** a machine you can reach with SSH has a terminal button in the Machines list, and the command palette has *Terminal on …* for every computer named in your `~/.ssh/config`. On Windows that's the config in your user folder and the one in WSL (once WSL has run), and the terminal signs in from the side that has it. It's a normal `ssh` line: type your password or accept a new host there when it asks. When the other computer goes to sleep or drops off the network, the line says so within a minute, and Reconnect (or Enter) connects again.

- **Agents are kept out.** They can't read such a terminal, type in it, message it or end it through Switchboard, until you turn on *Let agents use it* for that one terminal (the robot button in its header, or its menu). This covers Switchboard's own commands and tools only: an agent that may run commands on your computer can run `ssh` itself, and what it may run is up to that agent's own permissions.
- **They open only from the computer itself**, not from a phone or another paired device. Once one is open, your paired devices can use it like any other line.
- What's on these terminals isn't written to disk, so it isn't in the history search and the screen is empty after Switchboard restarts.

**Shared ports:** when a line prints a local URL (`http://localhost:5173`), its header shows a `:5173` chip. Click it (in the desktop app, the arrow beside it, then *Share on your tailnet*) to publish that port on your tailnet (`https://<machine>.<tailnet>.ts.net:5173`, copied for you), then scan the QR code next to it to open your dev server on your phone.

**Titles in the Claude app:** with Claude Code's Remote Control on at startup, a line's session is named `[main] - project: topic`, or `[sub] - …` when another line opened it, so you can tell them apart there. The topic is the name you gave the line, else your first message. With Remote Control off, Claude Code names its sessions itself.

**Sign-in links:** when an agent prints a sign-in URL (Claude's login link, `codex login --device-auth`…), the line's header shows a QR button so you can finish signing in on your phone. The list is in Settings → Devices. Some dev servers need the tailnet host allowed, e.g. Vite's `server.allowedHosts`.

## Notifications

Settings → Notifications: desktop or browser notifications, plus your own Telegram bot. Paste the token from @BotFather, then scan the QR code that appears with your phone and tap Start. The link carries a one-time code, so only you can link, even if someone else finds your bot. Each alert's link opens that line on your phone. You'll hear when a line needs you, when a long task finishes, about usage limits and hand-overs (with a Continue button), and when someone asks to see the screen. Send `/status` to the bot any time, or `/pair` for a pairing link to open on your phone (Settings → Devices → *Send to Telegram* does the same). That link works once, for 10 minutes, and you're told when a device uses it; `/pair` needs control from Telegram. Replying to a message to type into that line is a separate switch, off by default. The token stays in the hub's config on this computer.

## Updates

Installed apps look for a new release shortly after starting and every 6 hours (Settings → About to turn this off). A found update downloads quietly. A small bar then offers **Restart now** or **Later**, and if you never press it, the update installs the next time you quit. Nothing is forced, and lines keep running in the hub through the update. A phone or browser that's open while the computer updates gets a **Reload** bar.

## Interface

Settings → Interface hides what you don't use, per device: the activity and history buttons, the branch chip, step text, screenshots, port chips, the mic button, @-catching, the update bar, the glowing lamps, and animations. Settings → Setup → Performance caps how many lines run at once. Lines you aren't looking at aren't drawn, and their output is batched, so many idle lines cost little.

## Releases

Push a `v*` tag: `.github/workflows/release.yml` builds Windows and macOS installers and publishes a GitHub release that installed apps update from. Code signing and notarization turn on when their secrets are set: see [docs/signing.md](docs/signing.md). Auto-update needs the releases to be public.

## Privacy

Switchboard has no telemetry and no account, and it starts each agent with its own telemetry off: Claude Code's usage metrics, error reports, `/feedback` uploads and surveys; Codex analytics and feedback; OpenCode sharing; Kimi telemetry (Settings → Privacy; Cursor and Antigravity keep this setting in your account with them, and Gemini CLI only reads it from its own `~/.gemini/settings.json`). Settings → Privacy also shows how much space each sign-in's chats take, deletes chats older than 7, 30 or 90 days, or all of them (Codex's through `codex delete`; chats open in a line are kept, and so is Claude Code's project memory), and clears the caches Claude Code documents as safe to delete.

**One chat, or one project's:** *Delete chat for good…* in a line's menu (right-click it, or its ⋯ button), the bin in past chats, both on the phone too, and `sb chats delete` show what goes and what stays, then ask. With a Claude Code chat go its sub-agents, file snapshots, prompts in Claude Code's recall, and the ended lines that had it open. A chat that's still open is kept until you pause its line, and so are Claude's memory and your files. OpenCode's chats can't be deleted from here: OpenCode leaves the text in its database. Codex keeps what you typed in its own prompt recall. Switchboard's activity log loses what it said about them: each entry stays with its time, marked as redacted. An agent that asks for a delete from inside a line has to wait for your OK in Switchboard.

Deleting removes the copies on this computer, not what a provider keeps on its servers.

Each profile has its own sign-in and chats for Claude Code, Codex, Gemini, Kimi and OpenCode (Cursor's projects and chats too, but not its sign-in; Antigravity has no setting for it).

The only thing Switchboard itself does on its own is the update check against this project's GitHub releases (Settings → About to turn it off). Remote access is off until you enable it, and is either Tailscale (never Funnel) or, if you choose it, your local network; Telegram, screen control and shared ports are off until you set them up.

## Files

- Config: `%APPDATA%\switchboard\switchboard.json` (Windows), `~/Library/Application Support/switchboard/switchboard.json` (macOS). It holds the pairing token; Settings → Devices → Reset pairing rotates it.
- Next to it: `lines.json` and `screens/` (lines to restore), `children.json` (which line opened which, kept after they close), `modes.json` (the mode you're in and the settings to put back), `history/<profile>/` (searchable output, capped at 400 MB each), `shots/`, `inbox/` (the `sb` channel), `mcp/` (per-line MCP configs, removed with the line), `tools.yaml` (shared tools), `logs/` (see below), and `agents.yaml` if you've added your own.

### Logs

When something goes wrong, `logs/` says what and when: `hub.log` (the part that runs your lines) and `app.log` (the windows). They hold errors with their stack, crashes of any part, freezes longer than two seconds, requests that took over five, lines starting and ending, devices coming and going, and every ten minutes how much memory and processor time Switchboard itself uses, so a leak shows as a number that only goes up. Each is capped at 10 MB. Nothing you or your agents write goes in, keys and tokens are blanked, and nothing is sent anywhere.

Settings → About → Logs copies the latest or opens the folder; `sb logs --problems` shows only what failed, also when the hub itself is down, so you can ask an agent to look.

## Contributing

Issues and pull requests are welcome. Run `npm run check` (typecheck and tests) before sending a change. [ROADMAP.md](ROADMAP.md) lists what's next and what must happen first; [docs/design.md](docs/design.md) has the design notes.

## License

[MIT](LICENSE)
