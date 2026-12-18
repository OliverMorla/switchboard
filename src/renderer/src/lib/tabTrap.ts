import { useEffect, type RefObject } from 'react'

const FOCUSABLE = 'button:not([disabled]),a[href],input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])'

/** Tab stays inside `el`: from its last control to its first, and back in when the focus got lost. */
export function keepTab(e: KeyboardEvent, el: HTMLElement | null): void {
  if (e.key !== 'Tab' || !el) return
  const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)]
  const first = all[0]
  const last = all.at(-1)
  if (!first || !last) return
  const at = document.activeElement
  const out = !el.contains(at)
  if (e.shiftKey ? out || at === first || at === el : out || at === last) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
  }
}

/** The same, for as long as a dialog is shown. */
export function useTabTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const key = (e: KeyboardEvent): void => keepTab(e, ref.current)
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [ref])
}
