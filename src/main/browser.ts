import { clipboard, Menu, session, shell, WebContentsView, type BrowserWindow, type MenuItemConstructorOptions, type Session, type WebContents } from 'electron'
import { isHubPage, isSignIn, panelKey, webUrl, type PageState, type PanelEvent } from '../shared/browser'
import { shortcutFor } from '../shared/shortcuts'

/**
 * The browser panel: one web page beside the lines, per window. The page is untrusted. It runs in
 * its own sandboxed process and its own session (cookies, storage and cache apart from the app's),
 * with no preload, so nothing of Switchboard is reachable from it. The window draws the address bar
 * and asks for things over one checked IPC channel (index.ts).
 */

const isMac = process.platform === 'darwin'

/** Addresses of this hub besides the default ports; pages in the panel can't reach any of them. */
const hubPorts = new Set<number>()
const hubOrigins = new Set<string>()
export function keepOut(o: { port?: number; url?: string }): void {
  if (o.port) hubPorts.add(o.port)
  const u = o.url ? webUrl(o.url) : null
  if (u) hubOrigins.add(u.origin)
}

/** The app's own pages while developing (electron-vite's server). */
if (process.env.ELECTRON_RENDERER_URL) keepOut({ url: process.env.ELECTRON_RENDERER_URL })

const mayLoad = (url: string): boolean => {
  const u = webUrl(url)
  return !!u && !isHubPage(u, hubPorts, hubOrigins)
}

/** Every request a page makes (pictures, fetch, sockets, frames, redirects), not only the address bar's. */
function mayRequest(url: string): boolean {
  if (/^(data|blob|about):/i.test(url)) return true
  return /^(https?|wss?):/i.test(url) && mayLoad(url.replace(/^ws/i, 'http'))
}

/** Each page's panel, by its webContents id (downloads arrive on the shared session). */
const panels = new Map<number, BrowserPanel>()

let ses: Session | null = null
function panelSession(): Session {
  if (ses) return ses
  const s = session.fromPartition('persist:browser-panel')
  // One exception: a page's Copy button may copy, right after you clicked or typed there. Nothing may read the clipboard.
  const mayCopy = (wc: WebContents | null, permission: string): boolean => permission === 'clipboard-sanitized-write' && !!wc && !!panels.get(wc.id)?.justUsed()
  s.setPermissionCheckHandler((wc, permission) => mayCopy(wc, permission))
  s.setPermissionRequestHandler((wc, permission, cb) => cb(mayCopy(wc, permission)))
  s.setDevicePermissionHandler(() => false)
  s.setSpellCheckerEnabled(false)
  // Sites see a plain Chrome, not which app this is.
  s.setUserAgent(s.getUserAgent().replace(/ (?:Switchboard|Electron)\/\S+/gi, ''))
  s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !mayRequest(d.url) }))
  // Nothing is saved or run from here; the window offers to open the file in your browser instead.
  s.on('will-download', (e, item, wc) => {
    e.preventDefault()
    panels.get(wc?.id)?.refused(item.getURL(), item.getFilename())
  })
  return (ses = s)
}

