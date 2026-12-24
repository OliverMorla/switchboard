import os from 'node:os'
import path from 'node:path'

/**
 * Where Switchboard's Chrome extension lives, and the path to give Chrome's Load unpacked.
 *
 * The folder ships inside the app (resources/browser-extension, unpacked from the asar). On Windows
 * and the Mac, Chrome runs on the same system and loads that path as it is. When the hub runs in
 * WSL, Chrome runs on Windows and can't read `/home/…`, so it gets the folder's `\\wsl.localhost`
 * path instead, which Chrome loads unpacked extensions from.
 */

/** Chrome's own extensions page. Chrome ignores chrome:// addresses given on its command line or by links, so people paste it. */
export const EXTENSIONS_PAGE = 'chrome://extensions'

export interface Where {
  platform: NodeJS.Platform
  /** os.release(): WSL kernels carry "microsoft". */
  release: string
  env: NodeJS.ProcessEnv
}

const here = (): Where => ({ platform: process.platform, release: os.release(), env: process.env })

/** The WSL distribution this process runs in, or undefined outside WSL. */
export function wslDistro(w: Where = here()): string | undefined {
  if (w.platform !== 'linux' || !/microsoft/i.test(w.release)) return undefined
  const d = w.env.WSL_DISTRO_NAME?.trim()
  // A distribution's name is letters, digits, dots, dashes and underscores; anything else isn't one.
  return d && /^[\w.-]{1,64}$/.test(d) ? d : undefined
}

/** The extension's folder in Switchboard's resources. */
export const extensionFolder = (resourcesDir: string): string => path.join(resourcesDir, 'browser-extension')

/** A WSL path as Windows reaches it: /home/a/b → \\wsl.localhost\Ubuntu\home\a\b. */
export function wslUnc(p: string, distro: string): string {
  return `\\\\wsl.localhost\\${distro}${path.posix.normalize(p).replace(/\/+$/, '').replace(/\//g, '\\')}`
}

/** The path to paste into Chrome's Load unpacked on this computer: the folder itself, or its Windows path from WSL. */
export function chromeLoadPath(folder: string, w: Where = here()): string {
  const distro = wslDistro(w)
  if (!distro || !folder.startsWith('/')) return folder
  // A Windows drive seen from WSL (/mnt/c/…) is that drive's own path.
  const drive = /^\/mnt\/([a-z])(\/.*)?$/i.exec(folder)
  if (drive) return `${drive[1]!.toUpperCase()}:\\${(drive[2] ?? '').replace(/^\/+/, '').replace(/\/+$/, '').replace(/\//g, '\\')}`
  return wslUnc(folder, distro)
}

/** What the renderer may ask main to do with the extension. Nothing else, and never a path of its own. */
export type ExtAction = 'reveal' | 'copy-folder' | 'copy-address'
const ACTIONS: ReadonlySet<string> = new Set<ExtAction>(['reveal', 'copy-folder', 'copy-address'])
export const extAction = (op: unknown): ExtAction | undefined => (typeof op === 'string' && ACTIONS.has(op) ? (op as ExtAction) : undefined)
