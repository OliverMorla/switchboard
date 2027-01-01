import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

/**
 * The Mac's input helper (resources/mac/sb-input.swift): the remote screen's mouse and keyboard as
 * real macOS events. A packaged app has it built in (scripts/after-pack.cjs compiles and signs it);
 * running from source, it's compiled once into the app's data folder with Xcode's swiftc.
 */

const SOURCE = 'resources/mac/sb-input.swift'

/** Where the helper is, compiling it first when running from source. Null when there is none. */
export function macInputBinary(): string | null {
  if (app.isPackaged) {
    const built = path.join(process.resourcesPath, 'sb-input')
    return fs.existsSync(built) ? built : null
  }
  const src = path.join(app.getAppPath(), SOURCE)
  const out = path.join(app.getPath('userData'), 'sb-input-dev')
  try {
    if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(src).mtimeMs) {
      execFileSync('xcrun', ['swiftc', '-O', '-o', out, src], { stdio: 'ignore', timeout: 180_000 })
    }
    return out
  } catch {
    return null
  }
}

/** Start the helper; its stdout says `access 1|0` once, then nothing. */
export function spawnMacInput(): ChildProcessWithoutNullStreams | null {
  const bin = macInputBinary()
  if (!bin) return null
  return spawn(bin, [], { stdio: 'pipe' })
}
