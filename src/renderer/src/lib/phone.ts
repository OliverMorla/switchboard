import { useSyncExternalStore } from 'react'

/**
 * What counts as a phone: a narrow window, or a touch screen that is this short, which is a phone held
 * sideways (a Pro Max is 956 wide and 440 high). The same two lines are in styles.css (`phone:` and
 * `split:`) and phone.css.
 */
const PHONE = '(max-width: 720px), (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)'
/** Sideways with room for the list beside the open line. */
const SPLIT = '(pointer: coarse) and (max-height: 500px) and (min-width: 640px) and (max-width: 1000px)'

const match = (q: string): { now: () => boolean; use: () => boolean } => {
  const m = matchMedia(q)
  const on = (cb: () => void): (() => void) => (m.addEventListener('change', cb), () => m.removeEventListener('change', cb))
  return { now: () => m.matches, use: () => useSyncExternalStore(on, () => m.matches) }
}
const phone = match(PHONE)
const split = match(SPLIT)
export const isPhone = phone.now
export const usePhone = phone.use
export const useSplit = split.use

/**
 * Whether a key came from a real keyboard (a pocket Bluetooth one, say) while a field has the focus:
 * the on-screen keyboard always covers a good part of the screen.
 */
const tallest = new Map<boolean, number>()
export function realKeyboard(): boolean {
  if (!matchMedia('(pointer: coarse)').matches) return true
  const wide = window.innerWidth > window.innerHeight * 1.2 && window.innerWidth > 500
  const full = Math.max(tallest.get(wide) ?? 0, window.innerHeight, wide ? Math.min(screen.width, screen.height) * 0.8 : Math.max(screen.width, screen.height) * 0.75)
  tallest.set(wide, full)
  return full - (window.visualViewport?.height ?? window.innerHeight) < 120
}
