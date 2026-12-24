import type { BrowserInfo } from './protocol'

/** Where Switchboard's Chrome extension stands, worked out from the hub's BrowserInfo. Pure: the top bar, palette and setup guide use it. */

/** `a` is a later version than `b` (0.6.1 > 0.6.0 > 0.5.12). */
export const newer = (a: string, b: string): boolean => {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

type Paired = BrowserInfo['browsers'][number]

/** A connected extension older than the one in Switchboard's folder that can't update itself (before 0.6.1): it needs one Reload. */
export const needsReload = (x: Paired, latest?: string): boolean => !!(x.connected && x.ext && latest && newer(latest, x.ext) && !newer(x.ext, '0.6.0'))

export type ChromeStage = 'elsewhere' | 'missing' | 'loaded' | 'paired' | 'reload'

/** Where the extension stands. `due`: Chrome still needs something from you (the top-bar button shows). */
export function chromeState(b: BrowserInfo | undefined): { stage: ChromeStage; label: string; done: boolean; due: boolean } {
  if (!b) return { stage: 'elsewhere', label: 'On the hub computer', done: false, due: false }
  if (b.browsers.some((x) => needsReload(x, b.latest))) return { stage: 'reload', label: 'Reload due', done: true, due: true }
  if (b.browsers.length) return { stage: 'paired', label: b.browsers.length > 1 ? `${b.browsers.length} profiles paired` : 'Paired', done: true, due: false }
  if (b.waiting || b.unpaired?.some((p) => p.has)) return { stage: 'loaded', label: 'Loaded, not paired', done: false, due: true }
  return { stage: 'missing', label: 'Not installed', done: false, due: true }
}
