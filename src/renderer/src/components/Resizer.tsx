import { useRef, useState } from 'react'
import { Tip } from './ui/tooltip'

/**
 * The bar between two parts of the window: dragged, stepped with the arrow keys (Shift for bigger
 * steps, Home and End for the ends), reset with a double click. `side` is where the part it sizes is.
 */
export function Resizer({
  label,
  side,
  width,
  min,
  max,
  initial,
  onMove,
  onDone,
  onDrag
}: {
  label: string
  side: 'left' | 'right'
  width: number
  min: number
  max: number
  initial: number
  /** While dragging. */
  onMove: (w: number) => void
  /** The width to keep. */
  onDone: (w: number) => void
  onDrag?: (dragging: boolean) => void
}) {
  const drag = useRef<{ x: number; w: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const dir = side === 'left' ? 1 : -1
  const clamp = (w: number): number => Math.round(Math.min(max, Math.max(min, w)))
  const end = (): void => {
    drag.current = null
    setDragging(false)
    onDrag?.(false)
    document.body.style.cursor = ''
  }
  return (
    <Tip side="right" label="Drag to resize · double-click to reset">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        tabIndex={0}
        className="no-drag group/rs relative z-10 -mx-1 w-2 flex-none cursor-col-resize touch-none outline-none"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, w: width }
          setDragging(true)
          onDrag?.(true)
          document.body.style.cursor = 'col-resize'
        }}
        onPointerMove={(e) => drag.current && onMove(clamp(drag.current.w + dir * (e.clientX - drag.current.x)))}
        onPointerUp={(e) => {
          if (!drag.current) return
          // A plain click keeps the width you chose, even where a small window narrows it for now.
          if (e.clientX !== drag.current.x) onDone(clamp(drag.current.w + dir * (e.clientX - drag.current.x)))
          end()
        }}
        // Interrupted (another window took over, the system cancelled it): keep the width it got to.
        onLostPointerCapture={() => {
          if (!drag.current) return
          onDone(width)
          end()
        }}
        onDoubleClick={() => onDone(clamp(initial))}
        onKeyDown={(e) => {
          const step = dir * (e.shiftKey ? 48 : 16)
          const next = e.key === 'ArrowLeft' ? width - step : e.key === 'ArrowRight' ? width + step : e.key === 'Home' ? min : e.key === 'End' ? max : null
          if (next === null) return
          e.preventDefault()
          onDone(clamp(next))
        }}
      >
        <span
          aria-hidden
          className={`absolute inset-y-2 left-1/2 w-0.5 -translate-x-1/2 rounded-full transition-colors duration-150 ${
            dragging ? 'bg-flame' : 'bg-transparent group-hover/rs:bg-rail-2 group-focus-visible/rs:bg-flame'
          }`}
        />
      </div>
    </Tip>
  )
}