/** Cookies, sign-ins and stored data of every page opened in the panel. */
export const clearPanelData = (): Promise<void> => panelSession().clearData()

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export class BrowserPanel {
  private view: WebContentsView | null = null
  private shown = false
  private error?: PageState['error']
  /** Someone clicked or typed in the page since it last opened something outside the panel. */
  private touched = false
  /** When you last clicked or typed in the page. */
  private usedAt = 0
  /** The address you asked for, until it answers: the address bar shows it, and if it sends you to sign in, that's your click too. */
  private asked?: string
  private queued = false
  /** The page should get the keyboard if it shows before this time. */
  private focusBy = 0

  constructor(private w: BrowserWindow) {
    // The window's own page went away (reloaded or crashed): the panel starts again with it.
    w.webContents.on('did-start-navigation', (d) => d.isMainFrame && !d.isSameDocument && this.close())
    w.on('closed', () => this.close())
  }

  private emit(e: PanelEvent): void {
    if (!this.w.isDestroyed()) this.w.webContents.send('sb:browser-event', e)
  }

  justUsed = (): boolean => Date.now() - this.usedAt < 5000

  refused(url: string, name: string): void {
    if (webUrl(url)) this.emit({ t: 'download', url, name: name.slice(0, 120) })
    this.changed()
  }

  /** The page's state, once per turn however many events changed it. */
  private changed = (): void => {
    if (this.queued) return
    this.queued = true
    setImmediate(() => {
      this.queued = false
      const wc = this.view?.webContents
      if (!wc || wc.isDestroyed()) return
      this.emit({
        t: 'state',
        state: {
          url: this.error?.url ?? this.asked ?? wc.getURL(),
          title: this.error ? '' : wc.getTitle().slice(0, 200),
          loading: wc.isLoadingMainFrame(),
          back: wc.navigationHistory.canGoBack(),
          forward: wc.navigationHistory.canGoForward(),
          shown: this.shown,
          focused: wc.isFocused(),
          error: this.error
        }
      })
    })
  }

  private fail(code: string, url: string): void {
    this.error = { code, url }
    this.asked = undefined
    this.changed()
  }

  open(raw: string): void {
    const u = webUrl(raw)
    if (!u) return
    const wc = this.ensure().webContents
    this.touched = false
    this.asked = u.href
    if (!mayLoad(u.href)) {
      wc.stop()
      return this.fail('BLOCKED', u.href)
    }
    this.error = undefined
    void wc.loadURL(u.href).catch(() => {}) // failures arrive as did-fail-load
    this.changed()
  }

  back = (): void => this.view?.webContents.navigationHistory.goBack()
  forward = (): void => this.view?.webContents.navigationHistory.goForward()
  stop = (): void => {
    // Nothing to go back to: the panel is empty again.
    if (!this.shown) return this.close()
    this.asked = undefined
    this.view?.webContents.stop()
    this.changed()
  }
  reload = (): void => (this.error ? this.open(this.error.url) : this.view?.webContents.reload())

  /** Keyboard to the page, or back to Switchboard. */
  focus(page: boolean): void {
    this.focusBy = 0
    if (!page) this.w.webContents.focus()
    else if (this.view?.getVisible()) this.view.webContents.focus()
    // Still loading: when it shows, unless that takes so long you've gone back to something else.
    else this.focusBy = Date.now() + 3000
  }

  /** Where the page goes in the window, or null to hide it (a menu or dialog is over it, or an error shows). */
  layout(r: Rect | null): void {
    const v = this.view
    if (!v) return
    if (!r) {
      if (!v.getVisible()) return
      if (this.w.isFocused() && v.webContents.isFocused()) this.w.webContents.focus()
      return v.setVisible(false)
    }
    // The window measures in its own pixels; the view is placed in the screen's.
    const z = this.w.webContents.getZoomFactor()
    const b = { x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) }
    v.setBounds(b)
    v.setVisible(b.width > 0 && b.height > 0)
    if (this.focusBy > Date.now() && this.w.isFocused()) v.webContents.focus()
    this.focusBy = 0
  }

  /** A picture of the page, drawn in its place while something of Switchboard's is over it. */
  async snapshot(): Promise<string | null> {
    const v = this.view
    if (!v || !this.shown || !v.getVisible()) return null
    const img = await v.webContents.capturePage().catch(() => null)
    return img && !img.isEmpty() ? `data:image/jpeg;base64,${img.toJPEG(90).toString('base64')}` : null
  }

  close(): void {
    const v = this.view
    if (!v) return
    this.view = null
    this.shown = false
    this.error = undefined
    for (const [id, p] of panels) if (p === this) panels.delete(id)
    if (!this.w.isDestroyed()) this.w.contentView.removeChildView(v)
    // A view's page isn't closed along with its window; left alone it would run on unseen.
    if (!v.webContents.isDestroyed()) v.webContents.close()
    this.emit({ t: 'state', state: null })
  }

  /** Hand an address to your own browser, at most once per click: a page can't open tabs by itself. */
  private outside(url: string): boolean {
    if (!(this.touched || this.asked) || !webUrl(url)) return false
    this.touched = false
    this.asked = undefined
    void shell.openExternal(url)
    return true
  }

  /** Links and redirects inside the page. */
  private guard = (e: { url: string; isMainFrame: boolean; preventDefault: () => void }): void => {
    if (!e.isMainFrame) return
    const u = webUrl(e.url)
    if (!u) return e.preventDefault()
    if (!mayLoad(u.href)) {
      e.preventDefault()
      return this.fail('BLOCKED', u.href)
    }
    if (isSignIn(u)) {
      e.preventDefault()
      this.emit({ t: 'signin', url: u.href, opened: this.outside(u.href) })
      this.changed()
    }
  }

  private ensure(): WebContentsView {
    if (this.view) return this.view
    const v = new WebContentsView({
      webPreferences: {
        session: panelSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        // A link clicked in a terminal leaves the keyboard in the terminal.
        focusOnNavigation: false,
        // After a few in a row, a page's alert boxes can be turned off.
        safeDialogs: true
      }
    })
    v.setBackgroundColor('#ffffff') // what pages that set no background expect
    v.setBorderRadius(8)
    v.setVisible(false)
    this.view = v
    this.w.contentView.addChildView(v)
    const wc = v.webContents
    panels.set(wc.id, this)

    wc.setWindowOpenHandler(({ url }) => {
      // Never a window of its own. The window decides between the panel and your browser, as for any link.
      if (this.touched && webUrl(url)) {
        this.touched = false
        this.emit({ t: 'link', url })
      }
      return { action: 'deny' }
    })
    wc.on('will-navigate', this.guard)
    wc.on('will-redirect', this.guard)
    // "Leave site?" would keep a closed or moved-on page alive.
    wc.on('will-prevent-unload', (e) => e.preventDefault())
    // Left alone, Electron answers with the first client certificate it finds.
    wc.on('select-client-certificate', (e, _url, _list, cb) => {
      e.preventDefault()
      ;(cb as (c?: Electron.Certificate) => void)()
    })
    wc.on('input-event', (_e, i) => {
      if (i.type === 'mouseDown' || i.type === 'keyDown' || i.type === 'rawKeyDown' || i.type === 'gestureTap') {
        this.touched = true
        this.usedAt = Date.now()
      }
    })

    wc.on('did-start-navigation', (d) => {
      if (!d.isMainFrame || d.isSameDocument) return
      this.error = undefined
      this.changed()
    })
    wc.on('did-navigate', () => {
      this.shown = true
      this.asked = undefined
      this.changed()
    })
    wc.on('did-fail-load', (_e, code, name, url, isMainFrame) => {
      // -3: stopped, or another address was opened meanwhile.
      if (isMainFrame && code !== -3) this.fail(name || String(code), url)
    })
    wc.on('render-process-gone', () => {
      this.shown = false
      this.fail('CRASHED', wc.getURL())
    })
    for (const ev of ['did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading', 'focus', 'blur'] as const) wc.on(ev as 'focus', this.changed)

    // Switchboard's shortcuts work from the page too, and come before the page's own.
    wc.on('before-input-event', (e, i) => {
      if (i.type !== 'keyDown') return
      const press = { code: i.code, key: i.key, ctrlKey: i.control, metaKey: i.meta, altKey: i.alt, shiftKey: i.shift }
      const s = shortcutFor(press, isMac)
      const k = s ? null : panelKey(press, isMac)
      if (!s && !k) return
      e.preventDefault()
      if (i.isAutoRepeat) return
      if (k === 'reload') return this.reload()
      if (k === 'back') return this.back()
      if (k === 'forward') return this.forward()
      this.w.webContents.focus()
      this.emit(s ? { t: 'shortcut', s } : { t: 'key', k: k! })
    })

    wc.on('context-menu', (_e, p) => {
      const link = webUrl(p.linkURL)
      const items: MenuItemConstructorOptions[] = []
      if (link) {
        items.push({ label: 'Open link in your browser', click: () => void shell.openExternal(link.href) })
        items.push({ label: 'Copy link', click: () => clipboard.writeText(link.href) })
      }
      if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' })
      else if (p.selectionText.trim()) items.push({ role: 'copy' })
      if (!items.length) items.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: this.back }, { label: 'Reload', click: this.reload })
      Menu.buildFromTemplate(items).popup({ window: this.w })
    })
    return v
  }
}
