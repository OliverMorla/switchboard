# Roadmap

What's left before Switchboard can be promoted widely, what comes next, and known issues. Check items off as they land, and keep the newest decisions at the top of each section.

## Non-negotiable

These come before promoting Switchboard widely: they protect users, or they keep a release from failing on someone else's machine.

### Trust and safety

- [ ] **Code signing.** Windows (Authenticode or Azure Trusted Signing) and macOS (Developer ID plus notarization). The release workflow already uses the `WIN_CSC_*`, `MAC_CSC_*` and `APPLE_*` secrets when they're set. Signing removes the SmartScreen and Gatekeeper warnings and most antivirus false positives.
- [ ] **VirusTotal on every release.** Scan each installer, put the results and SHA-256 hashes in the release notes, and automate it in the release workflow with a `VT_API_KEY` secret. v0.2.0 was scanned by hand: the arm64 `.dmg` got one Microsoft ML false positive (`Trojan:Script/Wacatac.B!ml`). Report it at microsoft.com/wdsi/filesubmission.
- [ ] **HTTPS for Local network mode.** It's plain HTTP today, fine for home Wi-Fi but not shared networks. One option is a self-signed certificate whose fingerprint the app shows, so the phone can compare it. Another is a local CA. Do this before Local network becomes the default or is described as secure.
- [ ] **`sb` must not cross hubs.** When `SWITCHBOARD_URL` and `SWITCHBOARD_TOKEN` point at another hub, `sb` still sends through the current line's inbox (`SWITCHBOARD_INBOX`), so messages reach the wrong hub's lines. An explicit URL should win.
- [ ] **Old history.** GitHub can keep commits from before the public squash reachable by their direct link. Ask GitHub Support to remove the cached views, or recreate the repo. Never push the local `private-history-backup` branch.
- [ ] **`SECURITY.md`.** Say how to report a vulnerability privately. Switchboard runs shells and gives remote control of a computer, so reports need a private channel.

### Releases that work

- [ ] **Install test on real machines for each release.** Windows 10/11 (clean VM), macOS on Apple Silicon and Intel. The smoke test: open a line, pair a phone, hand work from one agent to another, auto-update from the previous version.
- [ ] **Update the GitHub Actions.** `ci.yml` and `release.yml` use `actions/checkout@v4` and `actions/setup-node@v4`, which target Node 20. GitHub has deprecated Node 20 and runs them on Node 24 for now, and every run warns about it. Move to the current majors (checkout v7, setup-node v7 as of December 2026), read their changelogs for breaking changes, and check that a test tag still builds and publishes before the next real release.
- [ ] **Cross-platform tests.** The suite only passes on Linux (POSIX paths and file modes), so the release workflow tests there. Make it pass on `windows-latest` and `macos-latest` too.
- [ ] **Gemini with a real session.** Check that Switchboard's tools work end to end with an API key. Personal Google sign-in no longer works for Gemini CLI ("migrate to Antigravity"), so Setup should tell Google users that.
- [ ] **Project search on Windows and macOS.** Settings → Projects → Search this computer has only been run on Linux. On a real Windows PC, check that it walks each fixed drive and WSL's home in reasonable time and skips system folders. On a Mac, check that it skips Library and doesn't trigger a privacy prompt for each protected folder.
- [ ] **Clean up stale Gemini extensions.** If the hub crashes, a line's `switchboard-<id>` Gemini extension can be left behind (disabled, so harmless). Sweep these when the hub starts.

### Open-source basics

- [ ] `CONTRIBUTING.md` (setup, `npm run check`, how releases work), plus issue and pull request templates.
- [x] A demo video and a short loop for the README, plus pictures in dark and light. All made from real captures by `demo/`.

## Next features

Ordered by how much each would help people adopt Switchboard (see the comparison in the v0.2.0 notes).

