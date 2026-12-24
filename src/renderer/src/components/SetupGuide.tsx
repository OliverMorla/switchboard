import { lazy, Suspense, useEffect } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { useStore } from '@/lib/store'

// The steps and the settings they draw: fetched the first time the guide opens.
const GuideBody = lazy(() => import('./GuideBody'))

export { openChromeSetup, openGuide } from '@/lib/guide'

/**
 * The setup guide: a short step for each of the settings people change most, rerun any time from
 * Settings → Setup or the palette. This file is only the window; GuideBody.tsx has the steps.
 */
export function SetupGuide() {
  const guide = useStore((s) => s.guide)
  return <AnimatePresence>{guide && <Guide key={guide.only ? `only:${guide.at}` : 'all'} first={guide.first} at={guide.at} only={guide.only} />}</AnimatePresence>
}

function Guide({ first, at, only }: { first: boolean; at?: string; only?: boolean }) {
  const close = (): void => useStore.setState({ guide: null })
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  return (
    <m.div
      className="fixed inset-0 z-40 flex items-center justify-center bg-[var(--sb-overlay)] backdrop-blur-[2px] phone:p-0 p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <m.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        className={`flex h-full w-full flex-col overflow-hidden rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] phone:max-h-none phone:rounded-none ${only ? 'max-h-[680px] max-w-[620px]' : 'max-h-[720px] max-w-[940px]'}`}
        initial={{ opacity: 0, y: 12, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 6, scale: 0.99, transition: { duration: 0.12 } }}
        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      >
        <Suspense fallback={<Skeleton only={only} />}>
          <GuideBody first={first} at={at} only={only} onClose={close} />
        </Suspense>
      </m.div>
    </m.div>
  )
}

/** The guide's layout while its steps load: the same rail, header, title and footer, so nothing moves when they arrive. */
function Skeleton({ only }: { only?: boolean }) {
  return (
    <div className="flex h-full min-h-0" aria-busy="true">
      <h2 id="guide-title" className="sr-only">
        Setup guide, loading
      </h2>
      {!only && (
        <div className="flex w-[248px] flex-none flex-col gap-0.5 border-r border-rail px-3 py-6 phone:hidden" aria-hidden>
          <span className="mx-3 mb-3 h-3 w-12 rounded-full bg-raise-2" />
          {Array.from({ length: 10 }, (_, i) => (
            <span key={i} className="flex min-h-11 flex-col justify-center gap-1.5 px-3 py-2">
              <span className="h-3 rounded-full bg-raise-2" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
              <span className="h-2.5 w-[38%] rounded-full bg-raise" />
            </span>
          ))}
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col" aria-hidden>
        <div className="h-[60px] flex-none" />
        <div className="min-h-0 flex-1 px-8 pt-1 phone:px-5">
          <span className="block h-7 w-[46%] rounded-full bg-raise-2" />
          <span className="mt-3.5 block h-3.5 w-[72%] rounded-full bg-raise" />
          <div className="mt-11 flex flex-col gap-6">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-6">
                <div className="flex flex-1 flex-col gap-2">
                  <span className="h-3.5 w-[38%] rounded-full bg-raise-2" />
                  <span className="h-3 w-[66%] rounded-full bg-raise" />
                </div>
                <span className="h-6 w-10 rounded-full bg-raise-2" />
              </div>
            ))}
          </div>
        </div>
        <div className="h-[68px] flex-none border-t border-rail" />
      </div>
    </div>
  )
}
