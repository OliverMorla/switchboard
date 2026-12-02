import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, desktopCapturer, dialog, ipcMain, screen } from 'electron'
import type { DesktopLink } from './link'
import type { ScreenDisplay, ScreenInput, ShotMeta } from '../shared/protocol'
import { inputSupported, moveCursorTo, sendInput, warmInput } from './input'

interface Prefs {
  screenDevices?: { id: string; name: string; at: number }[]
}

/**
 * Sharing this computer's screen with a phone. A small bar at the top of the screen says
 * who is watching and stops it in one click; the frames are captured by that same bar.
 */
export class ScreenShare {
  private win: BrowserWindow | null = null
  device: { id: string; name: string } | null = null
  /** Electron display id of the monitor being shared. */
  private display?: string
  /** Reports where the pointer is, so the phone can draw it without waiting for a frame. */
  private cursorTimer?: NodeJS.Timeout
  private lastCursor = ''

  constructor(
    private link: DesktopLink,
    private prefsFile: string,
    private paths: { preload: string; load: (w: BrowserWindow) => Promise<void> },
    private onChange: () => void
  ) {
    link.on('screenStart', (d) => void this.start(d))
    link.on('screenStop', () => this.stop(false))
    link.on('screenAck', () => this.win?.webContents.send('cap:ack'))
    link.on('screenInput', (e) => {
      if (!this.win || !inputSupported) return
      if (e.k === 'to') this.pointTo(e.x, e.y)
      else sendInput(e)
    })
    link.on('screenPick', (id) => void this.pick(id))
    ipcMain.on('cap:frame', (e, buf: ArrayBuffer) => {
      if (this.win && e.sender === this.win.webContents) this.link.sendBinary(Buffer.from(buf))
    })
    ipcMain.on('cap:started', (e) => {
      if (this.win && e.sender === this.win.webContents) this.link.send({ t: 'screenState', viewing: true, displays: displayList(), display: this.display })
    })
    ipcMain.on('cap:stop', (e) => {
      if (this.win && e.sender === this.win.webContents) this.stop(true)
    })
    ipcMain.on('cap:error', (e, msg: string) => {
      if (!this.win || e.sender !== this.win.webContents) return
      this.link.send({ t: 'screenState', viewing: false, error: String(msg).slice(0, 200) })
      this.stop(false)
    })
  }

  private prefs(): Prefs {
    try {
      return JSON.parse(fs.readFileSync(this.prefsFile, 'utf8'))
    } catch {
      return {}
    }
  }

  private savePrefs(p: Prefs): void {
    fs.mkdirSync(path.dirname(this.prefsFile), { recursive: true })
    fs.writeFileSync(this.prefsFile, JSON.stringify({ ...this.prefs(), ...p }, null, 2))
  }

  devices(): { id: string; name: string; at: number }[] {
    return this.prefs().screenDevices ?? []
  }

  forget(id: string): void {
    this.savePrefs({ screenDevices: this.devices().filter((d) => d.id !== id) })
  }