1. **Pairing without Tailscale, everywhere.** Local network pairing is done. Next is an optional end-to-end encrypted relay, for reaching home from elsewhere without Tailscale.
2. **Quota and refusal failover as the headline feature.** Continue automatically, and visibly, in another account, agent or local model, with a brief and a timer until the limit resets.
3. **Review and compare.** A diff viewer per worktree line, then commit or open a pull request. Also "send the same task to Claude and Codex, keep the better result".
4. **ACP support and a published messaging spec.** Run any agent from the ACP registry as a line, and document the `sb`/MCP messaging so other tools can use it.
5. **Linux desktop build** (AppImage and deb).
6. **Sandboxed lines** (Docker or devcontainer) for unattended work, paired with approvals from the phone.
7. **Native phone apps**, for reliable push notifications on iPhone.
8. **Automations.** Start lines from GitHub, Linear or Slack events, or on a schedule.

## Known issues

- **Agents couldn't finish job applications in Chrome (found 2026-12-21; fixed in 0.5.22).** There was no file upload, a native `<select>` couldn't be picked, custom radios couldn't be clicked by ref, and scrolling moved the page behind a modal. New `switchboard_browser_upload`, `switchboard_browser_select` and `switchboard_browser_downloads`, along with the rest in design.md (*Phase 5c, fifth version*). The Chrome extension needs a Reload (0.6.0).
  - **Not checked yet:** the real sites (LinkedIn Easy Apply, Indeed, ADP Workforce Now) in a real profile.

- **Windows' passkey dialog froze screen-share input (found 2026-12-20; fixed on branch `protected-prompts`, not merged).** Windows drops input from normal apps into windows that run at a higher integrity level (UIPI): its passkey dialog (`CredentialUIBroker.exe`, 0x200A) and admin apps. Switchboard's input helper threw the error away, so the cursor just froze. Now the screen share notices the window in front and tells the viewer, who can answer it through Sign-in screen access or stop the page's request. Agents are told in their browser tool answers, and `switchboard_app_windows` lists the dialog as protected. Design and evidence are in design.md (*Windows that remote input can't reach*).
  - **Repro:** Windows 11, share the screen, open a page in Chrome that calls `navigator.credentials.get` (rpId `localhost` on a localhost page works), and move the viewer's pointer.
  - **Close it:** Switchboard Host can now close Windows' passkey and sign-in dialogs (Cancel, never approve) for the app on this PC. Cancelling the page's request leaves Windows' dialog open (measured), so this is the one-tap way. Existing installs need Settings → Devices → Sign-in screen access → *Update*.
  - **Checked:** Host from this branch installed on the desktop PC closed two real passkey dialogs in 142 ms.
  - **Still open:** the whole path from the viewer's *Close it* through an installed app with this branch; answering through Sign-in screen access for real (needs the Host PIN); the PowerShell fallback's `probe`; an admin app in front; a real phone.
  - **Found on the way:** on the phone, Tab stays on the Menu button after opening the screen from the menu sheet.

- Some hub end-to-end tests (`test/hub.int.test.ts`) are timing-sensitive: a full run occasionally fails one or two (a different one each time) and passes when rerun. Replace the fixed waits with waiting for the event.
- On a 390 px phone screen the terminal is clipped by a few pixels at the right edge.
- The palette says "No line or agent called @x" when @x is the focused line itself. It should say that's this line.
- Local network mode picks its addresses when it's turned on. After changing networks, turn it off and on again; this should refresh on its own. Pairing links from Local network can't be added under Other hubs, which only accepts tailnet addresses.
- Since Gemini CLI 0.72, the usage-statistics opt-out can't be set for one launch. Settings → Privacy says how to turn it off in Gemini's own settings.

## Done

- [x] v0.2.0: first public release, MIT license, clean history, VirusTotal results in the release notes.
- [x] Release workflow: tests run on Linux, builds go into a draft that's published once both platforms are in, and unset signing secrets are skipped.
- [x] macOS builds: node-pty's `spawn-helper` is executable, and unsigned builds get an ad-hoc signature (not "damaged").
- [x] Gemini lines get Switchboard's tools through an extension of their own: off everywhere else, no secrets in the file, and removed with the line. Gemini 0.72 ignores per-launch system settings, which broke the old approach.
- [x] Local network pairing with a QR code, without Tailscale.
- [x] The pairing QR code is dark-on-white in both themes, so it scans.
- [x] Search this computer for projects (Setup and Settings → Projects): it finds folders with .git, .gitignore, package.json, Cargo.toml and similar anywhere on the drives or in the home folder, and adds the ones you pick.
