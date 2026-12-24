import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppWindow, ArrowLeft, ArrowRight, ArrowUpRight, ExternalLink, RotateCw, Share2, TriangleAlert, X } from 'lucide-react'
import { panelKey, shortUrl, typedUrl, webUrl, whyFailed } from '@shared/browser'
import type { SessionInfo } from '@shared/protocol'
import { closePanel, focusLine, hasPanel, PANEL, panelAction, setBrowser, showInPanel, useBrowser } from '@/lib/browser'
import { desktop, isMac, openOutside } from '@/lib/platform'
import { setView } from '@/lib/view'
import { useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { Resizer } from './Resizer'
import { Tip } from './ui/tooltip'

const act = (op: 'back' | 'forward' | 'reload' | 'stop'): void => void desktop!.browser.act(op)

/** Opens and closes the panel, at the top right beside the window's own buttons. */
export function BrowserButton() {
  const open = useBrowser((s) => s.open)
  if (!hasPanel()) return null
  return (
    <Tip label={`${open ? 'Close' : 'Open'} the browser panel (${isMac ? '⌘⇧U' : 'Ctrl+Shift+U'})`}>
      <button
        className="icon-btn no-drag flex-none"
        aria-label="Browser panel"
        aria-pressed={open}
        data-on={open}
        onClick={() => {
          if (open) return closePanel()
          setView({ front: 'browser' })
          setBrowser({ open: true })
        }}
      >
        <AppWindow size={16} />
      </button>
    </Tip>
  )
}

/**
 * A web page beside the lines, for dev servers and docs. The page itself is a separate, sandboxed
 * view the main process draws over this panel's empty middle; here is the frame around it.
 */
export function BrowserPanel({ width, max, alone }: { width: number; max: number; /** Nothing beside it: it has all the room. */ alone: boolean }) {
  const { page, unshared } = useBrowser()
  const [dragged, setDragged] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const w = alone ? width : Math.min(max, dragged ?? width)

  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--panel-w', alone ? '0px' : `${w}px`)
    return () => void document.documentElement.style.removeProperty('--panel-w')
  }, [w, alone])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const k = panelKey(e, isMac)
    if (!k) return
    e.preventDefault()
    panelAction(k, false)
  }

  return (
    <>
      {!alone && (
        // The bar sits in the middle of the 8px between the panel and what's left of it.
        <div className="flex w-2 flex-none justify-center">
          <Resizer
            label="Browser panel width"
            side="right"
            width={w}
            min={PANEL.min}
            max={max}
            initial={PANEL.initial}
            onMove={setDragged}
            onDrag={setDragging}
            onDone={(v) => {
              setDragged(null)
              setBrowser({ width: v })
            }}
          />
        </div>
      )}
      <aside data-browser className="pane flex-none" style={{ width: w }} aria-label="Browser" onKeyDown={onKeyDown}>
        <Toolbar />
        {unshared ? <Unshared port={unshared.port} /> : page?.error ? <Failed code={page.error.code} url={page.error.url} /> : page ? <Page dragging={dragging} /> : <Empty />}
        <p className="sr-only" role="status">
          {page?.loading ? `Loading ${shortUrl(page.url)}` : page?.error ? whyFailed(page.error.code, page.error.url).title : page?.shown ? `${page.title || shortUrl(page.url)} loaded` : ''}
        </p>
      </aside>
    </>
  )
}

