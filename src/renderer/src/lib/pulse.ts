import { useCallback, type AnimationEvent } from 'react'

/** The animations that call (styles.css, phone.css). */
const CALLS = new Set(['lamp-breathe', 'lamp-ring', 'mark-ring'])

/** When each wait began on this device, by line and episode. */
const since = new Map<string, number>()

/** How long a lamp has been calling (ms): 0 the first time it's asked about, then counting up. */
export function pulseAge(key: string, now: number): number {
  const at = since.get(key)
  if (at !== undefined) return now - at
  // Old ones have long finished calling: forget them, so the list stays short.
  for (const [k, t] of since) if (now - t > 3_600_000) since.delete(k)
  since.set(key, now)
  return 0
}

/**
 * A lamp that waits for you calls three times, then stays lit. A browser starts a CSS animation over
 * whenever its element is put back in the page, which happens each time the list re-sorts (and when a
 * section opens or the line opens): this puts it back where that wait is, so it doesn't call again.
 * `episode` tells one wait from the next (the line's last activity).
 */
export function usePulse(id: string, episode: number): (e: AnimationEvent<HTMLElement>) => void {
  const key = `${id}:${episode}`
  return useCallback(
    (e) => {
      if (!CALLS.has(e.animationName)) return
      const age = pulseAge(key, performance.now())
      if (age < 100) return
      for (const a of e.currentTarget.getAnimations({ subtree: true })) if (a instanceof CSSAnimation && a.animationName === e.animationName) a.currentTime = age
    },
    [key]
  )
}
