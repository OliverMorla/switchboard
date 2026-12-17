import { describe, expect, it } from 'vitest'
import { appBundle, LAUNCH_AGENT_LABEL, launchAgentPlist, loginItemNeedsApproval, loginItemOn } from '../src/main/login-item'

describe('login item: does Switchboard really start when you sign in', () => {
  it('Windows: off when turned off in Task Manager, even though the Run entry is there', () => {
    expect(loginItemOn('win32', { openAtLogin: true, executableWillLaunchAtLogin: false })).toBe(false)
    expect(loginItemOn('win32', { openAtLogin: true, executableWillLaunchAtLogin: true })).toBe(true)
    expect(loginItemOn('win32', { openAtLogin: false, executableWillLaunchAtLogin: true })).toBe(false)
  })

  it('Windows: an older Electron without the field trusts openAtLogin', () => {
    expect(loginItemOn('win32', { openAtLogin: true })).toBe(true)
  })

  it('macOS: on only once allowed in System Settings', () => {
    expect(loginItemOn('darwin', { openAtLogin: true, status: 'enabled' })).toBe(true)
    expect(loginItemOn('darwin', { openAtLogin: true, status: 'requires-approval' })).toBe(false)
    expect(loginItemOn('darwin', { openAtLogin: true, status: 'not-found' })).toBe(false)
    expect(loginItemOn('darwin', { openAtLogin: true })).toBe(true)
    expect(loginItemOn('darwin', { openAtLogin: false, status: 'enabled' })).toBe(false)
  })

  it('macOS: says when it waits for approval, other systems never do', () => {
    expect(loginItemNeedsApproval('darwin', { openAtLogin: true, status: 'requires-approval' })).toBe(true)
    expect(loginItemNeedsApproval('darwin', { openAtLogin: true, status: 'enabled' })).toBe(false)
    expect(loginItemNeedsApproval('win32', { openAtLogin: true, status: 'requires-approval' })).toBe(false)
  })
})

describe('macOS start at sign-in: a LaunchAgent', () => {
  it('finds the .app around the executable, and nothing else', () => {
    expect(appBundle('/Applications/Switchboard.app/Contents/MacOS/Switchboard')).toBe('/Applications/Switchboard.app')
    expect(appBundle('/Users/me/Apps/Switch Board.app/Contents/MacOS/Switchboard')).toBe('/Users/me/Apps/Switch Board.app')
    expect(appBundle('/usr/local/bin/node')).toBeNull()
  })

  it('opens the app hidden with --background at each sign-in, in the desktop session only', () => {
    const p = launchAgentPlist('/Applications/Switchboard.app')
    expect(p).toContain(`<string>${LAUNCH_AGENT_LABEL}</string>`)
    expect(p).toMatch(/<string>\/usr\/bin\/open<\/string>\s*<string>-g<\/string>\s*<string>-a<\/string>\s*<string>\/Applications\/Switchboard\.app<\/string>\s*<string>--args<\/string>\s*<string>--background<\/string>/)
    expect(p).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/)
    expect(p).toMatch(/<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/)
    expect(launchAgentPlist('/A & B.app')).toContain('<string>/A &amp; B.app</string>')
  })
})