// Tooltips go above the bar: below it is the page, a native view that would cover them.
function Toolbar() {
  const page = useBrowser((s) => s.page)
  const unshared = useBrowser((s) => s.unshared)
  const [draft, setDraft] = useState<string | null>(null)
  const [wrong, setWrong] = useState(false)
  const url = unshared?.url ?? page?.url ?? ''
  useEffect(() => {
    setDraft(null)
    setWrong(false)
  }, [url])

  const go = (): void => {
    const to = typedUrl(draft ?? url)
    if (!to) return setWrong(true)
    setDraft(null)
    showInPanel(to)
    void desktop!.browser.focus(true)
  }
  return (
    <div className="browser-bar">
      <Tip side="top" label={`Back (${isMac ? '⌘[' : 'Alt+←'})`}>
        <button className="icon-btn" aria-label="Back" disabled={!page?.back} onClick={() => act('back')}>
          <ArrowLeft size={15} />
        </button>
      </Tip>
      <Tip side="top" label={`Forward (${isMac ? '⌘]' : 'Alt+→'})`}>
        <button className="icon-btn" aria-label="Forward" disabled={!page?.forward} onClick={() => act('forward')}>
          <ArrowRight size={15} />
        </button>
      </Tip>
      {page?.loading ? (
        <Tip side="top" label="Stop loading">
          <button className="icon-btn" aria-label="Stop loading" onClick={() => act('stop')}>
            <X size={15} />
          </button>
        </Tip>
      ) : (
        <Tip side="top" label={`Reload (${isMac ? '⌘R' : 'Ctrl+R'})`}>
          <button className="icon-btn" aria-label="Reload" disabled={!page} onClick={() => act('reload')}>
            <RotateCw size={14} />
          </button>
        </Tip>
      )}
      <form
        className="relative min-w-0 flex-1 px-1"
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <input
          id="browser-address"
          className="field !h-7 !rounded-[7px] !px-2.5 !text-ui"
          aria-label="Address"
          aria-invalid={wrong}
          aria-describedby={wrong ? 'browser-address-wrong' : undefined}
          placeholder="Port or address, like 5173"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          inputMode="url"
          value={draft ?? shortUrl(url)}
          onFocus={(e) => {
            // The whole address while you're in it, ready to copy or replace.
            setDraft(url)
            const el = e.currentTarget
            requestAnimationFrame(() => el.select())
          }}
          onBlur={() => {
            setDraft(null)
            setWrong(false)
          }}
          onChange={(e) => {
            setDraft(e.target.value)
            setWrong(false)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            e.currentTarget.blur()
            if (page?.shown && !page.error) void desktop!.browser.focus(true)
            else focusLine()
          }}
        />
        {wrong && (
          <p id="browser-address-wrong" role="alert" className="browser-hint">
            That isn’t a web address. Try a port like 5173, or example.com.
          </p>
        )}
      </form>
      <Tip side="top" label="Open in your browser">
        <button className="icon-btn" aria-label="Open in your browser" disabled={!webUrl(url)} onClick={() => openOutside(url)}>
          <ExternalLink size={14} />
        </button>
      </Tip>
      <Tip side="top" label="Close">
        <button className="icon-btn" aria-label="Close browser panel" onClick={closePanel}>
          <X size={15} />
        </button>
      </Tip>
      {page?.loading && <span className="browser-progress" aria-hidden />}
    </div>
  )
}

/** Menus, dialogs and toasts drawn over the page's place. The page is a separate view above all of this. */
function coveredBy(box: DOMRect): boolean {
  for (const el of document.querySelectorAll('.fixed, [role=dialog], [role=menu], [data-pop], .browser-hint')) {
    // Containers that only hold things in place don't cover anything; what's in them might.
    for (const x of el.classList.contains('pointer-events-none') ? el.children : [el]) {
      const r = x.getBoundingClientRect()
      if (r.width && r.height && r.left < box.right + 4 && r.right > box.left - 4 && r.top < box.bottom + 4 && r.bottom > box.top - 4) return true
    }
  }
  return false
}

/** The page's place. While something of Switchboard's is over it, a picture of the page stands in for it. */
function Page({ dragging }: { dragging: boolean }) {
  const page = useBrowser((s) => s.page)!
  const spot = useRef<HTMLDivElement>(null)
  const [covered, setCovered] = useState(false)
  const [still, setStill] = useState<{ src: string; w: number } | null>(null)
  const away = covered || dragging

  useEffect(() => {
    const look = (): void => setCovered(!!spot.current && coveredBy(spot.current.getBoundingClientRect()))
    // Once per frame at most, and again after it has slid into place.
    let frame = 0
    let later = 0
    const soon = (): void => {
      frame ||= requestAnimationFrame(() => {
        frame = 0
        look()
      })
      clearTimeout(later)
      later = window.setTimeout(look, 250)
    }
    look()
    const mo = new MutationObserver(soon)
    mo.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', soon)
    return () => {
      mo.disconnect()
      window.removeEventListener('resize', soon)
      cancelAnimationFrame(frame)
      clearTimeout(later)
    }
  }, [])

  const place = useCallback((): void => {
    const r = spot.current?.getBoundingClientRect()
    if (r) void desktop!.browser.layout({ x: r.x, y: r.y, width: r.width, height: r.height })
  }, [])

  useLayoutEffect(() => {
    if (!page.shown) return void desktop!.browser.layout(null)
    let live = true
    if (!away) {
      // The page first, then the picture goes: no gap between them.
      place()
      const t = setTimeout(() => live && setStill(null), 60)
      const ro = new ResizeObserver(place)
      ro.observe(spot.current!)
      window.addEventListener('resize', place)
      return () => {
        live = false
        clearTimeout(t)
        ro.disconnect()
        window.removeEventListener('resize', place)
      }
    }
    const w = spot.current!.clientWidth
    void desktop!.browser.snapshot().then((src) => {
      if (!live) return
      if (src) setStill({ src, w })
      // Hidden once the picture is on screen.
      requestAnimationFrame(() => requestAnimationFrame(() => live && void desktop!.browser.layout(null)))
    })
    return () => {
      live = false
    }
  }, [away, page.shown, place])
  // An error, a closed panel or a phone-sized window: the page goes with its place.
  useEffect(() => () => void desktop!.browser.layout(null), [])

  return (
    <div className="browser-page" data-focused={page.focused}>
      <div
        ref={spot}
        tabIndex={page.shown ? 0 : undefined}
        role="group"
        aria-label={`Web page: ${page.title || shortUrl(page.url)}. Press Enter to use it, and F6 to come back.`}
        title={page.shown ? undefined : 'Loading'}
        className="relative h-full overflow-hidden rounded-[8px] outline-none"
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.target !== e.currentTarget) return
          e.preventDefault()
          void desktop!.browser.focus(true)
        }}
      >
        {still && <img src={still.src} alt="" draggable={false} className="max-w-none" style={{ width: still.w }} />}
        {!page.shown && (
          <div className="grid h-full place-items-center p-6 text-center text-ui text-fog">
            <p className="max-w-full break-words">Loading {shortUrl(page.url)}…</p>
          </div>
        )}
      </div>
    </div>
  )
}

