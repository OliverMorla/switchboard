import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Notification, powerMonitor, screen, shell, systemPreferences } from 'electron'
import type { DesktopLink } from './link'
import type { PadSupport, ScreenDisplay, ScreenInput, ShotMeta, StreamStart } from '../shared/protocol'
import { cleanSignal, isPadState, isScreenInput } from '../shared/stream'
import { inputSupported, moveCursorTo, onCursorShape, onInputBlocked, probeForeground, restoreCursor, sendInput, setCursorHidden, warmInput, watchCursorShape } from './input'
import { movedByOther, type CursorShape } from '../shared/cursor'
import { protectedWindow, type ProtectedWindow } from '../shared/win-integrity'
import { virtualRects } from '../shared/host-input'
import { padSupport, Pads } from './gamepad'
import { hostDismiss, hostLive, hostPublic } from './host'
import { diag } from './hub/diag'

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
  /** The capture source being sent, so the capture can start again on the same monitor. */
  private sourceId = ''
  /**
   * Direct mouse mode (shared/cursor.ts): the viewer wants this computer's pointer out of the picture
   * while it drives (`hideWanted`); `hidden` is whether it is blank now. Something else moving the
   * pointer (someone at this desk, an app) shows it again until the viewer's next move.
   */
  private hideWanted = false
  private hidden = false
  /** Where the viewer last put the pointer (screen points) and when, to tell its moves from others'. */
  private put: { x: number; y: number; t: number } | null = null
  private shape: CursorShape = 'arrow'
  private refreshTimer?: NodeJS.Timeout
  /** Written while the pointer is blank, so a start after a crash puts the person's pointer back. */
  private readonly blankMark: string
  /** Controllers on the viewer, as virtual Xbox pads here. */
  private pads = new Pads()
  private padState: PadSupport = 'unsupported'
  /**
   * The device that was just watching, let back in without asking until `until`: a phone that
   * slept or lost its connection asks for the screen again by itself. Not after Stop on this computer.
   */
  private recent?: { id: string; until: number }
  /** The monitor each device watched last, while Switchboard runs: coming back shows it again. */
  private lastDisplay = new Map<string, string>()

  constructor(
    private link: DesktopLink,
    private prefsFile: string,
    private paths: { preload: string; load: (w: BrowserWindow) => Promise<void> },
    private onChange: () => void
  ) {
    this.blankMark = path.join(path.dirname(prefsFile), 'pointer-blank')
    if (fs.existsSync(this.blankMark)) {
      restoreCursor()
      fs.rmSync(this.blankMark, { force: true })
    }
    onCursorShape((shape) => {
      this.shape = shape
      this.lastCursor = ''
      this.reportCursor()
    })
    link.on('screenStart', (d, stream, trusted) => void this.start(d, stream, trusted))
    link.on('screenSignal', (sig) => this.win?.webContents.send('cap:signal', sig))
    link.on('screenStop', (byViewer) => this.stop(false, byViewer))
    link.on('screenForget', (id) => typeof id === 'string' && this.forget(id))
    link.on('screenForgetAll', () => this.savePrefs({ screenDevices: [] }))
    link.on('screenAck', () => this.win?.webContents.send('cap:ack'))
    link.on('screenInput', (e) => this.input(e))
    // Straight from the viewer over the peer connection, so checked here as well as in the hub.
    ipcMain.on('cap:input', (e, raw: unknown) => {
      if (this.win && e.sender === this.win.webContents && isScreenInput(raw)) this.input(raw)
    })
    ipcMain.on('cap:signal', (e, raw: unknown) => {
      const sig = this.win && e.sender === this.win.webContents ? cleanSignal(raw) : null
      if (sig) this.link.send({ t: 'screenSignal', s: sig })
    })
    ipcMain.on('cap:pad', (e, raw: unknown) => {
      if (this.win && e.sender === this.win.webContents && inputSupported && isPadState(raw)) this.pads.update(raw)
    })
    ipcMain.on('cap:padOff', (e, i: unknown) => {
      if (this.win && e.sender === this.win.webContents && typeof i === 'number') this.pads.unplug(i)
    })
    // Windows' lock screen is on a secure desktop capture can't see: say so, even without Switchboard Host.
    powerMonitor.on('lock-screen', () => this.setLocked(true))
    powerMonitor.on('unlock-screen', () => this.setLocked(false))
    // Windows refused to move the pointer: find out what's in front now, not at the next look.
    onInputBlocked(() => {
      if (this.win && !this.guarded) void this.lookAtFront()
    })
    this.pads.onRumble = (i, large, small) => this.win?.webContents.send('cap:rumble', { i, large, small })
    this.pads.onMissing = () => {
      this.padState = 'driver'
      this.announce()
    }
    link.on('screenPick', (id) => void this.pick(id))
    link.on('screenDismiss', () => void this.dismiss())
    link.on('screenClipIn', (text, paste) => this.clipIn(text, paste))
    link.on('screenFile', (f) => this.received(f))
    ipcMain.on('cap:frame', (e, buf: ArrayBuffer) => {
      if (this.win && e.sender === this.win.webContents) this.link.sendBinary(Buffer.from(buf))
    })
    ipcMain.on('cap:started', (e, o?: { rtc?: boolean; audio?: boolean }) => {
      if (!this.win || e.sender !== this.win.webContents) return
      this.rtc = o?.rtc === true
      this.audio = o?.audio === true
      this.announce()
    })
    ipcMain.on('cap:stop', (e) => {
      if (this.win && e.sender === this.win.webContents) this.stop(true)
    })
    ipcMain.on('cap:error', (e, msg: string) => {
      if (!this.win || e.sender !== this.win.webContents) return
      diag.warn('screen', 'capture failed', { error: String(msg).slice(0, 200), locked: this.locked, secure: this.secure })
      // Windows won't let capture see the lock, sign-in or UAC screen. With Switchboard Host the viewer
      // is shown those through Host instead, and capture starts again once the normal desktop is back.
      if ((this.locked || this.secure) && hostPublic()) return this.waitForDesktop()
      // Without Host a locked screen can't be shown at all (nor a Mac's, ever): say so.
      this.link.send({ t: 'screenState', viewing: false, error: this.locked ? lockedError() : String(msg).slice(0, 200) })
      this.stop(false)
    })
  }

  private rtc = false
  private audio = false
  /** A lock screen, sign-in screen or admin prompt is up (seen by Switchboard Host; capture can't show those). */
  private secure = false
  /** The computer is locked (from the system, which says so with or without Switchboard Host). */
  private locked = false
  /**
   * The window in front runs above our integrity level (Windows' passkey dialog, an admin app), so
   * Windows drops the viewer's mouse and keys without a word. The viewer says so instead of freezing.
   */
  private guarded: ProtectedWindow | null = null
  private looking = false
  /** Switchboard Host is running and can close Windows' passkey and sign-in dialogs (Host 0.5.21 and later). */
  private canDismiss = false

  /** Is the window in front out of our input's reach? Tell the viewer when that changes. */
  private async lookAtFront(): Promise<void> {
    if (!inputSupported || this.looking) return
    this.looking = true
    try {
      const fg = await probeForeground()
      // No answer (the helper is starting): keep what we knew.
      if (fg === null || !this.win) return
      const now = protectedWindow(fg)
      if (JSON.stringify(now) === JSON.stringify(this.guarded)) return
      // A drag or a key held into it would stay down on the computer: let go of everything.
      if (now && !this.guarded) this.release()
      this.guarded = now
      this.announce()
    } finally {
      this.looking = false
    }
  }
  /**
   * Mouse buttons and keys the viewer pressed and hasn't let go of yet. A connection that drops
   * mid-drag or mid-key would leave them down on this computer; `release` (and every stop and start)
   * lets go of them.
   */
  private held = { buttons: new Set<'left' | 'right' | 'middle' | 'back' | 'forward'>(), keys: new Map<string, { sc: number; ext?: boolean }>() }
  /** Counts starts and stops: a start whose dialog or loading outlived a newer start or a stop gives up. */
  private gen = 0

  private setLocked(on: boolean): void {
    if (this.locked === on) return
    this.locked = on
    this.announce()
    this.resumeIfDesktop()
  }

  /**
   * What starts capture in the screen bar, kept so it can start again. `paused`: capture is waiting for
   * the normal desktop to come back (it couldn't start on the lock, sign-in or UAC screen).
   */
  private capStart: { sourceId: string; device: string; size: { w: number; h: number }; stream?: StreamStart; platform: NodeJS.Platform } | null = null
  private paused = false

  /** The viewer watches through Switchboard Host until the normal desktop is back; capture starts then. */
  private waitForDesktop(): void {
    if (!this.win) return
    this.paused = true
    this.announce()
  }

  /** The normal desktop is back (unlocked, or Host says the secure screen closed): start the capture that waited. */
  private resumeIfDesktop(): void {
    if (!this.paused || this.locked || this.secure || !this.win || !this.capStart) return
    this.paused = false
    diag.info('screen', 'the desktop is back: capture starts')
    this.win.webContents.send('cap:start', { ...this.capStart, sourceId: this.sourceId, size: sizeOf(this.display) })
  }

  private release(): void {
    if (!inputSupported) return this.held.buttons.clear(), this.held.keys.clear()
    for (const b of this.held.buttons) sendInput({ k: 'button', b, down: false })
    for (const k of this.held.keys.values()) sendInput({ k: 'kb', sc: k.sc, ext: k.ext, down: false })
    this.held.buttons.clear()
    this.held.keys.clear()
  }
  private watchTimer?: NodeJS.Timeout
  /** The clipboard as last seen or set here, so changes go to the viewer once and its own text doesn't echo back. */
  private clipText = ''
  private clipFile = ''

  /** What `control` the viewer was last told, so a change (Accessibility allowed on a Mac) is told again. */
  private control = false

  /**
   * Can the viewer drive this computer? On a Mac, only once Accessibility allows Switchboard to post
   * events; `ask` shows macOS's own prompt for it when it doesn't yet.
   */
  private canControl(ask = false): boolean {
    if (!inputSupported) return false
    return process.platform !== 'darwin' || systemPreferences.isTrustedAccessibilityClient(ask)
  }

  /** Tell the viewer what it's watching and what works here. */
  private announce(): void {
    this.control = this.canControl()
    if (this.win)
      this.link.send({
        t: 'screenState',
        viewing: true,
        control: this.control,
        displays: displayList(),
        display: this.display,
        rtc: this.rtc,
        audio: this.audio,
        pads: this.padState,
        secure: this.secure || this.locked,
        ...(this.guarded ? { guarded: this.guarded } : {}),
        ...(this.guarded && this.canDismiss && (this.guarded.kind === 'passkey' || this.guarded.kind === 'credentials') ? { dismiss: true } : {})
      })
  }

  /** While shared: notice secure screens (through Switchboard Host) and clipboard changes. */
  private watch(): void {
    clearInterval(this.watchTimer)
    this.secure = false
    this.guarded = null
    void this.lookAtFront()
    void clipboard
      .readText()
      .then((t) => (this.clipText = t))
      .catch(() => {})
    void copiedFile()
      .then((f) => (this.clipFile = f))
      .catch(() => {})
    const host = hostPublic()
    let busy = false
    this.watchTimer = setInterval(async () => {
      if (!this.win || busy) return
      busy = true
      try {
        await this.lookAtFront()
        if (host) {
          const live = await hostLive(host.port)
          const secure = !!live?.secure
          const canDismiss = live?.dismiss === true && live.helper === true
          if (secure !== this.secure || canDismiss !== this.canDismiss) {
            this.secure = secure
            this.canDismiss = canDismiss
            this.announce()
            this.resumeIfDesktop()
          }
        }
        // Accessibility allowed (or taken away) on the Mac while it's shared: the viewer can drive now.
        if (this.canControl() !== this.control) this.announce()
        const text = await clipboard.readText()
        if (text !== this.clipText) {
          this.clipText = text
          if (text && text.length <= 1_000_000) this.link.send({ t: 'screenClipOut', text })
        }
        const file = await copiedFile()
        if (file !== this.clipFile) {
          this.clipFile = file
          if (file) this.link.send({ t: 'screenClipOut', files: await copiedFiles(file) })
        }
      } catch {
        /* the clipboard was busy; look again next time */
      } finally {
        busy = false
      }
    }, 700)
  }

  /** The viewer asked to close Windows' passkey or sign-in dialog in front: Switchboard Host does it. */
  private async dismiss(): Promise<void> {
    if (!this.win) return
    const r = await hostDismiss(hostPublic()?.port)
    this.link.send({ t: 'screenDismissed', ...('error' in r ? { error: r.error } : { closed: r.closed }) })
    await this.lookAtFront()
  }

  /** Text from the viewer: onto this clipboard, and pasted where the cursor is when asked. */
  private clipIn(text: string, paste: boolean): void {
    if (!this.win) return
    this.clipText = text
    void clipboard.writeText(text).then(() => {
      if (paste && inputSupported) sendInput({ k: 'key', key: 'v', mods: ['ctrl'] })
    })
  }

  /** A file the viewer sent was saved: say so, and show it in its folder on a click. */
  private received(f: { name: string; path: string; from: string }): void {
    if (!Notification.isSupported()) return
    const n = new Notification({ title: `${f.from} sent ${f.name}`, body: 'Saved in Downloads\\Switchboard. Click to show it.' })
    n.on('click', () => shell.showItemInFolder(f.path))
    n.show()
  }

  private input(e: ScreenInput): void {
    if (!this.win || !inputSupported) return
    if (e.k === 'to') return this.pointTo(e.x, e.y)
    if (e.k === 'release') return this.release()
    if (e.k === 'cursor') {
      this.hideWanted = e.hide
      return e.hide ? this.blank() : this.unblank()
    }
    // Raw movement (Captured mode) isn't a spot to compare against.
    if (e.k === 'move') this.put = null
    if (e.k === 'button') e.down ? this.held.buttons.add(e.b) : this.held.buttons.delete(e.b)
    if (e.k === 'kb') {
      const id = `${e.sc}:${e.ext ? 1 : 0}`
      if (e.down) this.held.keys.set(id, { sc: e.sc, ext: e.ext })
      else this.held.keys.delete(id)
    }
    sendInput(e)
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

  /**
   * `trusted`: the hub found it is one of the owner's own devices on Tailscale (and that is allowed),
   * so it starts without the prompt, like Parsec with one account. The bar still shows, with Stop.
   */
  async start(device: { id: string; name: string }, stream?: StreamStart, trusted = false): Promise<void> {
    this.stop(false)
    const gen = ++this.gen
    // Another start, or a stop, came while this one waited: that one wins.
    const stale = (): boolean => gen !== this.gen
    const back = this.recent?.id === device.id && Date.now() < this.recent.until
    const known = trusted || back || this.devices().some((d) => d.id === device.id)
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
      if (stale()) return
      if (r.response === 2) return this.link.send({ t: 'screenState', viewing: false, error: 'Not allowed on the computer.' })
      if (r.response === 1) this.savePrefs({ screenDevices: [...this.devices(), { ...device, at: Date.now() }] })
    }

    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    if (stale()) return
    const primary = screen.getPrimaryDisplay()
    const was = this.lastDisplay.get(device.id)
    const source = (was ? sources.find((s) => s.display_id === was) : undefined) ?? sources.find((s) => s.display_id === String(primary.id)) ?? sources[0]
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
    this.padState = await padSupport()
    if (stale()) return void (win.isDestroyed() || win.destroy())
    this.rtc = false
    this.audio = false
    await this.paths.load(win)
    if (stale()) return void (win.isDestroyed() || win.destroy())
    // `locked` follows the system's lock and unlock events all along. Capture can't start on a locked
    // computer: with Switchboard Host the viewer sees the lock screen through Host meanwhile (where it can
    // sign in), and capture starts on unlock; without Host the viewer is told it's locked.
    win.showInactive()
    this.sourceId = source.id
    this.capStart = { sourceId: source.id, device: device.name, size: sizeOf(this.display), stream, platform: process.platform }
    this.paused = false
    // Started after it locked (Switchboard restarted, or updated, on a locked computer): no event said so.
    if (!this.locked && powerMonitor.getSystemIdleState(1) === 'locked') this.locked = true
    if (this.locked && hostPublic()) this.waitForDesktop()
    else win.webContents.send('cap:start', this.capStart)
    // A Mac that hasn't allowed Accessibility yet shows its own prompt for it; the picture works meanwhile.
    this.canControl(true)
    warmInput()
    watchCursorShape(true)
    this.lastCursor = ''
    clearInterval(this.cursorTimer)
    this.cursorTimer = setInterval(() => this.reportCursor(), 33)
    this.watch()
    this.onChange()
  }

  /** Show another monitor, and bring the pointer there (only if it is on another one) so the trackpad works on it. */
  private async pick(id: string): Promise<void> {
    if (!this.win) return
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    const source = sources.find((s) => s.display_id === id)
    const d = screen.getAllDisplays().find((x) => String(x.id) === id)
    if (!source || !d || !this.win) return
    this.display = id
    this.sourceId = source.id
    // Capture waiting for the desktop starts on this monitor when it does.
    if (!this.paused) this.win.webContents.send('cap:switch', { sourceId: source.id, size: sizeOf(id) })
    // Only when the pointer is on another monitor: one already here stays put, so whoever is using it
    // (here, or through another remote tool like Parsec) isn't interrupted.
    const cur = screen.getCursorScreenPoint()
    const b = d.bounds
    const here = cur.x >= b.x && cur.x < b.x + b.width && cur.y >= b.y && cur.y < b.y + b.height
    if (inputSupported && !here) {
      const mid = { x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y + d.bounds.height / 2 }
      const phys = process.platform === 'win32' ? screen.dipToScreenPoint(mid) : mid
      moveCursorTo(phys.x, phys.y)
      this.put = { ...mid, t: Date.now() }
    }
    this.announce()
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
    this.put = { ...dip, t: Date.now() }
    // The viewer is driving again: back out of the picture.
    if (this.hideWanted && !this.hidden) this.blank()
  }

  /** Windows' pointers blank, so the picture has none and the viewer's own pointer is the only one. */
  private blank(): void {
    if (!inputSupported || !this.win) return
    if (!this.put) this.put = { ...screen.getCursorScreenPoint(), t: Date.now() }
    if (this.hidden) return
    this.hidden = true
    setCursorHidden(true)
    try {
      fs.writeFileSync(this.blankMark, String(Date.now()))
    } catch {
      /* the folder is gone: the helper still puts the pointer back when it ends */
    }
    this.refreshCapture()
    this.sayCursor()
  }

  private unblank(): void {
    if (!this.hidden) return
    this.hidden = false
    setCursorHidden(false)
    fs.rmSync(this.blankMark, { force: true })
    this.refreshCapture()
    this.sayCursor()
  }

  /**
   * Capture again on the same monitor. Chromium keeps the pointer's picture for as long as its handle
   * stays the same (WebRTC's MouseCursorMonitorWin), and blanking changes the picture, not the handle:
   * a new capture reads it afresh. Once per change, a moment after it, so a quick back and forth costs one.
   */
  private refreshCapture(): void {
    clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => {
      if (this.win && this.sourceId && !this.paused) this.win.webContents.send('cap:switch', { sourceId: this.sourceId, size: sizeOf(this.display) })
    }, 60)
  }

  /** The next look sends the pointer whether or not it moved (its state changed). */
  private sayCursor(): void {
    this.lastCursor = ''
    this.reportCursor()
  }

  private reportCursor(): void {
    const d = this.shared()
    if (!this.win || !d) return
    const p = screen.getCursorScreenPoint()
    // Someone or something else moved it: show it, here and in the picture.
    if (this.hidden && movedByOther({ at: p, put: this.put, now: Date.now() })) return this.unblank()
    const x = Math.round(((p.x - d.bounds.x) / d.bounds.width) * 1e4) / 1e4
    const y = Math.round(((p.y - d.bounds.y) / d.bounds.height) * 1e4) / 1e4
    const key = `${x},${y},${this.shape},${this.hidden}`
    if (key === this.lastCursor) return
    this.lastCursor = key
    this.link.send({ t: 'screenCursor', x, y, shape: this.shape, hidden: this.hidden })
  }

  /** `tellHub`: Stop pressed here. `byViewer`: Stop pressed on the viewer. Either way the next start asks again. */
  stop(tellHub: boolean, byViewer = false): void {
    this.gen++
    this.release()
    if (this.device) {
      if (this.display) this.lastDisplay.set(this.device.id, this.display)
      // Only a dropped connection comes back without asking.
      this.recent = tellHub || byViewer ? undefined : { id: this.device.id, until: Date.now() + RESUME_MS }
    }
    clearInterval(this.cursorTimer)
    clearInterval(this.watchTimer)
    this.hideWanted = false
    this.unblank()
    clearTimeout(this.refreshTimer)
    this.put = null
    watchCursorShape(false)
    this.guarded = null
    this.pads.reset()
    this.paused = false
    this.capStart = null
    const w = this.win
    this.win = null
    this.device = null
    if (w && !w.isDestroyed()) w.destroy()
    if (tellHub) this.link.send({ t: 'screenState', viewing: false, error: 'Stopped on the computer.' })
    this.onChange()
  }
}

