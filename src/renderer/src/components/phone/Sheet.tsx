import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useDragControls } from 'motion/react'

const FOCUSABLE = 'button:not([disabled]),a[href],input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])'

/** A bottom sheet: drag it down by its top, tap outside, or press Escape to put it away. */
export function Sheet({ open, onClose, title, children, hideTitle = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; hideTitle?: boolean }) {
  return createPortal(<AnimatePresence>{open && <Panel onClose={onClose} title={title} hideTitle={hideTitle} children={children} />}</AnimatePresence>, document.body)
}

function Panel({ onClose, title, children, hideTitle }: { onClose: () => void; title: string; children: ReactNode; hideTitle: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useDragControls()
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    ref.current?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close.current()
      }
      if (e.key !== 'Tab' || !ref.current) return
      const all = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      const first = all[0]
      const last = all.at(-1)
      if (!first || !last) return
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      opener?.focus?.({ preventScroll: true })
    }
  }, [])
  return (
    <div className="fixed inset-0 z-50">
      <motion.div className="absolute inset-0 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} onClick={onClose} />
      <motion.div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col rounded-t-[28px] bg-raise text-[1rem] outline-none split:mx-auto split:max-w-[720px]"
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', bounce: 0, duration: 0.38 }}
        drag="y"
        dragListener={false}
        dragControls={drag}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.04, bottom: 0.9 }}
        onDragEnd={(_, i) => (i.offset.y > 120 || i.velocity.y > 500) && onClose()}
      >
        <div className="flex-none touch-none px-6 pt-2.5 pb-3" onPointerDown={(e) => drag.start(e)}>
          <div className="mx-auto h-[5px] w-9 rounded-full bg-rail-2" />
          <h2 className={hideTitle ? 'sr-only' : 'pt-4 split:pt-2.5 text-[length:min(1.25rem,36px)] leading-tight font-semibold tracking-[-0.015em]'}>{title}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-[calc(20px+var(--safe-b))]">{children}</div>
      </motion.div>
    </div>
  )
}

/** One action in a sheet. */
export function SheetRow({ icon, children, hint, onClick, checked, disabled }: { icon?: ReactNode; children: ReactNode; hint?: ReactNode; onClick: () => void; checked?: boolean; disabled?: boolean }) {
  return (
    <button
      className="flex min-h-[52px] w-full items-center gap-4 rounded-[14px] px-3 text-left text-chalk active:bg-raise-2 disabled:text-smoke"
      onClick={onClick}
      disabled={disabled}
      {...(checked === undefined ? {} : { role: 'radio', 'aria-checked': checked })}
    >
      {icon && <span className="grid w-6 flex-none place-items-center text-fog">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="max-w-[45%] flex-none truncate text-[0.875rem] text-smoke">{hint}</span>}
    </button>
  )
}
