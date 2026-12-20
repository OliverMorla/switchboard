import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Chrome's profiles on this computer, read from its own files: which profile folder is called
 * what ("Profile 16" is "work"), which Google account is signed in to it, whether Switchboard's
 * extension is in it, and how to open one. Read-only: nothing here writes to Chrome's folder.
 *
 * - `Local State` (in the user data folder) lists every profile: `profile.info_cache[dir]` holds
 *   its `name`, and when someone is signed in to Chrome, `user_name` (the email) and `gaia_id`.
 * - A profile's `Secure Preferences` and `Preferences` list its extensions under
 *   `extensions.settings[<id>]`, with the folder an unpacked one loads from.
 * - The extension's own storage (`Local Extension Settings/<id>/`, LevelDB) holds its pairing id:
 *   the way to tell which profile a pairing lives in when nobody is signed in to that profile.
 */

export interface ChromeProfile {
  /** The profile's folder in the user data folder: `Default`, `Profile 16`. What --profile-directory takes. */
  dir: string
  /** The name Chrome shows for it ("work"). */
  name: string
  /** The Google account signed in to Chrome in it, if any. */
  email?: string
  gaiaId?: string
  /** Extension ids in it that load from a folder named browser-extension (Switchboard's, unpacked). */
  ours: string[]
}

/** Chrome's user data folder on this platform, or undefined when there's none. */
export function userDataDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data')
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  return path.posix.join(env.XDG_CONFIG_HOME || path.posix.join(home, '.config'), 'google-chrome')
}

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    return j && typeof j === 'object' ? j : undefined
  } catch {
    return undefined
  }
}

const str = (v: unknown, max = 320): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

/** A profile folder name Chrome makes: `Default`, `Profile 3`, `Guest Profile`, `System Profile`. Nothing with a path in it. */
export const isProfileDir = (d: string): boolean => /^(?:Default|Profile \d{1,4})$/.test(d)

export const EXTENSION_NAME = 'Switchboard Browser Bridge'

/** An unpacked extension's folder is a full path; a store one's is `<id>/<version>` under the profile. */
const unpacked = (p: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p)

/**
 * The extensions in one profile that are Switchboard's: loaded unpacked from a folder named
 * browser-extension, or from any folder whose manifest.json carries the extension's name (a copy
 * somewhere else). `local` turns Chrome's path into one this process can read.
 */
function ourExtensions(root: string, dir: string, local: (p: string) => string, named: Map<string, boolean>): string[] {
  const out = new Set<string>()
  for (const f of ['Secure Preferences', 'Preferences']) {
    const settings = (readJson(path.join(root, dir, f))?.extensions as { settings?: Record<string, { path?: unknown }> } | undefined)?.settings
    for (const [id, s] of Object.entries(settings ?? {})) {
      if (!/^[a-p]{32}$/.test(id) || typeof s?.path !== 'string' || !unpacked(s.path)) continue
      if (/[\\/]browser-extension[\\/]?$/i.test(s.path)) {
        out.add(id)
        continue
      }
      if (!named.has(s.path)) named.set(s.path, readJson(path.join(local(s.path), 'manifest.json'))?.name === EXTENSION_NAME)
      if (named.get(s.path)) out.add(id)
    }
  }
  return [...out]
}

/** Every profile Chrome knows on this computer, in the order Local State lists them. */
export function listProfiles(root = userDataDir(), local: (p: string) => string = (p) => p): ChromeProfile[] {
  const cache = (readJson(path.join(root, 'Local State'))?.profile as { info_cache?: Record<string, Record<string, unknown>> } | undefined)?.info_cache
  if (!cache || typeof cache !== 'object') return []
  const named = new Map<string, boolean>()
  return Object.entries(cache)
    .filter(([dir]) => isProfileDir(dir))
    .map(([dir, v]) => ({ dir, name: str(v?.name, 80) ?? dir, email: str(v?.user_name), gaiaId: str(v?.gaia_id, 64), ours: ourExtensions(root, dir, local, named) }))
}

/**
 * Which profile holds this pairing. First the signed-in account (exact: Chrome's own gaia id, then
 * the email); then the extension's own storage in each profile that has that extension, for the
 * pairing id. Undefined when it can't tell: never a guess.
 */
export function locate(profiles: ChromeProfile[], o: { extId: string; pairingId: string; account?: { email?: string; id?: string }; root?: string }): ChromeProfile | undefined {
  const a = o.account
  if (a?.id) {
    const hit = profiles.filter((p) => p.gaiaId === a.id)
    if (hit.length === 1) return hit[0]
  }
  if (a?.email) {
    const hit = profiles.filter((p) => p.email?.toLowerCase() === a.email!.toLowerCase())
    if (hit.length === 1) return hit[0]
  }
  const root = o.root ?? userDataDir()
  // Not “the only profile with this extension”: a profile Chrome hasn't written to Local State yet
  // has it too. Only the pairing id in a profile's own storage says so for sure.
  const withIt = profiles.filter((p) => p.ours.includes(o.extId))
  const needle = Buffer.from(o.pairingId)
  const hit = withIt.filter((p) => storageHolds(path.join(root, p.dir, 'Local Extension Settings', o.extId), needle))
  return hit.length === 1 ? hit[0] : undefined
}

/** Whether the extension's LevelDB files mention this pairing id. Ids are random, so a mention means it. */
function storageHolds(dir: string, needle: Buffer): boolean {
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter((f) => /\.(?:log|ldb)$/.test(f))
  } catch {
    return false
  }
  for (const f of files) {
    try {
      const st = fs.statSync(path.join(dir, f))
      if (st.size > 8 * 1024 * 1024) continue
      if (fs.readFileSync(path.join(dir, f)).includes(needle)) return true
    } catch {
      /* a file Chrome is writing; the next look finds it */
    }
  }
  return false
}

/** Where chrome.exe (or the app) is, or undefined. */
export function chromePath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): string | undefined {
  const tries =
    platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean).map((b) => path.win32.join(b!, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : platform === 'darwin'
        ? ['/Applications/Google Chrome.app', path.posix.join(os.homedir(), 'Applications', 'Google Chrome.app')]
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome']
  return tries.find((p) => exists(p))
}

/**
 * The command that opens a window of this profile. With Chrome not running yet, the window lands
 * where --window-position says (the main screen's corner); with Chrome running, Chrome places it,
 * and the extension moves it to the main screen once it connects (see `place` in browser-bridge.ts).
 */
export function launchCommand(platform: NodeJS.Platform, exe: string, dir: string): { file: string; args: string[] } {
  if (!isProfileDir(dir)) throw new Error(`Not a Chrome profile folder: ${dir}`)
  const args = [`--profile-directory=${dir}`, '--window-position=64,64', '--window-size=1280,860']
  if (platform === 'darwin') return { file: '/usr/bin/open', args: ['-na', exe, '--args', ...args] }
  return { file: exe, args }
}

/** Open this profile in Chrome. Resolves with why not, or undefined once Chrome was started. */
export function launch(dir: string, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  const exe = chromePath(platform)
  if (!exe) return Promise.resolve('Chrome isn’t installed where Switchboard looks for it.')
  let cmd: { file: string; args: string[] }
  try {
    cmd = launchCommand(platform, exe, dir)
  } catch (err) {
    return Promise.resolve((err as Error).message)
  }
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore', windowsHide: false })
      child.once('error', (err) => resolve(`Couldn’t start Chrome (${err.message}).`))
      child.once('spawn', () => {
        child.unref()
        resolve(undefined)
      })
    } catch (err) {
      resolve(`Couldn’t start Chrome (${(err as Error).message}).`)
    }
  })
}
