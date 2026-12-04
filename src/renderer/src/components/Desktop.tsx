import { useEffect, useRef, useState } from 'react'
import { ScreenShare, Search } from 'lucide-react'
import { hub } from '@/lib/client'
import { deviceInfo } from '@/lib/device'
import { useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { Pane } from './Pane'
import { Rail } from './Rail'

const GRID: Record<number, string> = {
  1: 'grid-cols-1 grid-rows-1',
  2: 'grid-cols-2 grid-rows-1',
  3: 'grid-cols-3 grid-rows-1',
  4: 'grid-cols-2 grid-rows-2'
}

export function Desktop() {
  const panes = useStore((s) => s.panes)
  return (
    <div className="flex h-full">
      <Rail />
      <RailResizer />
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <div className={`grid min-h-0 flex-1 gap-2 pr-2 pb-2 ${GRID[panes.length]}`}>
          {panes.map((id, i) => (
            <Pane key={`${i}:${id ?? 'empty'}`} index={i} id={id} />
          ))}
        </div>
      </main>
    </div>
  )
}

/** Sidebar width: dragged, or stepped with the arrow keys. Kept on this device. */
const RAIL = { min: 208, max: 480, initial: 264, key: 'sb.railWidth' }
const roomFor = (): number => Math.max(RAIL.min, Math.min(RAIL.max, window.innerWidth - 480))
const clampRail = (w: number): number => Math.round(Math.min(roomFor(), Math.max(RAIL.min, w)))
const setRailWidth = (w: number): void => document.documentElement.style.setProperty('--rail-w', `${w}px`)
const storedRail = (): number => {
  const n = Number(localStorage.getItem(RAIL.key))
  return Number.isFinite(n) && n > 0 ? clampRail(n) : RAIL.initial
}
setRailWidth(storedRail())

function RailResizer() {
  const [width, setWidth] = useState(storedRail)
  const drag = useRef<{ x: number; w: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  // A smaller window narrows the sidebar for now, without forgetting the width you chose.
  useEffect(() => {
    const fit = (): void => {
      const w = storedRail()
      setRailWidth(w)
      setWidth(w)
    }
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  const commit = (w: number): void => {
    const c = clampRail(w)
    setRailWidth(c)
    setWidth(c)
    if (c === RAIL.initial) localStorage.removeItem(RAIL.key)
    else localStorage.setItem(RAIL.key, String(c))
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={RAIL.min}
      aria-valuemax={roomFor()}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      className="no-drag group/rs relative z-10 -mx-1 w-2 flex-none cursor-col-resize touch-none outline-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, w: width }
        setDragging(true)
        document.body.style.cursor = 'col-resize'
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        const w = clampRail(drag.current.w + e.clientX - drag.current.x)
        setRailWidth(w)
        setWidth(w)
      }}
      onPointerUp={(e) => {
        if (!drag.current) return
        commit(drag.current.w + e.clientX - drag.current.x)
        drag.current = null
        setDragging(false)
        document.body.style.cursor = ''
      }}
      onPointerCancel={() => {
        drag.current = null
        setDragging(false)
        document.body.style.cursor = ''
      }}
      onDoubleClick={() => commit(RAIL.initial)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16
        const next = e.key === 'ArrowLeft' ? width - step : e.key === 'ArrowRight' ? width + step : e.key === 'Home' ? RAIL.min : e.key === 'End' ? roomFor() : null
        if (next === null) return
        e.preventDefault()
        commit(next)
      }}
    >
      <span
        aria-hidden
        className={`absolute inset-y-2 left-1/2 w-0.5 -translate-x-1/2 rounded-full transition-colors duration-150 ${
          dragging ? 'bg-flame' : 'bg-transparent group-hover/rs:bg-rail-2 group-focus-visible/rs:bg-flame'
        }`}
      />
    </div>
  )
}

function TopBar() {
  const conn = useStore((s) => s.conn)
  // Connected to another computer that runs the desktop app, as its owner: its screen is one click away.
  const other = useStore((s) => (s.hub && !s.hub.local && s.hub.desktop && s.me?.admin ? s.hub.hostname : undefined))
  return (
    <header className="drag flex h-[var(--titlebar)] flex-none items-center gap-3 pr-[calc(var(--wco-right)+8px)]">
      <button
        className="no-drag group flex h-[30px] w-full max-w-[420px] items-center gap-2.5 rounded-[9px] bg-raise/70 px-3 text-[12.5px] text-smoke shadow-[inset_0_0_0_1px_var(--color-rail)] transition-colors hover:bg-raise hover:text-fog"
        onClick={() => useStore.setState({ palette: 'all' })}
      >
        <Search size={13.5} />
        <span className="flex-1 text-left">Jump to a line, project or command</span>
        <Kbd s={{ a: 'palette' }} />
      </button>
      {other && conn === 'open' && (
        <button className="btn no-drag !h-[30px] flex-none" onClick={() => hub.screenStart(deviceInfo())} title={`See and control ${other}’s screen`}>
          <ScreenShare size={14} aria-hidden /> <span className="max-w-[160px] truncate">{other}’s screen</span>
        </button>
      )}
      <div className="flex-1" />
      {conn !== 'open' && (
        <span className="label no-drag !text-flame">{conn === 'connecting' ? 'Connecting…' : conn === 'unpaired' ? 'Pairing needed' : 'Hub offline · retrying'}</span>
      )}
    </header>
  )
}
