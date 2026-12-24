import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ScreenShare, Search } from 'lucide-react'
import { hasPanel, useBrowser } from '@/lib/browser'
import { useEditor } from '@/lib/editor'
import { openScreen, useScreenWindowOpen } from '@/lib/screenWindow'
import { useStore } from '@/lib/store'
import { shareRoom, useView } from '@/lib/view'
import { BrowserButton, BrowserPanel } from './BrowserPanel'
import { ChromeSetupButton } from './ChromeSetupButton'
import { Kbd } from './Kbd'
import { Pane } from './Pane'
import { EditorButton, LinesButton, RailButton } from './PanelControls'
import { Rail } from './Rail'
import { Resizer } from './Resizer'
import { ScreenshotButton, ScreenshotNote } from './Screenshot'
import { initWake } from '@/lib/wake'
import { WakeButton, WakeStatus } from './Wake'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

// CodeMirror and everything that needs it: fetched the first time the editor is opened.
const EditorPanel = lazy(() => import('./EditorPanel'))

const GRID: Record<number, string> = {
  1: 'grid-cols-1 grid-rows-1',
  2: 'grid-cols-2 grid-rows-1',
  3: 'grid-cols-3 grid-rows-1',
  4: 'grid-cols-2 grid-rows-2'
}

export function Desktop() {
  const panes = useStore((s) => s.panes)
  const browser = useBrowser((s) => s.open) && hasPanel()
  const browserWidth = useBrowser((s) => s.width)
  const editor = useEditor((s) => s.open)
  const editorWidth = useEditor((s) => s.width)
  const view = useView()
  const panels = browser || editor
  const row = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  // What the lines and the panels share, without the 8px at the edge.
  useLayoutEffect(() => {
    if (!panels) return
    const measure = (): void => setRoom(row.current!.clientWidth - 8)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(row.current!)
    return () => ro.disconnect()
  }, [panels])
  useEffect(initWake, [])
  const on = panels && room > 0
  const at = shareRoom(on ? room : 0, { editor: on && editor ? editorWidth : null, browser: on && browser ? browserWidth : null, hideLines: view.lines, front: view.front })
  return (
    <div className="flex h-full">
      {/* Hidden, not gone: folded groups and scroll stay as they were. */}
      <div className={view.rail ? 'hidden' : 'contents'}>
        <Rail />
        <RailResizer />
      </div>
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar panels={panels} squeezed={!at.lines && !view.lines} />
        <div ref={row} className={`flex min-h-0 flex-1 pr-2 pb-2 ${view.rail ? 'pl-2' : ''}`}>
          <div className={`grid min-h-0 min-w-0 flex-1 gap-2 ${at.lines ? '' : 'hidden'} ${GRID[panes.length]}`}>
            {panes.map((id, i) => (
              <Pane key={`${i}:${id ?? 'empty'}`} index={i} id={id} />
            ))}
          </div>
          {at.editor !== null && (
            <Suspense fallback={<EditorWaiting width={at.lines ? at.editor : undefined} />}>
              <EditorPanel width={at.editor} max={at.editorMax} fill={!at.lines} />
            </Suspense>
          )}
          {at.browser !== null && <BrowserPanel width={at.browser} max={at.browserMax} alone={!at.lines && at.editor === null} />}
        </div>
      </main>
      <ScreenshotNote />
      <WakeStatus />
    </div>
  )
}

/** The editor's frame while it loads, the same size, so nothing moves when it's there. */
function EditorWaiting({ width }: { width?: number }) {
  return (
    <>
      {width !== undefined && <div className="w-2 flex-none" />}
      <div className="pane" style={width === undefined ? { flex: 1 } : { flex: 'none', width }} aria-busy="true" aria-label="File editor">
        <div className="browser-bar" />
      </div>
    </>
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
  const size = (w: number): void => {
    setRailWidth(w)
    setWidth(w)
  }
  // A smaller window narrows the sidebar for now, without forgetting the width you chose.
  useEffect(() => {
    const fit = (): void => size(storedRail())
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return (
    <Resizer
      label="Sidebar width"
      side="left"
      width={width}
      min={RAIL.min}
      max={roomFor()}
      initial={RAIL.initial}
      onMove={size}
      onDone={(w) => {
        size(w)
        if (w === RAIL.initial) localStorage.removeItem(RAIL.key)
        else localStorage.setItem(RAIL.key, String(w))
      }}
    />
  )
}

function TopBar({ panels, squeezed }: { panels: boolean; squeezed: boolean }) {
  const railHidden = useView((s) => s.rail)
  const conn = useStore((s) => s.conn)
  // Connected to another computer that runs the desktop app, as its owner: its screen is one click away.
  const other = useStore((s) => (s.hub && !s.hub.local && s.hub.desktop && s.me?.admin ? s.hub.hostname : undefined))
  return (
    <header className={`drag flex h-[var(--titlebar)] flex-none items-center gap-2 pr-[calc(var(--wco-right)+8px)] ${railHidden ? 'pl-[calc(var(--traffic,0px)+8px)]' : ''}`}>
      <RailButton />
      <button
        className="no-drag group flex h-[30px] w-full max-w-[420px] items-center gap-2.5 rounded-[9px] bg-raise/70 px-3 text-ui text-smoke shadow-[inset_0_0_0_1px_var(--color-rail)] transition-colors hover:bg-raise hover:text-fog"
        onClick={() => useStore.setState({ palette: 'all' })}
      >
        <Search size={13.5} />
        <span className="flex-1 text-left">Jump to a line, project or command</span>
        <Kbd s={{ a: 'palette' }} />
      </button>
      {other && conn === 'open' && <ScreenButton host={other} />}
      {conn === 'open' && <ChromeSetupButton />}
      <div className="flex-1" />
      {conn !== 'open' && (
        <span className="label no-drag !text-flame">{conn === 'connecting' ? 'Connecting…' : conn === 'unpaired' ? 'Pairing needed' : 'Hub offline · retrying'}</span>
      )}
      <div className="flex gap-1">
        <WakeButton />
        <ScreenshotButton />
        {panels && <LinesButton squeezed={squeezed} />}
        <EditorButton />
        <BrowserButton />
      </div>
    </header>
  )
}

/** The other computer's screen: opens in a window of its own; once open, the button shows it and brings it forward. */
function ScreenButton({ host }: { host: string }) {
  const open = useScreenWindowOpen()
  const label = open ? `${host}’s screen is open. Show it` : `See and control ${host}’s screen`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button className="icon-btn no-drag relative flex-none" data-on={open} aria-label={label} onClick={openScreen}>
          <ScreenShare size={16} aria-hidden />
          {open && <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-success shadow-[0_0_0_2px_var(--color-panel)]" aria-hidden />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{open ? `Show ${host}’s screen` : `See and control ${host}’s screen`}</TooltipContent>
    </Tooltip>
  )
}
