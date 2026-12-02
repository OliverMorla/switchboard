import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronLeft, ChevronRight, Download, Trash2, X } from 'lucide-react'
import type { Shot } from '@shared/protocol'
import { hub } from '@/lib/client'
import { ago } from '@/lib/platform'
import { useStore } from '@/lib/store'

const ease = [0.23, 1, 0.32, 1] as const

export const shotUrl = (sessionId: string, shot: Shot, ticket = useStore.getState().hub?.ticket ?? ''): string =>
  `${hub.httpBase}/shot/${sessionId}/${shot.id}?k=${encodeURIComponent(ticket)}`

/** Screenshots agents attached to a line, viewable from any device. */
export function Shots() {
  const open = useStore((s) => s.shots)
  const close = (): void => useStore.setState({ shots: null })
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <Viewer sessionId={open.sessionId} first={open.shotId} close={close} />
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Viewer({ sessionId, first, close }: { sessionId: string; first?: string; close: () => void }) {
  const s = useStore((st) => st.sessions[sessionId])
  const ticket = useStore((st) => st.hub?.ticket)
  const shots = s?.shots ?? []
  const [i, setI] = useState(() => Math.max(0, first ? shots.findIndex((x) => x.id === first) : shots.length - 1))
  const shot = shots[Math.min(i, shots.length - 1)]

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowLeft') setI((n) => Math.max(0, n - 1))
      if (e.key === 'ArrowRight') setI((n) => Math.min(shots.length - 1, n + 1))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [shots.length, close])

  useEffect(() => {
    if (!shots.length) close()
  }, [shots.length, close])

  if (!s || !shot) return null
  const url = shotUrl(sessionId, shot, ticket)

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={`Screenshots from @${s.name}`}
      className="flex h-full w-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:h-[min(860px,92vh)] sm:w-[min(1200px,94vw)]"
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.12 } }}
      transition={{ duration: 0.22, ease }}
    >
      <div className="flex h-12 flex-none items-center gap-3 px-3 sm:px-1">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-medium text-chalk">{shot.caption || (shot.source === 'screen' ? 'Screen' : shot.source)}</div>
          <div className="truncate text-[12px] text-fog">
            @{s.name} · {ago(shot.at) === 'now' ? 'just now' : `${ago(shot.at)} ago`} · {i + 1} of {shots.length}
          </div>
        </div>
        <a className="icon-btn" href={url} download={`${s.name}-${shot.id}`} aria-label="Download">
          <Download size={16} />
        </a>
        <button className="icon-btn" aria-label="Delete screenshot" onClick={() => hub.removeShot(sessionId, shot.id)}>
          <Trash2 size={15} />
        </button>
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.img
            key={shot.id}
            src={url}
            alt={shot.caption ?? `Screenshot from @${s.name}`}
            className="max-h-full max-w-full rounded-[10px] object-contain shadow-[0_0_0_1px_var(--color-rail-2)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            draggable={false}
          />
        </AnimatePresence>
        {i > 0 && (
          <button className="shot-nav left-2" aria-label="Previous" onClick={() => setI(i - 1)}>
            <ChevronLeft size={20} />
          </button>
        )}
        {i < shots.length - 1 && (
          <button className="shot-nav right-2" aria-label="Next" onClick={() => setI(i + 1)}>
            <ChevronRight size={20} />
          </button>
        )}
      </div>
      {shots.length > 1 && (
        <div className="no-scrollbar flex flex-none gap-2 overflow-x-auto px-3 pt-3 pb-2 sm:px-1">
          {shots.map((x, j) => (
            <button key={x.id} className="shot-thumb" data-on={j === i} aria-label={`Screenshot ${j + 1}`} onClick={() => setI(j)}>
              <img src={shotUrl(sessionId, x, ticket)} alt="" loading="lazy" draggable={false} />
            </button>
          ))}
        </div>
      )}
    </motion.div>
  )
}
