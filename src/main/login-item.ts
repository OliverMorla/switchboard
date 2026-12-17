/**
 * Whether Switchboard really starts when you sign in. Electron's `openAtLogin` only says the
 * entry exists: on Windows it stays true when the app is turned off in Task Manager → Startup
 * (the "startup approved" switch), and on macOS when the login item still waits for approval in
 * System Settings. Either way the app wouldn't start, so the switch has to read off.
 */
export interface LoginItemState {
  openAtLogin: boolean
  /** Windows: the Run entry exists and isn't turned off in Task Manager. */
  executableWillLaunchAtLogin?: boolean
  /** macOS 13+: SMAppService's status for the app. */
  status?: string
}

export function loginItemOn(platform: NodeJS.Platform, s: LoginItemState): boolean {
  if (!s.openAtLogin) return false
  if (platform === 'win32') return s.executableWillLaunchAtLogin !== false
  if (platform === 'darwin') return s.status === undefined || s.status === 'enabled'
  return true
}

/** macOS: the login item exists but waits for you to allow it in System Settings → Login Items. */
export const loginItemNeedsApproval = (platform: NodeJS.Platform, s: LoginItemState): boolean =>
  platform === 'darwin' && s.status === 'requires-approval'

/**
 * macOS: start at sign-in through a LaunchAgent in ~/Library/LaunchAgents rather than SMAppService.
 * SMAppService silently does nothing for an app that isn't notarized (Switchboard builds are signed
 * ad hoc), and it can't pass `--background`. The agent opens the app hidden, once, at each sign-in.
 */
export const LAUNCH_AGENT_LABEL = 'dev.switchboard.app.login'

/** The .app bundle around an executable (…/Switchboard.app/Contents/MacOS/Switchboard). */
export function appBundle(execPath: string): string | null {
  const m = /^(.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return m ? m[1]! : null
}

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function launchAgentPlist(bundle: string): string {
  const args = ['/usr/bin/open', '-g', '-a', bundle, '--args', '--background']
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
`
}
