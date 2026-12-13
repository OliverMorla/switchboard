import type { DesktopApi } from '../../../preload/index'

declare global {
  interface Window {
    desktop?: DesktopApi
  }
}

export const desktop = window.desktop
export const isDesktop = !!desktop
export const isMac = desktop ? desktop.platform === 'darwin' : /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)
export const isTouch = matchMedia('(pointer: coarse)').matches

/** Opens in your own browser. Links a person clicks go through `openLink` in lib/browser.ts, which picks the place. */
export function openOutside(url: string): void {
  if (!/^https?:\/\//.test(url)) return
  if (desktop) void desktop.openExternal(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}

export function shortPath(p: string, home?: string): string {
  if (!p) return ''
  let s = p
  if (home && s.toLowerCase().startsWith(home.toLowerCase())) s = '~' + s.slice(home.length)
  s = s.replace(/\\/g, '/')
  const parts = s.split('/').filter(Boolean)
  return parts.length > 3 ? `${parts[0] === '~' ? '~/' : ''}…/${parts.slice(-2).join('/')}` : s
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 45) return 'now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.round(h / 24)}d`
}
