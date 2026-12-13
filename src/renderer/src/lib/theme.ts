import { useSyncExternalStore } from 'react'
import { isPhone } from './phone'
import { desktop } from './platform'

export type ThemePref = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

const KEY = 'sb.theme'
const media = matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

// Once: a light or dark choice saved before the theme followed the system by default is dropped,
// so every device starts out matching its system. Picking one in Appearance still sticks.
const FOLLOW = 'sb.theme.followsSystem'
if (!localStorage.getItem(FOLLOW)) {
  localStorage.removeItem(KEY)
  localStorage.setItem(FOLLOW, '1')
}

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
  // Phones are pure black and white (phone.css), so the status bar is too.
  const phone = isPhone()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? (phone ? '#000000' : '#0a0a0a') : phone ? '#ffffff' : '#fafafa')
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

/** Light ↔ dark. Landing on the system's own theme goes back to following the system. */
export const toggleTheme = (): void => {
  const next: Theme = resolved === 'dark' ? 'light' : 'dark'
  setTheme(next === (media.matches ? 'dark' : 'light') ? 'system' : next)
}

media.addEventListener('change', () => pref === 'system' && apply())
// Another window or tab changed it.
addEventListener('storage', (e) => e.key === KEY && ((pref = read()), apply()))
apply()

const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l))
export const useTheme = (): Theme => useSyncExternalStore(subscribe, () => resolved)
export const useThemePref = (): ThemePref => useSyncExternalStore(subscribe, () => pref)