function Notice({ icon, title, children, actions }: { icon: React.ReactNode; title: string; children: React.ReactNode; actions: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto p-6">
      <div className="mx-auto w-full max-w-[340px]">
        <span className="text-smoke">{icon}</span>
        <h2 className="mt-3 text-title font-semibold tracking-[-0.01em] break-words text-balance">{title}</h2>
        <p className="mt-1.5 text-ui leading-relaxed text-fog">{children}</p>
        <div className="mt-5 flex flex-wrap gap-2">{actions}</div>
      </div>
    </div>
  )
}

function Failed({ code, url }: { code: string; url: string }) {
  const why = whyFailed(code, url)
  return (
    <Notice
      icon={<TriangleAlert size={20} aria-hidden />}
      title={why.title}
      actions={
        <>
          {why.retry && (
            <button className="btn btn-primary" onClick={() => act('reload')}>
              Try again
            </button>
          )}
          <button className="btn" onClick={() => openOutside(url)}>
            Open in your browser
          </button>
        </>
      }
    >
      {why.text}
    </Notice>
  )
}

/** A dev server on the computer whose lines these are, which this one can't reach yet. */
function Unshared({ port }: { port: number }) {
  const host = useStore((s) => s.hub?.hostname ?? 'the other computer')
  const url = useBrowser((s) => s.unshared!.url)
  return (
    <Notice
      icon={<Share2 size={19} aria-hidden />}
      title={`:${port} is on ${host}`}
      actions={
        <>
          <button className="btn btn-primary" onClick={() => showInPanel(url)}>
            Try again
          </button>
          <button
            className="btn"
            onClick={() => {
              useBrowser.setState({ unshared: null })
              void desktop!.browser.open(url)
            }}
          >
            Open this computer’s :{port}
          </button>
        </>
      }
    >
      {`Your lines run on ${host}, so localhost is that computer. To open it here, share port ${port} in Settings → Devices there.`}
    </Notice>
  )
}

/** Nothing open yet: the dev servers your lines have printed, one click each. */
function Empty() {
  const sessions = useStore((s) => s.sessions)
  const last = useBrowser((s) => s.last)
  const servers = useMemo(() => {
    const by = new Map<number, SessionInfo>()
    for (const s of Object.values(sessions)) if (s.state !== 'exited') for (const p of s.ports ?? []) by.set(p, s)
    return [...by].sort((a, b) => b[1].createdAt - a[1].createdAt || a[0] - b[0])
  }, [sessions])
  const again = last && !servers.some(([p]) => shortUrl(last) === `localhost:${p}`) ? last : undefined
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto p-6">
      <div className="mx-auto w-full max-w-[340px]">
        <h2 className="text-title font-semibold tracking-[-0.01em]">{servers.length ? 'Open a dev server' : 'No page open'}</h2>
        <p className="mt-1.5 text-ui leading-relaxed text-fog">
          {servers.length ? 'Running in your lines now.' : 'Dev servers your lines start show up here. Or type a port or address above.'}
        </p>
        {(servers.length > 0 || again) && (
          <ul className="mt-4 flex flex-col gap-1.5">
            {servers.map(([port, s]) => (
              <li key={port}>
                <OpenRow url={`http://localhost:${port}`} hint={`${s.title} @${s.name}`} />
              </li>
            ))}
            {again && (
              <li>
                <OpenRow url={again} hint="Last page" />
              </li>
            )}
          </ul>
        )}
        <p className="mt-5 text-meta text-fog">
          <Kbd s={{ a: 'browser' }} className="[&>span]:!text-fog" /> <span className="ml-1">opens this panel and takes you back to the line.</span>
        </p>
      </div>
    </div>
  )
}

function OpenRow({ url, hint }: { url: string; hint: string }) {
  return (
    <Tip label={url}>
      <button className="browser-open" onClick={() => showInPanel(url)}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui text-chalk">{shortUrl(url)}</span>
          <span className="block truncate text-meta text-fog">{hint}</span>
        </span>
        <ArrowUpRight size={15} className="flex-none text-fog" aria-hidden />
      </button>
    </Tip>
  )
}
