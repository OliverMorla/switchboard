import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { diag } from './hub/diag'
import { cleanHubId, cleanSavedBounds, cleanScreenWindowOpen, MIN_SIZE, placeScreenWindow, type Monitor, type SavedBounds, type ScreenWindowOpen } from '../shared/screen-window'

interface Paths {
  preload: string
  icon: string
  /** Loads the app's page in its screen-only form for this hub. */
  load: (w: BrowserWindow, hub: string) => Promise<void>
}

/** Ending the session first (Stop, sent to the hub) gets this long before the window goes anyway. */
const CLOSE_MS = 1500

/**
 * Other computers' screens, each in a window of its own (one per computer), so the main window stays
 * free for the chats and the screen can sit on another monitor. Each has its own connection to that
 * computer's hub; the hub lets one viewer watch at a time, so a second ask only brings the window forward.
 */
export class ScreenWindows {
  private open = new Map<string, BrowserWindow>()
  /** What each window's page was opened with, handed to it once it asks (never in its address). */
  private params = new Map<number, ScreenWindowOpen>()
  /** Windows whose page already ended the session: they may close now. */
  private ending = new Set<BrowserWindow>()

  constructor(
    private paths: Paths,
    /** Switchboard's own main windows: the only ones that may open or focus a screen window. */
    private isMain: (w: BrowserWindow) => boolean,
    private prefs: { read: () => unknown; save: (b: SavedBounds) => void },
    private quitting: () => boolean,
    /** Tell the main windows which computers' screens are open. */
    private broadcast: (hubs: string[]) => void
  ) {
    ipcMain.handle('sb:screen-window', (e, op: unknown, arg: unknown) => this.handle(e, op, arg))
  }

  get hubs(): string[] {
    return [...this.open.keys()]
  }

  /** Which screen window sent this, from its own page (not a frame inside it). */
  private fromScreen(e: IpcMainInvokeEvent): BrowserWindow | null {
    const w = BrowserWindow.fromWebContents(e.sender)
    return w && e.senderFrame === w.webContents.mainFrame && [...this.open.values()].includes(w) ? w : null
  }

  private fromMain(e: IpcMainInvokeEvent): boolean {
    const w = BrowserWindow.fromWebContents(e.sender)
    return !!w && this.isMain(w) && e.senderFrame === w.webContents.mainFrame
  }

  private handle(e: IpcMainInvokeEvent, op: unknown, arg: unknown): unknown {
    switch (op) {
      case 'open': {
        const o = this.fromMain(e) ? cleanScreenWindowOpen(arg) : null
        return o ? this.show(o) : false
      }
      case 'focus': {
        const hub = this.fromMain(e) ? cleanHubId(arg) : null
        const w = hub ? this.open.get(hub) : undefined
        if (w) this.raise(w)
        return !!w
      }
      case 'list':
        return this.fromMain(e) ? this.hubs : []
      case 'init': {
        const w = this.fromScreen(e)
        return w ? (this.params.get(w.webContents.id) ?? null) : null
      }
      case 'done': {
        // The page ended the session (or it already was): the window goes.
        const w = this.fromScreen(e)
        if (w) {
          diag.info('screen-window', 'the screen window closes: its share ended')
          this.ending.add(w)
          w.close()
        }
        return null
      }
    }
    return null
  }

  private raise(w: BrowserWindow): void {
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  }

  /** Open this computer's screen window, or bring it forward when it's already open. */
  show(o: ScreenWindowOpen): boolean {
    const had = this.open.get(o.hub)
    if (had && !had.isDestroyed()) {
      this.raise(had)
      return true
    }
    const mons: Monitor[] = (() => {
      const primary = screen.getPrimaryDisplay().id
      return screen.getAllDisplays().map((d) => ({ label: d.label, bounds: d.bounds, workArea: d.workArea, primary: d.id === primary }))
    })()
    const at = placeScreenWindow(cleanSavedBounds(this.prefs.read()), mons)
    const w = new BrowserWindow({
      x: at.x,
      y: at.y,
      width: at.width,
      height: at.height,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      show: false,
      backgroundColor: '#000000',
      icon: this.paths.icon,
      title: `${o.name}’s screen`,
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.paths.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        // The picture keeps coming while the window is behind others or on another monitor.
        backgroundThrottling: false
      }
    })
    this.open.set(o.hub, w)
    this.params.set(w.webContents.id, o)
    w.setMenu(null)
    w.once('ready-to-show', () => {
      if (at.maximized) w.maximize()
      w.show()
    })
    // The page sets "<name>’s screen"; keep that, not the app's own <title>.
    w.on('page-title-updated', (ev) => ev.preventDefault())
    w.on('close', (ev) => {
      if (!w.isMaximized() && !w.isMinimized() && !w.isFullScreen()) this.prefs.save({ ...w.getBounds(), maximized: false })
      else this.prefs.save({ ...w.getNormalBounds(), maximized: w.isMaximized() })
      if (this.ending.has(w) || this.quitting()) return
      // Stop first, from its own connection, so the other computer ends the share cleanly (not "dropped").
      ev.preventDefault()
      this.ending.add(w)
      w.webContents.send('sb:screen-window-closing')
      setTimeout(() => !w.isDestroyed() && w.destroy(), CLOSE_MS)
    })
    const id = w.webContents.id
    w.on('closed', () => {
      this.params.delete(id)
      this.ending.delete(w)
      if (this.open.get(o.hub) === w) this.open.delete(o.hub)
      this.broadcast(this.hubs)
    })
    w.webContents.on('render-process-gone', (_e, d) => {
      if (d.reason === 'clean-exit') return
      diag.error('screen-window', `the screen window crashed: ${d.reason}`, { exit: d.exitCode })
      if (!w.isDestroyed()) w.destroy()
    })
    w.webContents.on('console-message', (d) => d.level === 'error' && diag.error('screen-window', d.message, { at: `${path.basename(d.sourceId)}:${d.lineNumber}` }))
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (ev, url) => {
      if (url !== w.webContents.getURL()) ev.preventDefault()
    })
    void this.paths.load(w, o.hub)
    this.broadcast(this.hubs)
    return true
  }

  closeAll(): void {
    for (const w of this.open.values()) if (!w.isDestroyed()) w.destroy()
  }
}
