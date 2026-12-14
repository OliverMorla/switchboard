import { useEffect, type RefObject } from 'react'

/** How far the list must come down to refresh, and how far it can come at all (px). */
export const PULL_AT = 64
export const PULL_MAX = 112
/** A finger moves this much before it's a pull and not a tap. */
const SLOP = 8

/** The list follows the finger, and gives less the further it goes. */
export const pulled = (dy: number): number => (dy <= SLOP ? 0 : PULL_MAX * (1 - Math.exp(-(dy - SLOP) / 150)))

/**
 * Pull the list down at its top to refresh. Moves `list` and turns `mark` directly, without drawing
 * the rows again for every step of the finger. `busy` holds it open until the refresh is done.
 */
export function usePull(scroller: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, mark: RefObject<HTMLElement | null>, busy: boolean, refresh: () => void): void {
  useEffect(() => {
    const box = scroller.current
    const el = list.current
    const dot = mark.current
    if (!box || !el || !dot) return
    let from: { x: number; y: number } | null = null
    let pulling = false
    let y = 0
    const put = (to: number, slide: boolean): void => {
      y = to
      el.style.transition = slide ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
      // None at rest: a transform of 0 would still be a layer of its own.
      el.style.transform = to ? `translateY(${to}px)` : ''
      dot.style.setProperty('--pull', String(Math.min(1, to / PULL_AT)))
      dot.toggleAttribute('data-on', to > 0)
    }
    put(busy ? PULL_AT : 0, true)
    if (busy) return
    const start = (e: TouchEvent): void => {
      const t = e.touches[0]!
      from = e.touches.length === 1 && box.scrollTop <= 0 ? { x: t.clientX, y: t.clientY } : null
    }
    const move = (e: TouchEvent): void => {
      if (!from) return
      const t = e.touches[0]!
      const dy = t.clientY - from.y
      if (!pulling) {
        if (Math.abs(t.clientX - from.x) > Math.max(SLOP, dy) || dy < -SLOP || !e.cancelable) return void (from = null)
        if (dy <= SLOP) return
        pulling = true
      }
      // Ours from here: the page must not bounce as well.
      if (e.cancelable) e.preventDefault()
      const to = pulled(dy)
      if (y < PULL_AT && to >= PULL_AT) navigator.vibrate?.(8)
      put(to, false)
    }
    const end = (e: TouchEvent): void => {
      if (pulling && e.type === 'touchend' && y >= PULL_AT) refresh()
      else if (pulling) put(0, true)
      from = null
      pulling = false
    }
    box.addEventListener('touchstart', start, { passive: true })
    box.addEventListener('touchmove', move, { passive: false })
    box.addEventListener('touchend', end)
    box.addEventListener('touchcancel', end)
    return () => {
      box.removeEventListener('touchstart', start)
      box.removeEventListener('touchmove', move)
      box.removeEventListener('touchend', end)
      box.removeEventListener('touchcancel', end)
    }
  }, [busy, refresh, scroller, list, mark])
}
