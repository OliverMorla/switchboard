import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { LazyMotion, MotionConfig, MotionGlobalConfig } from 'motion/react'
import { applyMotion, resolveMotion, systemReduced, watchSystemMotion, type Motion, type MotionGroupId } from '@/lib/motion'
import { useStore } from '@/lib/store'

/**
 * Motion's animation code (`domMax`: animations, gestures, drag and layout) comes in a file of its own,
 * fetched while the first screen is drawn; until it's here, `m` components draw in their first state.
 * The same promise is shared, so boot can start it early (main.tsx) and LazyMotion gets it at once.
 */
let features: ReturnType<typeof fetchFeatures> | null = null
function fetchFeatures() {
  return import('./motionFeatures').then((r) => r.default)
}
export function loadMotionFeatures(): ReturnType<typeof fetchFeatures> {
  // A failed fetch (the connection dropped) is tried again the next time.
  features ??= fetchFeatures().catch((e) => {
    features = null
    throw e
  })
  return features
}

const useReduced = (): boolean => useSyncExternalStore(watchSystemMotion, systemReduced, () => false)

/** What may move right now: the Motion settings and the system's reduce-motion setting. */
export function useMotion(): Motion {
  const reduced = useReduced()
  const ui = useStore((s) => s.ui)
  return resolveMotion(ui, reduced)
}

/** Whether one group may animate. */
export function useMotionOn(group: MotionGroupId): boolean {
  const reduced = useReduced()
  return useStore((s) => resolveMotion(s.ui, reduced).groups[group])
}

/**
 * Around the whole app: loads Motion's features, keeps <html>'s motion attributes in step, and stops
 * every Motion animation when animations are off. The system setting is handled here (with the
 * override in Settings → Motion), so Motion itself is told never to reduce on its own.
 */
export function MotionRoot({ children }: { children: ReactNode }) {
  const reduced = useReduced()
  const ui = useStore((s) => s.ui)
  // Motion reads this flag each time something starts to animate, so the master switch applies at
  // once, to what's already on screen too. Set while drawing: children start their first animations
  // in their own effects, before this component's effects run.
  MotionGlobalConfig.skipAnimations = !resolveMotion(ui, reduced).all
  useEffect(() => void applyMotion(ui, reduced), [ui, reduced])
  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <MotionConfig reducedMotion="never">{children}</MotionConfig>
    </LazyMotion>
  )
}

/**
 * Around the part of the app one group covers: when that group is off its Motion animations jump
 * straight to their end (exits included, so nothing lingers). Motion takes this when an element
 * appears, so switching a group applies to what appears next; the master switch applies at once.
 * CSS transitions are stopped by `data-motion-<group>` on <html> and the `data-mg` marker (styles.css).
 */
export function MotionGroup({ group, mark, children }: { group: MotionGroupId; /** Also mark the DOM (a `display: contents` box), for CSS transitions inside. */ mark?: boolean; children: ReactNode }) {
  const on = useMotionOn(group)
  return (
    <MotionConfig skipAnimations={!on}>
      {mark ? (
        <div data-mg={group} className="contents">
          {children}
        </div>
      ) : (
        children
      )}
    </MotionConfig>
  )
}
