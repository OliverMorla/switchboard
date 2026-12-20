// Reading Chrome's own files for its profiles: names, accounts, where Switchboard's extension is,
// which profile holds a pairing, and the command that opens one. A fixture folder stands in for
// Chrome's user data folder, shaped like a real one (Local State, Secure Preferences, LevelDB).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chromePath, isProfileDir, launchCommand, listProfiles, locate, userDataDir } from '../src/main/hub/chrome-profiles'

const OURS = 'f'.repeat(32)
const OTHER = 'c'.repeat(32)
const COPY = 'd'.repeat(32)

function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-chrome-'))
  const w = (rel: string, data: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  w('Local State', {
    profile: {
      info_cache: {
        Default: { name: 'Your Chrome', user_name: 'me@example.com', gaia_id: 'g1' },
        'Profile 16': { name: 'work', user_name: 'work@example.com', gaia_id: 'g16' },
        'Profile 3': { name: 'Nobody signed in', user_name: '' },
        'Profile 4': { name: 'Also nobody', user_name: '' },
        'Profile 5': { name: 'A copy', user_name: '' },
        '../evil': { name: 'not a profile folder' }
      }
    }
  })
  w('Default/Secure Preferences', { extensions: { settings: { [OURS]: { path: 'C:\\Users\\me\\AppData\\Local\\Programs\\Switchboard\\resources\\app.asar.unpacked\\resources\\browser-extension' }, [OTHER]: { path: 'C:\\somewhere\\else' } } } })
  w('Profile 16/Secure Preferences', { extensions: { settings: { [OURS]: { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\switchboard\\resources\\browser-extension\\' } } } })
  w('Profile 3/Preferences', { extensions: { settings: { [OURS]: { path: '/home/me/switchboard/resources/browser-extension' } } } })
  w('Profile 4/Preferences', { extensions: { settings: { [OURS]: { path: '/home/me/switchboard/resources/browser-extension' } } } })
  // A copy of the extension in a folder with another name, found by its manifest; and a store extension.
  w('copy/manifest.json', { name: 'Switchboard Browser Bridge', manifest_version: 3 })
  w('Profile 5/Preferences', { extensions: { settings: { [COPY]: { path: path.join(root, 'copy') }, [OTHER]: { path: `${OTHER}/1.0_0` } } } })
  // The extension's storage in Profile 3 holds pairing "P3pairing123"; Profile 4's holds another.
  w(`Profile 3/Local Extension Settings/${OURS}/000003.log`, Buffer.concat([Buffer.from([1, 2, 3, 0]), Buffer.from('pairings[{"id":"P3pairing123","token":"t"}]')]))
  w(`Profile 4/Local Extension Settings/${OURS}/000005.ldb`, Buffer.from('pairings[{"id":"P4pairing456","token":"t"}]'))
  return root
}

describe('Chrome’s profiles', () => {
  it('lists each profile with its name, signed-in account and whether Switchboard’s extension is in it', () => {
    const root = fixture()
    expect(listProfiles(root)).toEqual([
      { dir: 'Default', name: 'Your Chrome', email: 'me@example.com', gaiaId: 'g1', ours: [OURS] },
      { dir: 'Profile 16', name: 'work', email: 'work@example.com', gaiaId: 'g16', ours: [OURS] },
      { dir: 'Profile 3', name: 'Nobody signed in', email: undefined, gaiaId: undefined, ours: [OURS] },
      { dir: 'Profile 4', name: 'Also nobody', email: undefined, gaiaId: undefined, ours: [OURS] },
      { dir: 'Profile 5', name: 'A copy', email: undefined, gaiaId: undefined, ours: [COPY] }
    ])
  })

  it('finds nothing, without throwing, where Chrome isn’t installed', () => {
    expect(listProfiles(path.join(os.tmpdir(), 'no-chrome-here'))).toEqual([])
  })

  it('finds the profile a pairing lives in: by Chrome’s account id, by email, or by the pairing in the extension’s storage', () => {
    const root = fixture()
    const ps = listProfiles(root)
    expect(locate(ps, { root, extId: OURS, pairingId: 'x', account: { id: 'g16' } })?.dir).toBe('Profile 16')
    expect(locate(ps, { root, extId: OURS, pairingId: 'x', account: { email: 'ME@example.com' } })?.dir).toBe('Default')
    // Nobody signed in: the pairing id in the extension's own storage says which.
    expect(locate(ps, { root, extId: OURS, pairingId: 'P3pairing123' })?.dir).toBe('Profile 3')
    expect(locate(ps, { root, extId: OURS, pairingId: 'P4pairing456' })?.dir).toBe('Profile 4')
    // No guess when it can't tell.
    expect(locate(ps, { root, extId: OURS, pairingId: 'unknown' })).toBeUndefined()
    // Not even when only one listed profile has that extension: a new profile may not be in Local State yet.
    expect(locate(ps.slice(0, 1), { root, extId: OURS, pairingId: 'unknown' })).toBeUndefined()
  })

  it('opens a profile with --profile-directory, on the main screen’s corner, and takes only real profile folders', () => {
    expect(launchCommand('win32', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'Profile 16')).toEqual({
      file: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      args: ['--profile-directory=Profile 16', '--window-position=64,64', '--window-size=1280,860']
    })
    expect(launchCommand('darwin', '/Applications/Google Chrome.app', 'Default').args.slice(0, 4)).toEqual(['-na', '/Applications/Google Chrome.app', '--args', '--profile-directory=Default'])
    for (const bad of ['../x', 'Profile 1 --disable-web-security', 'Guest Profile', '']) expect(() => launchCommand('win32', 'chrome.exe', bad)).toThrow()
    expect(isProfileDir('Profile 16')).toBe(true)
    expect(isProfileDir('Default')).toBe(true)
  })

  it('knows where Chrome keeps its files and its program on each platform', () => {
    expect(userDataDir('win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'C:\\Users\\me')).toBe('C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data')
    expect(userDataDir('darwin', {}, '/Users/me')).toBe('/Users/me/Library/Application Support/Google/Chrome')
    expect(userDataDir('linux', {}, '/home/me')).toBe('/home/me/.config/google-chrome')
    expect(chromePath('win32', { PROGRAMFILES: 'C:\\Program Files' }, (p) => p.startsWith('C:\\Program Files\\Google'))).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    expect(chromePath('linux', {}, () => false)).toBeUndefined()
  })
})
