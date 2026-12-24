import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from './ui/motion'

const ITEM = '[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]'

/**
 * Where a menu drawn at a point was last opened. `at` turns null the moment the menu closes, but the
 * menu still fades out for a moment: without this it would fade out at the window's top-left corner.
 */
export function useLastAt<T>(at: T | null): T | null {
  const [last, setLast] = useState(at)
  if (at && at !== last) setLast(at)
  return at ?? last
}

/** A dropdown anchored to its trigger. Arrow keys move between items; Escape closes it. */
export function Menu({
  open,
  onClose,
  children,
  align = 'right',
  up = false,
  className = ''
}: {
  open: boolean
  onClose: () => void
  children: ReactNode
  align?: 'left' | 'right'
  up?: boolean
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement as HTMLElement | null
    const down = (e: PointerEvent): void => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        opener?.focus()
      }
    }
    window.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key, true)
    // Keyboard users land on the first item.
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(ITEM)?.focus({ preventScroll: true }))
    return () => {
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('keydown', key, true)
    }
  }, [open, onClose])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(`:is(${ITEM}):not([disabled])`) ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  const origin = `${up ? 'bottom' : 'top'} ${align}`
  return (
    <MotionGroup group="overlays">
      <AnimatePresence>
        {open && (
          <m.div
            ref={ref}
            role="menu"
            className={`absolute z-50 max-h-[min(420px,70vh)] min-w-[200px] overflow-y-auto rounded-[11px] bg-raise p-1 shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)] ${up ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'} ${align === 'right' ? 'right-0' : 'left-0'} ${className}`}
            style={{ transformOrigin: origin }}
            initial={{ opacity: 0, scale: 0.96, y: up ? 4 : -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.1 } }}
            transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
            onClick={onClose}
            onKeyDown={onKeyDown}
          >
            {children}
          </m.div>
        )}
      </AnimatePresence>
    </MotionGroup>
  )
}

export function MenuItem({
  icon,
  children,
  onClick,
  danger,
  hint,
  disabled,
  checked,
  kind = 'radio'
}: {
  icon?: ReactNode
  children: ReactNode
  onClick: () => void
  danger?: boolean
  hint?: ReactNode
  disabled?: boolean
  /** Set to make this a choice (radio) or a switch (checkbox) that shows whether it's on. */
  checked?: boolean
  kind?: 'radio' | 'checkbox'
}) {
  return (
    <button
      role={checked === undefined ? 'menuitem' : kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'}
      aria-checked={checked}
      disabled={disabled}
      className={`flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-ui outline-none hover:bg-raise-2 focus-visible:bg-raise-2 disabled:opacity-40 ${danger ? 'text-danger' : 'text-chalk'}`}
      onClick={onClick}
    >
      <span className="text-fog">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="text-meta text-smoke">{hint}</span>}
    </button>
  )
}

/** A quiet heading inside a menu. */
export function MenuHeading({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-2 pb-1 text-meta text-smoke">{children}</div>
}

export function MenuDivider() {
  return <div className="mx-2 my-1 h-px bg-rail" role="separator" />
}
