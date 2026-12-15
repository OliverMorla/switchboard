import { useCallback, useEffect } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useSplit } from '@/lib/phone'
import { useStore } from '@/lib/store'
import { hub } from '@/lib/client'
import { isIphoneApp } from '@/lib/push'
import { takeShare } from '@/lib/share'
import { covered, screenFit } from '@/lib/viewport'
import { Home } from './phone/Home'
import { Line } from './phone/Line'

/** The phone: your lines, and one of them full screen on top. Held sideways, they're side by side. */
export function Mobile() {
  const open = useStore((s) => s.panes[s.focused] ?? null)
  const there = useStore((s) => !!open && !!s.sessions[open])
  const back = useBack(there)
  useVisibleHeight()
  useShortCheck()
  // Opened by something shared from another app (Android): offer it (phone/Share.tsx).
  useEffect(() => void takeShare(), [])
  const split = useSplit()
  const under = there && !split
  return (
    <div className="phone" data-line={there || split || undefined}>
      <motion.div className="phone-list" initial={false} animate={{ x: under ? '-22%' : 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.4 }} inert={under}>
        <Home open={split ? open : null} />
      </motion.div>
      {split && !there && <Nothing />}
      <AnimatePresence>{there && open && <Line key={open} id={open} onBack={back} />}</AnimatePresence>
    </div>
  )
}

/** Sideways with no line open yet. */
const Nothing = () => (
  <div className="absolute inset-y-0 right-0 left-[var(--list-w)] grid place-items-center pr-[env(safe-area-inset-right)]">
    <p className="max-w-[26ch] text-center text-[1rem] leading-relaxed text-fog">Pick a line to read it here.</p>
  </div>
)

const shut = (): void => useStore.setState({ panes: [null], focused: 0 })

/** The phone's own Back (a button on Android, a swipe on iPhone) leaves the line, not the app. */
function useBack(there: boolean): () => void {
  useEffect(() => {
    if (there && !history.state?.line) history.pushState({ line: true }, '')
    // It closed some other way (removed, ended elsewhere): take its step back with it.
    if (!there && history.state?.line) history.back()
  }, [there])
  useEffect(() => {
    const pop = (): void => {
      if (!history.state?.line) shut()
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [])
  return useCallback(shut, [])
}

/** An iPhone's keyboard covers the page instead of shrinking it: follow the part that's still visible. */
function useVisibleHeight(): void {
  useEffect(() => {
    const v = window.visualViewport
    if (!v) return
    const root = document.documentElement
    const clear = (): void => {
      root.style.removeProperty('--app-h')
      root.style.removeProperty('--app-top')
      delete root.dataset.kb
    }
    const fit = (): void => {
      // Pinched in to read something small: leave it alone.
      if (v.scale > 1.05) return
      const c = covered(v, window.innerHeight, /^(?:TEXTAREA|INPUT)$/.test(document.activeElement?.tagName ?? ''))
      if (!c) return clear()
      root.style.setProperty('--app-h', `${c.height}px`)
      root.style.setProperty('--app-top', `${c.top}px`)
      if (c.keyboard) root.dataset.kb = ''
      else delete root.dataset.kb
    }
    fit()
    v.addEventListener('resize', fit)
    v.addEventListener('scroll', fit)
    window.addEventListener('resize', fit)
    document.addEventListener('visibilitychange', fit)
    return () => {
      v.removeEventListener('resize', fit)
      v.removeEventListener('scroll', fit)
      window.removeEventListener('resize', fit)
      document.removeEventListener('visibilitychange', fit)
      clear()
    }
  }, [])
}

/** An iPhone that still starts the app short of the screen says so in the hub's log, once, so it can be seen without asking. */
function useShortCheck(): void {
  useEffect(() => {
    if (!isIphoneApp) return
    let off = (): void => {}
    const t = setTimeout(() => {
      const f = screenFit(screen, { w: window.innerWidth, h: window.innerHeight })
      if (f.short <= 8) return
      const text = `The Home Screen app is ${f.short} px shorter than the screen: ${f.app.w}x${f.app.h} of ${f.screen.w}x${f.screen.h}`
      // Not connected yet: once it is.
      if (!hub.report(text, 'warn')) off = useStore.subscribe(() => hub.report(text, 'warn') && off())
    }, 4000)
    return () => {
      clearTimeout(t)
      off()
    }
  }, [])
}
