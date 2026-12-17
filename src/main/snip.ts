import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, ipcMain, nativeImage, nativeTheme, screen, shell, systemPreferences, type NativeImage } from 'electron'
import { diag } from './hub/diag'
import {
  compose,
  displayAt,
  fromCorners,
  nudge,
  ordered,
  pixelRects,
  piecesFor,
  snipName,
  targetRect,
  toDesktop,
  toLocal,
  union,
  areaIn,
  type Point,
  type Rect,
  type SnipDisplay,
  type SnipRequest,
  type SnipResult
} from '../shared/snip'
import type { SnipScreen } from '../shared/protocol'

/**
 * Screenshots from the camera button, its hotkey and `sb screenshot`. Capture is the same as the
 * agent screenshot and the remote screen's (`desktopCapturer`, in screen.ts): each monitor at its
 * own pixel size. Selecting an area freezes the screens first, then puts the still picture of each
 * monitor in a borderless window over it; the selection itself lives here, in desktop pixels, so a
 * drag across monitors with different scaling lands right (shared/snip.ts has the arithmetic).
 */

export interface SnipPaths {
  preload: string
  load: (w: BrowserWindow, mode: 'overlay' | 'toast') => Promise<void>
}

/** What the in-app note and the floating one show. */
export interface SnipDone {
  path?: string
  thumb?: string
  w?: number
  h?: number
  error?: string
}

interface Overlay {
  win: BrowserWindow
  d: SnipDisplay
  ready: boolean
}

/** How long hidden windows take to leave the screen. Not measurable from here; generous on purpose. */
const SETTLE_MS = process.platform === 'win32' ? 140 : 80
/** A press that moves less than this (pixels) is a click: the whole monitor. */
const CLICK_PX = 4
/** Unused overlay windows close after this; kept until then so the next selection opens quickly. */
const KEEP_MS = 3 * 60_000
const TMP_MS = 10 * 60_000

export class Snipper {
  private overlays = new Map<string, Overlay>()
  private toastWin: BrowserWindow | null = null
  private toastTimer?: NodeJS.Timeout
  private busy = false
  private idleTimer?: NodeJS.Timeout
  /** The selection under way. */
  private sel: {
    displays: SnipDisplay[]
    images: Map<string, NativeImage>
    within: Rect
    start: Point | null
    rect: Rect | null
    done: (r: Rect | null) => void
  } | null = null
  /** Test hook: when the overlay was asked for and when it was on screen (ms, monotonic). */
  lastTiming: { asked: number; shown: number; captured: number } | null = null

  constructor(
    private paths: SnipPaths,
    private hooks: {
      /** The Switchboard window to tell about a result, if one had focus. */
      notify: (w: BrowserWindow, d: SnipDone) => void
      /** "Attach to a line" from the floating note: the main window does it. */
      attach: (file: string) => void
      /** Windows that are Switchboard's but aren't to be hidden (none so far besides ours). */
      isOwn?: (w: BrowserWindow) => boolean
    }
  ) {
    ipcMain.on('snip:ev', (e, kind: unknown, p: unknown) => this.onEvent(e.sender, kind, p))
    ipcMain.on('snip:toast-act', (e, act: unknown) => {
      if (!this.toastWin || e.sender !== this.toastWin.webContents) return
      const file = (this.toastWin as BrowserWindow & { file?: string }).file
      if (act === 'open' && file) shell.showItemInFolder(file)
      if (act === 'attach' && file) this.hooks.attach(file)
      if (act === 'hold') clearTimeout(this.toastTimer)
      if (act === 'release') this.closeToastLater(4000)
      if (act === 'open' || act === 'attach' || act === 'close') this.closeToast()
    })
    // `screen` exists only once the app is ready; this is built while index.ts loads.
    void app.whenReady().then(() => {
      const reset = (): void => this.dropOverlays()
      screen.on('display-added', reset)
      screen.on('display-removed', reset)
      screen.on('display-metrics-changed', reset)
      this.sweepTemp()
    })
  }

  get supported(): boolean {
    return process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux'
  }

  /** The monitors with their pixel rectangles. */
  displays(): SnipDisplay[] {
    const primary = screen.getPrimaryDisplay().id
    const all = screen.getAllDisplays()
    const list = pixelRects(
      all.map((d, i) => ({
        id: String(d.id),
        label: d.label || `Screen ${i + 1}`,
        bounds: { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height },
        scale: d.scaleFactor,
        primary: d.id === primary
      })),
      process.platform === 'win32'
        ? (r) => {
            const p = screen.dipToScreenRect(null, { x: r.x, y: r.y, width: r.w, height: r.h })
            return { x: p.x, y: p.y, w: p.width, h: p.height }
          }
        : undefined
    )
    return ordered(list)
  }

