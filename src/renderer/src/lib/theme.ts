import { useSyncExternalStore } from 'react'
import { desktop } from './platform'

export type ThemePref = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

const KEY = 'sb.theme'
const media = matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

const read = (): ThemePref => {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

let pref = read()
let resolved: Theme = pref === 'system' ? (media.matches ? 'dark' : 'light') : pref

function apply(): void {
  const next: Theme = pref === 'system' ? (media.matches ? 'dark' : 'light') : pref
  const root = document.documentElement
  // Swap every colour at once instead of letting each surface fade on its own.
  root.classList.add('theme-switching')
  root.classList.toggle('dark', next === 'dark')
  root.style.colorScheme = next
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#0a0a0a' : '#fafafa')
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')))
  resolved = next
  void desktop?.setTheme?.(pref)
  listeners.forEach((l) => l())
}

export function setTheme(p: ThemePref): void {
  pref = p
  p === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, p)
  apply()
}

/** Light ↔ dark, leaving "system" behind once you pick one. */
export const toggleTheme = (): void => setTheme(resolved === 'dark' ? 'light' : 'dark')

media.addEventListener('change', () => pref === 'system' && apply())
// Another window or tab changed it.
addEventListener('storage', (e) => e.key === KEY && ((pref = read()), apply()))
apply()

const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l))
export const useTheme = (): Theme => useSyncExternalStore(subscribe, () => resolved)
export const useThemePref = (): ThemePref => useSyncExternalStore(subscribe, () => pref)