/** How long a device that was just watching may come back without being asked again. */
const RESUME_MS = 10 * 60_000

/** Explorer's FileNameW: the first file copied, kept next to the full list (CF_HDROP). */
const FILE_NAME_W = 'electron application/osclipboard;format="FileNameW"'

/** The first file copied in Explorer, or ''. */
async function copiedFile(): Promise<string> {
  if (process.platform !== 'win32' || !(await clipboard.has(FILE_NAME_W))) return ''
  const item = (await clipboard.read()).find((i) => i.types.includes(FILE_NAME_W))
  if (!item) return ''
  const blob = (await item.getType(FILE_NAME_W)) as Blob
  return Buffer.from(await blob.arrayBuffer())
    .toString('utf16le')
    .replace(/\0[\s\S]*$/, '')
}

/** Every file copied in Explorer (the raw format names only the first), falling back to that first one. */
function copiedFiles(first: string): Promise<string[]> {
  return new Promise((resolve) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }'],
      { timeout: 5000, windowsHide: true },
      (err, out) => {
        const list = err ? [] : String(out).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        resolve(list.length ? list : [first])
      }
    )
  )
}

/** What a viewer is told when the screen can't be shown because the computer is locked. */
export function lockedError(platform: NodeJS.Platform = process.platform): string {
  return platform === 'darwin'
    ? 'The Mac is locked, and macOS doesn’t let apps show its lock screen. Unlock it at the Mac, then connect again.'
    : 'This computer is locked. Unlock it, or turn on Sign-in screen access in Settings → Devices, then connect again.'
}

/** A monitor's size in physical pixels. */
function sizeOf(id?: string): { w: number; h: number } {
  const d = screen.getAllDisplays().find((x) => String(x.id) === id) ?? screen.getPrimaryDisplay()
  return { w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) }
}

/** The monitors, left to right, for the viewer's picker. */
function displayList(): ScreenDisplay[] {
  const primary = screen.getPrimaryDisplay().id
  const all = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
  // Where each sits on the virtual screen (Windows): Switchboard Host's input, for admin windows and
  // UAC, is placed across every monitor at once (shared/host-input.ts).
  const virt = process.platform === 'win32' ? virtualRects(all.map((d) => screen.dipToScreenRect(null, d.bounds))) : []
  return all.map((d, i) => ({
    id: String(d.id),
    label: d.label || `Display ${i + 1}`,
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor),
    primary: d.id === primary,
    ...(virt[i] ? { virt: virt[i] } : {})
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
