import { create } from 'zustand'
import { linkPlace, reachable, shortUrl, webUrl, type LinkMode, type PageState, type PanelKey, type Place } from '@shared/browser'
import type { Shortcut } from '@shared/shortcuts'
import { hub } from './client'
import { savedHubs } from './hubs'
import { isPhone } from './phone'
import { desktop, isMac, openOutside } from './platform'
import { toast, useStore } from './store'
import { setView, showLines } from './view'

/** The browser panel beside the lines: kept on this device, one per window. */
interface Panel {
  open: boolean
  /** The width you chose, in px; the panel may be narrower for now in a small window. */
  width: number
  mode: LinkMode
  /** The last address opened, offered again after a restart. */
  last?: string
  page: PageState | null
  /** Another computer's dev server that isn't shared, so this one can't reach it yet. */
  unshared: { port: number; url: string } | null
}

export const PANEL = { min: 320, initial: 460, lines: 320 }
const KEY = 'sb.browser'

function saved(): Pick<Panel, 'open' | 'width' | 'mode' | 'last'> {
  let v: Partial<Panel> = {}
  try {
    v = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}
  } catch {
    /* start fresh */
  }
  return {
    open: v.open === true,
    width: typeof v.width === 'number' && v.width >= PANEL.min ? v.width : PANEL.initial,
    mode: v.mode === 'all' || v.mode === 'never' ? v.mode : 'local',
    last: typeof v.last === 'string' && webUrl(v.last) ? v.last : undefined
  }
}

export const useBrowser = create<Panel>(() => ({ ...saved(), page: null, unshared: null }))

export function setBrowser(p: Partial<Pick<Panel, 'open' | 'width' | 'mode' | 'last'>>): void {
  useBrowser.setState(p)
  const { open, width, mode, last } = useBrowser.getState()
  localStorage.setItem(KEY, JSON.stringify({ open, width, mode, last }))
}

/** The desktop app, with room for it: phones and browsers open links as they always did. */
export const hasPanel = (): boolean => !!desktop?.browser && !isPhone()

/** Switchboard pages this device knows of: they belong in your browser, where you're paired. */
const hubOrigins = (): string[] =>
  [hub.httpBase, useStore.getState().hub?.remote.url, ...savedHubs().map((h) => h.url.replace(/^ws/, 'http'))].flatMap((u) => webUrl(u ?? '')?.origin ?? [])

const placeFor = (url: string, other: boolean): Place => (hasPanel() ? linkPlace(url, useBrowser.getState().mode, other, hubOrigins()) : 'browser')

/** Ctrl (⌘ on a Mac) held while clicking a link: open it in the other place. */
export const otherPlace = (e?: { ctrlKey: boolean; metaKey: boolean }): boolean => !!e && (isMac ? e.metaKey : e.ctrlKey)

const PLACE: Record<Place, string> = { panel: 'in the panel', browser: 'in your browser' }
/** Where a link opens, for its label: "Opens in the panel", and the other place, if it has one. */
export function placesOf(url: string): { here: string; other: string | null; otherIs: Place } {
  const [here, other] = [placeFor(url, false), placeFor(url, true)]
  return { here: PLACE[here], other: other === here ? null : PLACE[other], otherIs: other }
}
/** A link's tooltip in the terminal: the full address, and how to open it in the other place. */
export function linkHint(url: string): string {
  const { other } = placesOf(url)
  return other ? `${url}\n${isMac ? '⌘' : 'Ctrl'}+click to open it ${other}` : url
}

/** Every link a person clicks opens here: beside the lines, or in your own browser. */
export function openLink(url: string, other = false): void {
  if (placeFor(url, other) === 'panel') return showInPanel(url)
  const at = reach(url)
  // "localhost" of another computer, not shared: your browser here couldn't open it either.
  if (hasPanel() && 'share' in at) return showInPanel(url)
  openOutside('url' in at ? at.url : url)
}

function reach(url: string): { url: string } | { share: number } {
  const h = useStore.getState().hub
  return desktop && h ? reachable(url, h) : { url }
}

/** Load an address in the panel, opening it first if need be. */
export function showInPanel(url: string): void {
  setView({ front: 'browser' })
  // Settings, history and the palette cover the panel.
  useStore.setState({ settings: null, history: null, palette: null })
  const at = reach(url)
  if ('share' in at) {
    setBrowser({ open: true })
    void desktop!.browser.act('close')
    return useBrowser.setState({ unshared: { port: at.share, url } })
  }
  // Without its query and hash, which can hold codes and tokens.
  const u = webUrl(at.url)
  setBrowser({ open: true, last: u ? u.origin + u.pathname : undefined })
  useBrowser.setState({ unshared: null })
  void desktop!.browser.open(at.url)
}

export function closePanel(): void {
  setBrowser({ open: false })
  showLines()
  useBrowser.setState({ unshared: null })
  void desktop?.browser.act('close')
  focusLine()
}

export const addressField = (): HTMLInputElement | null => document.getElementById('browser-address') as HTMLInputElement | null

export function focusAddress(): void {
  void desktop?.browser.focus(false)
  addressField()?.focus()
  addressField()?.select()
}

export function focusLine(): void {
  void desktop?.browser.focus(false)
  const pane = document.querySelector(".pane[data-focused='true']")
  pane?.querySelector<HTMLElement>('.xterm-helper-textarea, button:not(.pane-head button)')?.focus()
}

/** The shortcut: open the panel, go to it, or, already in it, go back to the line. */
export function togglePanelFocus(inPage = false): void {
  if (!hasPanel()) return
  if (inPage || document.activeElement?.closest('[data-browser]')) {
    showLines()
    return void requestAnimationFrame(focusLine)
  }
  setView({ front: 'browser' })
  if (!useBrowser.getState().open) setBrowser({ open: true })
  // The panel may only be mounting now.
  requestAnimationFrame(focusAddress)
}

export function panelAction(k: PanelKey, inPage: boolean): void {
  if (k === 'address') return focusAddress()
  if (k === 'leave') return inPage ? focusAddress() : void desktop?.browser.focus(true)
  void desktop?.browser.act(k)
}

/** Listens to the page for as long as the window lives; `run` is the app's own shortcut handler. */
export function watchPanel(run: (s: Shortcut, inPage: boolean) => void): (() => void) | undefined {
  return desktop?.browser?.onEvent((e) => {
    switch (e.t) {
      case 'state': {
        const was = useBrowser.getState().page?.focused
        useBrowser.setState({ page: e.state })
        // A click in the page is a click outside any open menu.
        if (e.state?.focused && !was) for (const t of ['pointerdown', 'mousedown']) document.body.dispatchEvent(new MouseEvent(t, { bubbles: true }))
        return
      }
      case 'link':
        return openLink(e.url)
      case 'signin':
        return e.opened
          ? toast('Sign-in pages open in your browser')
          : toast('This page wants to sign in, which works in your browser', 'info', { label: 'Open', run: () => openOutside(e.url) })
      case 'download':
        return toast(`The panel doesn’t download files${e.name ? ` (${e.name})` : ''}`, 'info', { label: 'Open in browser', run: () => openOutside(e.url) })
      case 'shortcut':
        return run(e.s, true)
      case 'key':
        return panelAction(e.k, true)
    }
  })
}

// Another computer's lines: what the panel showed belonged to the last one.
useStore.subscribe((s, was) => {
  if (s.hubId === was.hubId) return
  useBrowser.setState({ unshared: null })
  if (useBrowser.getState().page) void desktop?.browser.act('close')
})