  /** The screens, numbered from the left, for the menu and `sb screenshot --list`. */
  screens(): (SnipScreen & { here: boolean })[] {
    const ds = this.displays()
    const here = displayAt(ds, this.pointer())?.id
    return ds.map((d, i) => ({ n: i + 1, id: d.id, label: d.label, w: d.px.w, h: d.px.h, primary: d.primary, here: d.id === here }))
  }

  /** Where the pointer is, in desktop pixels. */
  private pointer(): Point {
    const p = screen.getCursorScreenPoint()
    if (process.platform === 'win32') return screen.dipToScreenPoint(p)
    // Elsewhere pixels are points × the largest scale (pixelRects).
    const k = Math.max(1, ...screen.getAllDisplays().map((x) => x.scaleFactor))
    return { x: p.x * k, y: p.y * k }
  }

  /** Take a screenshot. Resolves when it's saved, cancelled or failed; one at a time. */
  async take(req: SnipRequest): Promise<SnipResult> {
    if (this.busy) return { error: 'A screenshot is already being taken.' }
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
      return this.report(req, null, { error: 'Switchboard needs Screen Recording: allow it in System Settings → Privacy & Security, then try again.' })
    }
    this.busy = true
    const asked = performance.now()
    // The window you were in, if it's showing: the result is said there. Otherwise a small note on the screen.
    const f = BrowserWindow.getFocusedWindow()
    const focused = f && f.isVisible() && !f.isMinimized() ? f : null
    const hidden = req.include ? [] : this.hideOurs()
    try {
      await wait((req.delay ?? 0) * 1000 + (hidden.length ? SETTLE_MS : 0))
      const displays = this.displays()
      const t = targetRect(req.target, displays, this.pointer())
      if (!t) return this.report(req, focused, { error: req.target.kind === 'nth' ? `There's no screen ${req.target.n}. sb screenshot --list shows them.` : 'That screen isn’t connected now.' })
      const used = displays.filter((d) => t.ids.includes(d.id))
      const images = await this.capture(used)
      const captured = performance.now()
      let rect: Rect | null = t.rect
      if (req.target.kind === 'area') {
        rect = await this.select(used, images, () => (this.lastTiming = { asked, captured, shown: performance.now() }))
        if (!rect) return { cancelled: true }
      } else if (req.area) {
        rect = areaIn(t.rect, req.area)
        if (!rect) return this.report(req, focused, { error: `--area must be inside the ${t.rect.w}×${t.rect.h} picture.` })
      }
      const img = this.cut(rect, used, images)
      const png = img.toPNG()
      if (req.copy) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
      const file = this.save(png, req.save ?? 'pictures')
      const size = img.getSize()
      return this.report(req, focused, { path: file, w: size.width, h: size.height }, img)
    } catch (e) {
      diag.error('snip', e)
      return this.report(req, focused, { error: `The screenshot failed: ${(e as Error).message}` })
    } finally {
      this.restore(hidden, focused)
      this.busy = false
    }
  }

  /** Say how it went: in the window that had focus, or in a small note on the screen. */
  private report(req: SnipRequest, focused: BrowserWindow | null, r: SnipResult, img?: NativeImage): SnipResult {
    if (!req.toast) return r
    const done: SnipDone = { ...r, thumb: img ? thumbOf(img) : undefined }
    if (focused && !focused.isDestroyed() && !this.isOurs(focused)) this.hooks.notify(focused, done)
    else void this.showToast(done)
    return r
  }

  // ── Switchboard out of the way ──────────────────────────────────────────────

  private isOurs(w: BrowserWindow): boolean {
    return w === this.toastWin || [...this.overlays.values()].some((o) => o.win === w)
  }

  /** Hide every Switchboard window on screen. Clear first: Windows fades a hidden window out, a clear one goes at once. */
  private hideOurs(): { w: BrowserWindow; opacity: number }[] {
    const out: { w: BrowserWindow; opacity: number }[] = []
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed() || !w.isVisible() || w.isMinimized() || this.isOurs(w) || this.hooks.isOwn?.(w)) continue
      out.push({ w, opacity: w.getOpacity() })
      w.setOpacity(0)
      w.hide()
    }
    this.closeToast()
    return out
  }

  /** Put them back where they were without taking focus, then give it back to the window that had it. */
  private restore(list: { w: BrowserWindow; opacity: number }[], focused: BrowserWindow | null): void {
    for (const { w, opacity } of list) {
      if (w.isDestroyed()) continue
      w.showInactive()
      w.setOpacity(opacity)
    }
    // The overlay had the keyboard, or the window was hidden: either way it goes back to the one you were in.
    if (focused && !focused.isDestroyed() && focused.isVisible()) focused.focus()
  }

  // ── Capture ─────────────────────────────────────────────────────────────────

  /**
   * Each monitor's picture at its own pixel size. Chromium fits every thumbnail into one size, so
   * monitors of different sizes are asked for separately (in parallel): asking all for the largest
   * would scale the smaller ones up.
   */
  private async capture(ds: SnipDisplay[]): Promise<Map<string, NativeImage>> {
    const groups = new Map<string, SnipDisplay[]>()
    for (const d of ds) groups.set(`${d.px.w}x${d.px.h}`, [...(groups.get(`${d.px.w}x${d.px.h}`) ?? []), d])
    const out = new Map<string, NativeImage>()
    await Promise.all(
      [...groups.values()].map(async (g) => {
        const size = { width: g[0]!.px.w, height: g[0]!.px.h }
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
        for (const d of g) {
          const s = sources.find((x) => x.display_id === d.id) ?? (sources.length === 1 && ds.length === 1 ? sources[0] : undefined)
          if (!s || s.thumbnail.isEmpty()) throw new Error(`couldn’t capture ${d.label}`)
          let img = s.thumbnail
          const got = img.getSize()
          // A Mac reports points; its picture is pixels. Either way, the picture must be the rectangle's size.
          if (got.width !== d.px.w || got.height !== d.px.h) img = img.resize({ width: d.px.w, height: d.px.h, quality: 'best' })
          out.set(d.id, img)
        }
      })
    )
    return out
  }

  /** The part `rect` covers, from one monitor's picture or several. */
  private cut(rect: Rect, ds: SnipDisplay[], images: Map<string, NativeImage>): NativeImage {
    const pieces = piecesFor(rect, ds)
    const only = pieces.length === 1 ? pieces[0]! : undefined
    if (only && only.dx === 0 && only.dy === 0 && only.src.w === rect.w && only.src.h === rect.h) {
      const img = images.get(only.id)!
      const s = img.getSize()
      return only.src.x === 0 && only.src.y === 0 && only.src.w === s.width && only.src.h === s.height ? img : img.crop({ x: only.src.x, y: only.src.y, width: only.src.w, height: only.src.h })
    }
    const parts = pieces.map((piece) => {
      const img = images.get(piece.id)!
      const s = img.getSize()
      return { piece, from: { data: new Uint8Array(img.toBitmap()), w: s.width, h: s.height } }
    })
    const b = compose(parts, rect.w, rect.h)
    return nativeImage.createFromBitmap(Buffer.from(b.data.buffer, b.data.byteOffset, b.data.byteLength), { width: rect.w, height: rect.h })
  }

  private save(png: Buffer, where: 'pictures' | 'temp'): string {
    const dir = where === 'temp' ? path.join(app.getPath('userData'), 'snips') : path.join(app.getPath('pictures'), 'Switchboard')
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date()
    let n = 0
    while (fs.existsSync(path.join(dir, snipName(now, n)))) n++
    const file = path.join(dir, snipName(now, n))
    fs.writeFileSync(file, png)
    return file
  }

  /** Files `sb screenshot --out` didn't come back for. */
  private sweepTemp(): void {
    const dir = path.join(app.getPath('userData'), 'snips')
    try {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f)
        if (Date.now() - fs.statSync(p).mtimeMs > TMP_MS) fs.rmSync(p, { force: true })
      }
    } catch {
      /* none yet */
    }
  }

  // ── Selecting an area ───────────────────────────────────────────────────────

  /** Show the frozen screens and wait for a rectangle (desktop pixels), or null for Esc. */
  private async select(ds: SnipDisplay[], images: Map<string, NativeImage>, shown: () => void): Promise<Rect | null> {
    clearTimeout(this.idleTimer)
    const within = union(ds.map((d) => d.px))
    const result = new Promise<Rect | null>((resolve) => {
      this.sel = { displays: ds, images, within, start: null, rect: null, done: resolve }
    })
    const here = displayAt(ds, this.pointer())?.id
    const overlays = await Promise.all(ds.map((d) => this.overlayFor(d)))
    // Each window shows its monitor's still; it says when the picture is drawn, then all appear together.
    await Promise.all(
      overlays.map(
        (o) =>
          new Promise<void>((resolve) => {
            const img = images.get(o.d.id)!
            const jpeg = img.toJPEG(88)
            o.ready = false
            const onReady = (e: Electron.IpcMainEvent): void => {
              if (e.sender !== o.win.webContents) return
              ipcMain.removeListener('snip:ready', onReady)
              resolve()
            }
            ipcMain.on('snip:ready', onReady)
            o.win.webContents.send('snip:show', { image: jpeg, w: o.d.bounds.w, h: o.d.bounds.h, label: o.d.label, hint: o.d.id === here, dark: nativeTheme.shouldUseDarkColors })
            setTimeout(() => (ipcMain.removeListener('snip:ready', onReady), resolve()), 3000)
          })
      )
    )
    if (!this.sel) return null
    for (const o of overlays) {
      o.win.setBounds({ x: o.d.bounds.x, y: o.d.bounds.y, width: o.d.bounds.w, height: o.d.bounds.h })
      if (o.d.id === here) continue
      o.win.showInactive()
      o.ready = true
    }
    const main = overlays.find((o) => o.d.id === here) ?? overlays[0]!
    main.win.show()
    // Windows lets an app take the foreground after its own input (the hotkey or the click counts).
    if (process.platform === 'win32') {
      main.win.setAlwaysOnTop(true, 'screen-saver')
    }
    main.win.focus()
    main.ready = true
    // A window created on one monitor and moved to another with a different scale can come out the wrong size: set it again.
    for (const o of overlays) o.win.setBounds({ x: o.d.bounds.x, y: o.d.bounds.y, width: o.d.bounds.w, height: o.d.bounds.h })
    this.broadcast()
    shown()
    const r = await result
    for (const o of overlays) if (!o.win.isDestroyed()) o.win.hide()
    this.sel = null
    this.idleTimer = setTimeout(() => this.dropOverlays(), KEEP_MS)
    // The overlays must be off the screen before anything else happens (a capture right after would see them).
    await wait(30)
    return r
  }

  private async overlayFor(d: SnipDisplay): Promise<Overlay> {
    const have = this.overlays.get(d.id)
    if (have && !have.win.isDestroyed()) {
      have.d = d
      return have
    }
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.w,
      height: d.bounds.h,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      roundedCorners: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#000000',
      title: 'Select an area',
      webPreferences: { preload: this.paths.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.setMenu(null)
    const o: Overlay = { win, d, ready: false }
    this.overlays.set(d.id, o)
    win.on('closed', () => this.overlays.get(d.id)?.win === win && this.overlays.delete(d.id))
    // Another app taking the keyboard (Alt+Tab) is the same as Esc: a frozen screen must never stay up
    // without it. One of Switchboard's own windows taking it gives it back.
    win.on('blur', () =>
      setTimeout(() => {
        if (!this.sel) return
        const f = BrowserWindow.getFocusedWindow()
        if (f && this.isOurs(f)) return
        if (f) return void (!win.isDestroyed() && win.isVisible() && win.focus())
        this.end(null)
      }, 300)
    )
    await this.paths.load(win, 'overlay')
    return o
  }

  private dropOverlays(): void {
    if (this.sel) return
    clearTimeout(this.idleTimer)
    for (const o of this.overlays.values()) if (!o.win.isDestroyed()) o.win.destroy()
    this.overlays.clear()
  }

  private overlayOf(sender: Electron.WebContents): Overlay | undefined {
    return [...this.overlays.values()].find((o) => o.win.webContents === sender)
  }

  /** A point an overlay reports (its own points) as desktop pixels. Outside its window (a drag onto the next monitor) the pointer itself says. */
  private pointOf(o: Overlay, p: unknown): Point | null {
    const q = p as Point | null
    if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y)) return null
    const inside = q.x >= 0 && q.y >= 0 && q.x <= o.d.bounds.w && q.y <= o.d.bounds.h
    return inside || !this.sel ? toDesktop(o.d, q) : this.pointer()
  }

  private clampToDesktop(p: Point): Point {
    const w = this.sel!.within
    return { x: Math.max(w.x, Math.min(w.x + w.w, p.x)), y: Math.max(w.y, Math.min(w.y + w.h, p.y)) }
  }

  private onEvent(sender: Electron.WebContents, kind: unknown, p: unknown): void {
    const o = this.overlayOf(sender)
    const s = this.sel
    if (!o || !s) return
    switch (kind) {
      case 'down': {
        const at = this.pointOf(o, p)
        if (!at) return
        s.start = this.clampToDesktop(at)
        s.rect = null
        return this.broadcast(true)
      }
      case 'move': {
        if (!s.start) return
        const at = this.pointOf(o, p)
        if (!at) return
        s.rect = fromCorners(s.start, this.clampToDesktop(at))
        return this.broadcast(true)
      }
      case 'up': {
        if (!s.start) return
        const at = this.pointOf(o, p)
        const start = s.start
        s.start = null
        const r = at ? fromCorners(start, this.clampToDesktop(at)) : s.rect
        // A click, not a drag: the whole monitor under it.
        if (!r || (r.w < CLICK_PX && r.h < CLICK_PX)) return this.end(displayAt(s.displays, start)!.px)
        s.rect = r
        return this.broadcast()
      }
      case 'confirm': {
        // Enter or a double-click: what's selected, else the monitor this overlay covers (or the one clicked).
        const at = this.pointOf(o, p)
        if (s.rect && s.rect.w > 0 && s.rect.h > 0) return this.end(s.rect)
        return this.end((at ? displayAt(s.displays, at) : undefined)?.px ?? o.d.px)
      }
      case 'cancel':
        return this.end(null)
      case 'nudge': {
        const k = p as { key?: unknown; shift?: unknown; ctrl?: unknown } | null
        if (!k || typeof k.key !== 'string' || !/^Arrow(Left|Right|Up|Down)$/.test(k.key)) return
        // With nothing selected, arrows start from a box in the middle of this monitor.
        const from = s.rect ?? { x: o.d.px.x + Math.round(o.d.px.w / 4), y: o.d.px.y + Math.round(o.d.px.h / 4), w: Math.round(o.d.px.w / 2), h: Math.round(o.d.px.h / 2) }
        s.rect = s.rect ? nudge(from, k.key, { shift: k.shift === true, ctrl: k.ctrl === true }, s.within) : from
        return this.broadcast(false, true)
      }
    }
  }

  /** Every overlay draws its part of the selection; the one with the rectangle's lower-right corner gets the size and the buttons. */
  private broadcast(dragging = false, keyboard = false): void {
    const s = this.sel
    if (!s) return
    const corner = s.rect ? displayAt(s.displays, { x: s.rect.x + s.rect.w - 1, y: s.rect.y + s.rect.h - 1 })?.id : undefined
    for (const o of this.overlays.values()) {
      if (o.win.isDestroyed() || !s.displays.some((d) => d.id === o.d.id)) continue
      o.win.webContents.send('snip:sel', {
        rect: s.rect ? toLocal(o.d, s.rect) : null,
        size: s.rect ? { w: s.rect.w, h: s.rect.h } : null,
        owner: corner === o.d.id,
        dragging,
        keyboard
      })
    }
  }

  private end(r: Rect | null): void {
    const s = this.sel
    if (!s) return
    s.done(r && r.w > 0 && r.h > 0 ? r : null)
  }

  // ── The note afterwards ─────────────────────────────────────────────────────

  private async showToast(d: SnipDone): Promise<void> {
    this.closeToast()
    const at = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const w = 360
    const h = d.error ? 92 : 300
    const win = new BrowserWindow({
      x: at.x + at.width - w - 16,
      y: at.y + at.height - h - 16,
      width: w,
      height: h,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      show: false,
      transparent: true,
      hasShadow: false,
      webPreferences: { preload: this.paths.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
    }) as BrowserWindow & { file?: string }
    win.file = d.path
    win.setAlwaysOnTop(true, 'pop-up-menu')
    this.toastWin = win
    win.on('closed', () => this.toastWin === win && (this.toastWin = null))
    await this.paths.load(win, 'toast')
    if (win.isDestroyed()) return
    win.webContents.send('snip:toast', { ...d, dark: nativeTheme.shouldUseDarkColors })
    win.showInactive()
    this.closeToastLater(d.error ? 6000 : 7000)
  }

  private closeToastLater(ms: number): void {
    clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => this.closeToast(), ms)
  }

  private closeToast(): void {
    clearTimeout(this.toastTimer)
    const w = this.toastWin
    this.toastWin = null
    if (w && !w.isDestroyed()) w.destroy()
  }

  close(): void {
    this.end(null)
    this.closeToast()
    this.dropOverlays()
  }
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** A small picture for the note: at most 640×400, which shows at half that on a sharp screen. */
function thumbOf(img: NativeImage): string {
  const s = img.getSize()
  const t = s.width > 640 || s.height > 400 ? img.resize(s.width / 640 > s.height / 400 ? { width: 640, quality: 'good' } : { height: 400, quality: 'good' }) : img
  return t.toDataURL()
}