  async start(device: { id: string; name: string }): Promise<void> {
    this.stop(false)
    const known = this.devices().some((d) => d.id === device.id)
    if (!known) {
      const r = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Allow once', 'Always allow this device', "Don't allow"],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        title: 'Switchboard',
        message: `${device.name} wants to see and control this screen`,
        detail: inputSupported
          ? 'It will see everything on screen and can use the mouse and keyboard. A bar at the top of the screen shows while it watches; click Stop there to end it.'
          : 'It will see everything on screen. A bar at the top of the screen shows while it watches; click Stop there to end it.'
      })
      if (r.response === 2) return this.link.send({ t: 'screenState', viewing: false, error: 'Not allowed on the computer.' })
      if (r.response === 1) this.savePrefs({ screenDevices: [...this.devices(), { ...device, at: Date.now() }] })
    }

    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    const primary = screen.getPrimaryDisplay()
    const source = sources.find((s) => s.display_id === String(primary.id)) ?? sources[0]
    if (!source) return this.link.send({ t: 'screenState', viewing: false, error: 'No screen to share.' })
    this.display = source.display_id || String(primary.id)

    const w = 360
    const win = new BrowserWindow({
      width: w,
      height: 44,
      x: Math.round(primary.workArea.x + (primary.workArea.width - w) / 2),
      y: primary.workArea.y + 10,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      show: false,
      backgroundColor: '#0a0a0a',
      roundedCorners: true,
      webPreferences: { preload: this.paths.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true)
    this.win = win
    this.device = device
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null
        this.device = null
        this.onChange()
      }
    })
    await this.paths.load(win)
    win.showInactive()
    win.webContents.send('cap:start', { sourceId: source.id, device: device.name })
    warmInput()
    this.lastCursor = ''
    clearInterval(this.cursorTimer)
    this.cursorTimer = setInterval(() => this.reportCursor(), 33)
    this.onChange()
  }

  /** Show another monitor, and bring the pointer there so the trackpad works on it. */
  private async pick(id: string): Promise<void> {
    if (!this.win) return
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    const source = sources.find((s) => s.display_id === id)
    const d = screen.getAllDisplays().find((x) => String(x.id) === id)
    if (!source || !d || !this.win) return
    this.display = id
    this.win.webContents.send('cap:switch', { sourceId: source.id })
    if (inputSupported) {
      const mid = { x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y + d.bounds.height / 2 }
      const phys = process.platform === 'win32' ? screen.dipToScreenPoint(mid) : mid
      moveCursorTo(phys.x, phys.y)
    }
    this.link.send({ t: 'screenState', viewing: true, displays: displayList(), display: id })
  }

  private shared(): Electron.Display | undefined {
    return screen.getAllDisplays().find((x) => String(x.id) === this.display) ?? screen.getPrimaryDisplay()
  }

  /** The phone's pointer, as fractions of the shared monitor: an absolute spot, so Windows' own acceleration doesn't apply on top of the phone's. */
  private pointTo(fx: number, fy: number): void {
    const d = this.shared()
    if (!d || !Number.isFinite(fx) || !Number.isFinite(fy)) return
    const c = (n: number): number => Math.max(0, Math.min(0.9999, n))
    const dip = { x: d.bounds.x + c(fx) * d.bounds.width, y: d.bounds.y + c(fy) * d.bounds.height }
    const phys = process.platform === 'win32' ? screen.dipToScreenPoint(dip) : dip
    moveCursorTo(phys.x, phys.y)
  }

  private reportCursor(): void {
    const d = this.shared()
    if (!this.win || !d) return
    const p = screen.getCursorScreenPoint()
    const x = Math.round(((p.x - d.bounds.x) / d.bounds.width) * 1e4) / 1e4
    const y = Math.round(((p.y - d.bounds.y) / d.bounds.height) * 1e4) / 1e4
    const key = `${x},${y}`
    if (key === this.lastCursor) return
    this.lastCursor = key
    this.link.send({ t: 'screenCursor', x, y })
  }

  stop(tellHub: boolean): void {
    clearInterval(this.cursorTimer)
    const w = this.win
    this.win = null
    this.device = null
    if (w && !w.isDestroyed()) w.destroy()
    if (tellHub) this.link.send({ t: 'screenState', viewing: false, error: 'Stopped on the computer.' })
    this.onChange()
  }
}

/** The monitors, left to right, for the viewer's picker. */
function displayList(): ScreenDisplay[] {
  const primary = screen.getPrimaryDisplay().id
  return screen
    .getAllDisplays()
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => ({
      id: String(d.id),
      label: d.label || `Display ${i + 1}`,
      width: Math.round(d.size.width * d.scaleFactor),
      height: Math.round(d.size.height * d.scaleFactor),
      primary: d.id === primary
    }))
}

/**
 * One still of the main screen as base64 PNG, scaled down to `maxWidth` when given, with how
 * its points map back to physical screen pixels (so an agent can click what it sees).
 */
export async function captureScreen(maxWidth?: number): Promise<{ data: string; meta: ShotMeta }> {
  const d = screen.getPrimaryDisplay()
  const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
  const s = sources.find((x) => x.display_id === String(d.id)) ?? sources[0]
  if (!s || s.thumbnail.isEmpty()) throw new Error("Couldn't capture the screen.")
  let img = s.thumbnail
  const full = img.getSize()
  if (maxWidth && full.width > maxWidth) img = img.resize({ width: maxWidth, quality: 'good' })
  const out = img.getSize()
  const origin = process.platform === 'win32' ? screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y }) : { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor }
  return {
    data: img.toPNG().toString('base64'),
    meta: { w: out.width, h: out.height, ox: origin.x, oy: origin.y, sx: full.width / out.width, sy: full.height / out.height }
  }
}

/** An agent's mouse or keyboard action, already in physical pixels. Windows only. */
export function agentInput(i: { x?: number; y?: number; e?: ScreenInput }): void {
  if (!inputSupported) return
  if (typeof i.x === 'number' && typeof i.y === 'number') moveCursorTo(i.x, i.y)
  if (i.e) sendInput(i.e)
}
