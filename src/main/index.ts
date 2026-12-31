import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { app, BrowserWindow, clipboard, crashReporter, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, session, shell, Tray } from 'electron'
import { BrowserPanel, clearPanelData, keepOut, type Rect } from './browser'
import iconPath from '../../resources/icon.png?asset'
import trayPath from '../../resources/tray.png?asset'
import { ensureHub, health, waitGone, type HubPaths } from './hub-process'
import { diag, watchSelf } from './hub/diag'
import { chromeLoadPath, EXTENSIONS_PAGE, extAction, extensionFolder, wslDistro } from './hub/ext-folder'
import { hostInstall, hostState, hostUninstall } from './host'
import { appBundle, LAUNCH_AGENT_LABEL, launchAgentPlist, loginItemNeedsApproval, loginItemOn } from './login-item'
import { dictateAnywhere, toggleDictation, stopInput } from './input'
import { setHelperDir } from './winhelper'
import { setSystemMic } from './mic'
import { DesktopLink } from './link'
import { agentInput, captureScreen, ScreenShare } from './screen'
import { Snipper } from './snip'
import { ownPage, WakeHost } from './wake'
import { ScreenWindows } from './screen-window'
import { cleanSnipRequest, DEFAULT_SNIP_KEY, SNIP_DELAYS, SNIP_KEYS, type SnipRequest } from '../shared/snip'

/** Files a click opens in their own app; everything else is shown in its folder instead. */
const SAFE_TO_OPEN = new Set(
  'png jpg jpeg gif webp svg bmp ico avif heic mp4 webm mov mkv mp3 wav ogg m4a pdf html htm md markdown mdx txt docx doc odt rtf xlsx xls csv tsv pptx log epub json jsonl yaml yml toml xml'.split(' ')
)
import { checkForUpdates, initUpdates, installUpdate, rollBack, updateState, type UpdateState } from './updates'

const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'
const background = process.argv.includes('--background')

// `--quit` (Quit Switchboard in the taskbar icon's menu) goes to the running app; with none running, there's nothing to do.
/** Only here to pass a message to the app that's already running (show yourself, or quit). */
const messenger = !app.requestSingleInstanceLock() || process.argv.includes('--quit')
if (messenger) app.quit()

const userData = app.getPath('userData')
// What goes wrong here goes in logs/app.log, beside the hub's. A crash in the browser engine itself
// leaves its own report in the Crashpad folder; neither is sent anywhere.
if (!messenger) {
  diag.open(path.join(userData, 'logs', 'app.log'))
  crashReporter.start({ uploadToServer: false })
  diag.info('app', `${app.getVersion()} started`, { pid: process.pid, os: `${process.platform} ${os.release()}`, arch: process.arch, electron: process.versions.electron, background })
  // Only watches: what Electron does with it (say so in a dialog) stays.
  process.on('uncaughtExceptionMonitor', (e) => diag.error('uncaught', e))
  process.on('unhandledRejection', (e) => diag.error('unhandled', e))
  app.on('child-process-gone', (_e, d) => d.reason !== 'clean-exit' && diag.error('process', `the ${d.name ?? d.type} process ended: ${d.reason}`, { exit: d.exitCode }))
  app.on('will-quit', () => diag.info('app', 'quitting'))
}
// Remote input and the controller bridge build their own small programs here (winhelper.ts).
setHelperDir(userData)
const prefsFile = path.join(userData, 'app.json')
// Packaged: the hub, `sb` and the skills must be real files, so they live outside the asar.
const resourcesDir = app.isPackaged ? path.join(app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'), 'resources') : path.join(app.getAppPath(), 'resources')
const hubPaths: HubPaths = {
  dataDir: userData,
  staticDir: path.join(__dirname, '../renderer'),
  resourcesDir,
  script: path.join(__dirname, 'hub.js'),
  version: app.getVersion()
}

interface Prefs {
  autoUpdate?: boolean
  /** Where the remote screen's own window was when it last closed (screen-window.ts). */
  screenWindow?: unknown
  theme?: 'system' | 'light' | 'dark'
  /** The system-wide key that brings Switchboard forward, or 'off'. */
  summonKey?: string
  /** The system-wide key that starts and stops voice typing (Windows), or 'off'. */
  dictateKey?: string
  /** The system-wide key that starts a screenshot (select an area), or 'off'. */
  snipKey?: string
  /** The camera button's delay (seconds) and whether Switchboard's windows stay in the picture. */
  snipDelay?: number
  snipInclude?: boolean
}

/** The keys you can pick for bringing Switchboard forward from any app (Electron accelerators). */
const SUMMON_KEYS = ['Control+Alt+Space', 'Control+Shift+Space', 'Alt+`']
const DEFAULT_SUMMON = 'Control+Alt+Space'
/** Keys for voice typing in any app: ones that other programs leave alone. */
const DICTATE_KEYS = ['Control+Alt+Shift+Space', 'Scrolllock', 'F9']
const DEFAULT_DICTATE = 'Control+Alt+Shift+Space'
const prefs = (): Prefs => {
  try {
    return JSON.parse(fs.readFileSync(prefsFile, 'utf8'))
  } catch {
    return {}
  }
}
/** Update checks are on unless you turned them off (About → Check for updates). */
const autoUpdate = (): boolean => prefs().autoUpdate !== false
const savePrefs = (p: Prefs): void => fs.writeFileSync(prefsFile, JSON.stringify({ ...prefs(), ...p }, null, 2))

const token = (): string => JSON.parse(fs.readFileSync(path.join(userData, 'switchboard.json'), 'utf8')).token

/** Window frame colours for the current theme (neutral-950 / neutral-50, as in the app). */
const frame = (): { bg: string; symbol: string } => (nativeTheme.shouldUseDarkColors ? { bg: '#0a0a0a', symbol: '#a3a3a3' } : { bg: '#fafafa', symbol: '#525252' })

let win: BrowserWindow | null = null
/** The Switchboard window you used last, which the summon key brings back. */
let lastFocused: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = messenger

async function hubTarget(): Promise<{ port: number; token: string }> {
  // Windows and this app's own link ask again as soon as the hub goes: that mustn't start a new one.
  if (quitting) throw new Error('Switchboard is quitting.')
  const h = await ensureHub(hubPaths)
  keepOut({ port: h.port })
  return { port: h.port, token: token() }
}

const link = new DesktopLink(hubTarget)
const share = new ScreenShare(
  link,
  prefsFile,
  {
    preload: path.join(__dirname, '../preload/capture.js'),
    load: (w) =>
      process.env.ELECTRON_RENDERER_URL ? w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/capture.html`) : w.loadFile(path.join(__dirname, '../renderer/capture.html'))
  },
  () => (refreshTray(), wake.setSharing(!!share.device))
)

/** The wake word (wake.ts): its spotter runs in a process of its own; the model ships in resources/wake. */
const wake = new WakeHost({ script: path.join(__dirname, 'wake.js'), models: path.join(resourcesDir, 'wake'), log: (m, extra) => diag.info('wake', m, extra) })

/** Screenshots: the camera button, its hotkey and `sb screenshot` (snip.ts). */
const snipper = new Snipper(
  {
    preload: path.join(__dirname, '../preload/snip.js'),
    load: (w, mode) =>
      process.env.ELECTRON_RENDERER_URL
        ? w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/snip.html${mode === 'toast' ? '#toast' : ''}`)
        : w.loadFile(path.join(__dirname, '../renderer/snip.html'), mode === 'toast' ? { hash: 'toast' } : undefined)
  },
  {
    notify: (w, d) => w.webContents.send('sb:snip-done', d),
    attach: (file) => {
      showWindow()
      win?.webContents.send('sb:snip-attach', file)
    }
  }
)

// End-to-end tests drive the overlay from the main process, never by real input.
if (process.env.SB_SNIP_TEST === '1') Object.assign(globalThis, { __snipper: snipper })

/** A screenshot from the button or the hotkey: copied, saved in Pictures, and a note says so. */
const snipNow = (target: SnipRequest['target'], delay = 0): void =>
  void snipper.take({ target, delay, include: prefs().snipInclude === true, copy: true, save: 'pictures', toast: true })

const extra = new Set<BrowserWindow>()

/** Other computers' screens, each in a window of its own, beside the main window (screen-window.ts). */
const screenWindows = new ScreenWindows(
  {
    preload: path.join(__dirname, '../preload/index.js'),
    icon: iconPath,
    load: (w, hub) =>
      process.env.ELECTRON_RENDERER_URL
        ? w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/?view=screen&hub=${encodeURIComponent(hub)}`)
        : w.loadFile(path.join(__dirname, '../renderer/index.html'), { query: { view: 'screen', hub } })
  },
  (w) => w === win || extra.has(w),
  { read: () => prefs().screenWindow, save: (b) => savePrefs({ screenWindow: b }) },
  () => quitting,
  (hubs) => {
    for (const w of [win, ...extra]) if (w && !w.isDestroyed()) w.webContents.send('sb:screen-windows', hubs)
  }
)
/** Files with unsaved edits in each window's file editor, and that losing them was agreed to. */
const unsaved = new Map<BrowserWindow, number>()
let dropEdits = false
/** Each window's browser panel. */
const browsers = new Map<BrowserWindow, BrowserPanel>()

/** The main window hides on close (the tray keeps the app); extra ones (Ctrl+Shift+N) really close. */
function createWindow(second = false): BrowserWindow {
  nativeTheme.themeSource = prefs().theme ?? 'system'
  const f = frame()
  const w = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 420,
    minHeight: 480,
    show: false,
    backgroundColor: f.bg,
    icon: iconPath,
    title: 'Switchboard',
    titleBarStyle: 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 16, y: 15 } } : {}),
    ...(isWin ? { titleBarOverlay: { color: f.bg, symbolColor: f.symbol, height: 44 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  if (second) {
    extra.add(w)
    w.on('closed', () => extra.delete(w))
  } else win = w
  browsers.set(w, new BrowserPanel(w))
  w.once('ready-to-show', () => w.show())
  w.on('focus', () => {
    lastFocused = w
    w.webContents.send('sb:window-focus', true)
  })
  w.on('blur', () => !w.isDestroyed() && w.webContents.send('sb:window-focus', false))
  if (!second) {
    w.on('show', refreshTray)
    w.on('hide', refreshTray)
  }
  // Closing hides the main window: the hub keeps the lines, and notifications keep coming.
  w.on('close', (e) => {
    if (quitting || second) return
    e.preventDefault()
    w.hide()
  })
  // The page says it has unsaved edits (lib/editor.ts): Electron would just refuse to close, without a word.
  w.webContents.on('will-prevent-unload', (e) => {
    if (!dropEdits) {
      if (!w.isVisible()) w.show()
      const answer = dialog.showMessageBoxSync(w, { type: 'warning', buttons: ['Keep editing', 'Close without saving'], defaultId: 0, cancelId: 0, noLink: true, message: 'Close without saving your files?', detail: 'The file editor has edits you haven’t saved.' })
      if (answer !== 1) return void (quitting = false)
    }
    e.preventDefault()
  })
  w.on('closed', () => {
    browsers.delete(w)
    unsaved.delete(w)
    if (win === w) win = null
    if (lastFocused === w) lastFocused = null
  })

  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e, url) => {
    if (url !== w.webContents.getURL()) e.preventDefault()
  })
  // A crashed page reloads; its lines are safe in the hub. One that keeps crashing waits longer each time.
  let crashes: number[] = []
  w.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return
    crashes = [...crashes.filter((t) => Date.now() - t < 10 * 60_000), Date.now()]
    diag.error('window', `the window crashed: ${d.reason}`, { exit: d.exitCode, times: crashes.length })
    setTimeout(() => !w.isDestroyed() && w.webContents.reload(), crashes.length < 3 ? 0 : Math.min(60_000, 5000 * crashes.length))
  })
  w.on('unresponsive', () => diag.warn('window', 'stopped answering'))
  // Windows ends the session (shut down, restart, sign out): what ends Switchboard next isn't a crash.
  w.on('session-end', () => diag.info('power', 'Windows is ending the session'))
  w.on('responsive', () => diag.info('window', 'answers again'))
  w.webContents.on('did-fail-load', (_e, code, what, _url, main) => main && code !== -3 && diag.error('window', `couldn't load: ${what}`, { code }))
  w.webContents.on('console-message', (d) => d.level === 'error' && diag.error('window', d.message, { at: `${path.basename(d.sourceId)}:${d.lineNumber}` }))

  if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void w.loadFile(path.join(__dirname, '../renderer/index.html'))
  return w
}

function showWindow(): void {
  if (!win) createWindow()
  else {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}

/**
 * The summon key: from any app, bring forward the Switchboard window you used last. Pressed while
 * Switchboard is in front, it steps back again, so you land in the app you came from.
 */
function summon(): void {
  const w = lastFocused && !lastFocused.isDestroyed() ? lastFocused : win
  if (!w) return void createWindow()
  if (w.isFocused() && w.isVisible() && !w.isMinimized()) {
    if (w === win) w.hide()
    else w.minimize()
    return
  }
  if (w.isMinimized()) w.restore()
  w.show()
  // Windows only lets an app take the foreground after its own input; the hotkey counts, but a
  // window behind others can still just flash in the taskbar, so lift it above everything for a moment.
  if (isWin) {
    w.setAlwaysOnTop(true)
    w.setAlwaysOnTop(false)
  }
  w.focus()
}

interface KeyState {
  key: string
  error?: string
}

/** Registers a system-wide key in place of the one before; says why not when another app already holds it. */
function applyKey(was: KeyState | undefined, key: string, run: () => void): KeyState {
  if (was && was.key !== 'off' && !was.error) globalShortcut.unregister(was.key)
  if (key === 'off') return { key }
  let ok = false
  try {
    ok = globalShortcut.register(key, run)
  } catch {
    ok = false
  }
  return ok ? { key } : { key, error: 'Another app already uses this key. Pick a different one.' }
}
let summonState: KeyState | undefined
let dictateState: KeyState | undefined
let snipState: KeyState | undefined
/** The hotkey goes straight to selecting an area. */
const snipKeyPressed = (): void => snipNow({ kind: 'area' })

function refreshTray(): void {
  if (!tray) return
  const live = link.hub?.live ?? 0
  const sharing = share.device
  tray.setToolTip(sharing ? `Switchboard · screen shared with ${sharing.name}` : `Switchboard · ${live} live line${live === 1 ? '' : 's'}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: link.hub ? `${live} live line${live === 1 ? '' : 's'}` : 'Hub offline', enabled: false },
      ...(sharing ? [{ label: `Stop sharing with ${sharing.name}`, click: () => share.stop(true) }] : []),
      { type: 'separator' },
      { label: 'Open Switchboard', click: showWindow },
      // Hides the window; lines, notifications and hotkeys keep running.
      { label: isMac ? 'Hide Switchboard' : 'Minimize to tray', enabled: !!win?.isVisible(), click: () => win?.hide() },
      { type: 'separator' },
      { label: 'Quit Switchboard', click: () => void quitAll() }
    ])
  )
}

function ensureTray(): void {
  if (tray) return
  // tray.png is 32 px. The macOS menu bar counts it as 32 pt unless told it is the @2x picture, which
  // draws it twice the size of the system icons there (16 pt is their size).
  const img = isMac ? nativeImage.createFromBuffer(fs.readFileSync(trayPath), { scaleFactor: 2 }) : nativeImage.createFromPath(trayPath)
  if (isMac) img.setTemplateImage(true)
  tray = new Tray(img)
  tray.on('click', showWindow)
  refreshTray()
}

function quitApp(): void {
  quitting = true
  app.quit()
}

/** Quit Switchboard: every line, the hub and the app. Lines can be resumed next time. */
const quitAll = (): Promise<void> => stopHub()

/** Ends every line (they can resume later) and the hub process. */
async function stopHub(): Promise<void> {
  const live = link.hub?.live ?? 0
  const edits = [...unsaved.values()].reduce((a, n) => a + n, 0)
  if (live > 0 || edits > 0) {
    const r = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Quit Switchboard', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      message: live > 0 ? `Quit Switchboard and end ${live} live line${live === 1 ? '' : 's'}?` : 'Quit without saving your files?',
      detail: [live > 0 && 'Agents that support it can resume next time.', edits > 0 && `You’ll lose the edits in ${edits} unsaved file${edits === 1 ? '' : 's'}.`].filter(Boolean).join(' ')
    })
    if (r.response !== 0) return
    dropEdits = true
  }
  quitting = true
  link.send({ t: 'shutdown' })
  await waitGone(userData)
  quitApp()
}

/** A place in the window, or null for anything that isn't one. */
function rectOf(v: unknown): Rect | null {
  const r = v as Rect | null
  return r && [r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && n >= 0 && n < 20_000) ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
}

function registerIpc(): void {
  ipcMain.handle('sb:connection', async () => {
    const t = await hubTarget()
    return { url: `ws://127.0.0.1:${t.port}/ws`, token: t.token }
  })
  ipcMain.handle('sb:pick-folder', async (_e, start: unknown) => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: typeof start === 'string' ? start : undefined
    })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle('sb:open-external', (_e, url: unknown) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) return shell.openExternal(url)
  })
  // The browser panel. Only Switchboard's own windows may ask, and only for these few things.
  ipcMain.handle('sb:browser', (e, op: unknown, arg: unknown) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    const b = w && e.sender === w.webContents && e.senderFrame === w.webContents.mainFrame ? browsers.get(w) : undefined
    if (!b) return null
    switch (op) {
      case 'open':
        return typeof arg === 'string' && arg.length < 8192 ? b.open(arg) : null
      case 'back':
        return b.back()
      case 'forward':
        return b.forward()
      case 'reload':
        return b.reload()
      case 'stop':
        return b.stop()
      case 'focus':
        return b.focus(arg === true)
      case 'layout':
        return b.layout(rectOf(arg))
      case 'snapshot':
        return b.snapshot()
      case 'close':
        return b.close()
      case 'clear':
        return clearPanelData()
    }
    return null
  })
  // A file or folder from a line's output, in its own app. Anything that could run (scripts,
  // installers, shortcuts) is only shown in its folder, never opened.
  ipcMain.handle('sb:open-path', async (_e, p: unknown, reveal: unknown) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return 'Not a full path.'
    const st = await fs.promises.stat(p).catch(() => null)
    if (!st) return 'It isn’t there any more.'
    if (reveal === true) return void shell.showItemInFolder(p)
    // On a Mac an app is a folder too: `Something.app` opens as a program, so it's only shown.
    const bundle = process.platform === 'darwin' && st.isDirectory() && path.extname(p.replace(/\/+$/, '')) !== ''
    if ((st.isDirectory() && !bundle) || SAFE_TO_OPEN.has(path.extname(p).slice(1).toLowerCase())) return (await shell.openPath(p)) || undefined
    shell.showItemInFolder(p)
  })
  // Installing the Chrome extension: show its folder, or copy its path or Chrome's extensions page.
  // Main works out the folder itself; the window only names one of these actions (ext-folder.ts).
  ipcMain.handle('sb:chrome-extension', async (_e, op: unknown) => {
    const act = extAction(op)
    if (!act) return 'Not something Switchboard does here.'
    const folder = extensionFolder(resourcesDir)
    if (act === 'copy-address') return void clipboard.writeText(EXTENSIONS_PAGE)
    if (!fs.existsSync(path.join(folder, 'manifest.json'))) return 'This copy of Switchboard has no Chrome extension folder. Reinstall Switchboard to get it back.'
    if (act === 'copy-folder') return void clipboard.writeText(chromeLoadPath(folder))
    // From WSL, Windows' File Explorer, where Chrome's folder picker is too.
    if (wslDistro()) return new Promise<undefined>((done) => execFile('explorer.exe', [chromeLoadPath(folder)], { windowsHide: true }, () => done(undefined)))
    return (await shell.openPath(folder)) || undefined
  })
  ipcMain.handle('sb:open-config', () => shell.showItemInFolder(path.join(userData, 'switchboard.json')))
  ipcMain.handle('sb:open-logs', async () => (await shell.openPath(path.join(userData, 'logs'))) || undefined)
  ipcMain.handle('sb:open-agents', async () => {
    const file = path.join(userData, 'agents.yaml')
    if (!fs.existsSync(file)) {
      const sample = fs.readFileSync(path.join(resourcesDir, 'agents.yaml'), 'utf8').split('\n').filter((l) => l.startsWith('#')).join('\n')
      fs.writeFileSync(file, `${sample}\n#\n# Example:\n# - id: aider\n#   name: Aider\n#   command: aider\n#   color: "#6FD6A6"\n`)
    }
    return shell.openPath(file)
  })
  ipcMain.handle('sb:show', () => showWindow())
  ipcMain.handle('sb:theme', (_e, pref: unknown) => {
    if (pref !== 'system' && pref !== 'light' && pref !== 'dark') return
    if (prefs().theme !== pref) savePrefs({ theme: pref })
    nativeTheme.themeSource = pref
  })
  // Title-bar buttons and the window background follow whatever theme is in effect.
  nativeTheme.on('updated', () => {
    const f = frame()
    win?.setBackgroundColor(f.bg)
    if (isWin) win?.setTitleBarOverlay({ color: f.bg, symbolColor: f.symbol, height: 44 })
  })
  ipcMain.handle('sb:dictate', () => toggleDictation())
  ipcMain.handle('sb:soundSettings', () => (isWin ? shell.openExternal('ms-settings:sound') : process.platform === 'darwin' ? shell.openExternal('x-apple.systempreferences:com.apple.Sound-Settings.extension?input') : undefined))
  ipcMain.handle('sb:system-mic', (_e, name: unknown) => setSystemMic(name))
  ipcMain.handle('sb:login-item', (_e, on?: unknown) => {
    // macOS: a LaunchAgent (see login-item.ts). Only written here; launchd reads it at the next sign-in.
    const bundle = process.platform === 'darwin' ? appBundle(process.execPath) : null
    if (bundle) {
      const file = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`)
      if (on === true) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, launchAgentPlist(bundle), { mode: 0o644 })
        // An old SMAppService entry would open a second copy at sign-in.
        if (app.getLoginItemSettings().openAtLogin) app.setLoginItemSettings({ openAtLogin: false })
      } else if (on === false) fs.rmSync(file, { force: true })
      try {
        return fs.readFileSync(file, 'utf8').includes(bundle)
      } catch {
        return false
      }
    }
    // On Windows, turning it on also turns it back on in Task Manager → Startup (`enabled` defaults to true).
    if (typeof on === 'boolean') app.setLoginItemSettings({ openAtLogin: on, args: ['--background'] })
    const s = app.getLoginItemSettings({ args: ['--background'] })
    // macOS asks you to allow a new login item: take you to where you allow it.
    if (on === true && loginItemNeedsApproval(process.platform, s)) void shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension')
    return loginItemOn(process.platform, s)
  })
  ipcMain.handle('sb:stop-hub', () => stopHub())
  // Sign-in screen access (Switchboard Host). Turning it on or off asks Windows for permission once.
  ipcMain.handle('sb:host-state', () => hostState(app.getVersion()))
  ipcMain.handle('sb:host-install', async (_e, o: unknown) => {
    const opts = (o ?? {}) as { pin?: unknown; unattended?: unknown; keepDevices?: unknown }
    const r = await hostInstall({
      resourcesDir,
      dataDir: userData,
      version: app.getVersion(),
      pin: typeof opts.pin === 'string' ? opts.pin : undefined,
      unattended: opts.unattended === true,
      keepDevices: opts.keepDevices === true
    })
    // After you sign in, the app has to start by itself to take over from the sign-in page.
    if (r.ok) app.setLoginItemSettings({ openAtLogin: true, args: ['--background'] })
    return r
  })
  ipcMain.handle('sb:host-uninstall', () => hostUninstall(resourcesDir))
  ipcMain.handle('sb:summon-key', (_e, key?: unknown) => {
    if (typeof key === 'string' && (key === 'off' || SUMMON_KEYS.includes(key))) {
      savePrefs({ summonKey: key })
      summonState = applyKey(summonState, key, summon)
    }
    return summonState
  })
  ipcMain.handle('sb:dictate-key', (_e, key?: unknown) => {
    if (isWin && typeof key === 'string' && (key === 'off' || DICTATE_KEYS.includes(key))) {
      savePrefs({ dictateKey: key })
      dictateState = applyKey(dictateState, key, dictateAnywhere)
    }
    return dictateState ?? null
  })
  // Screenshots. Only Switchboard's own windows may ask (not the overlay, not a page in the browser panel).
  const fromWindow = (e: Electron.IpcMainInvokeEvent): boolean => {
    const w = BrowserWindow.fromWebContents(e.sender)
    return !!w && (w === win || extra.has(w)) && e.senderFrame === w.webContents.mainFrame
  }
  ipcMain.handle('sb:snip-screens', (e) => {
    if (!fromWindow(e)) return null
    const p = prefs()
    return { screens: snipper.screens(), delay: p.snipDelay ?? 0, include: p.snipInclude === true, key: snipState }
  })
  ipcMain.handle('sb:snip', (e, target: unknown) => {
    const req = fromWindow(e) ? cleanSnipRequest({ target }) : null
    if (req) snipNow(req.target, prefs().snipDelay ?? 0)
  })
  ipcMain.handle('sb:snip-prefs', (e, o: unknown) => {
    if (!fromWindow(e) || !o || typeof o !== 'object') return
    const v = o as { delay?: unknown; include?: unknown }
    if (SNIP_DELAYS.includes(v.delay as (typeof SNIP_DELAYS)[number])) savePrefs({ snipDelay: v.delay as number })
    if (typeof v.include === 'boolean') savePrefs({ snipInclude: v.include })
  })
  ipcMain.handle('sb:snip-key', (_e, key?: unknown) => {
    if (typeof key === 'string' && (key === 'off' || (SNIP_KEYS as readonly string[]).includes(key))) {
      savePrefs({ snipKey: key })
      snipState = applyKey(snipState, key, snipKeyPressed)
    }
    return snipState ?? null
  })
  ipcMain.handle('sb:screen-devices', (_e, forget?: unknown) => {
    if (typeof forget === 'string') share.forget(forget)
    return share.devices()
  })
  ipcMain.on('sb:unsaved', (e, n: unknown) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (w) unsaved.set(w, Number.isInteger(n) && (n as number) > 0 ? (n as number) : 0)
  })
  ipcMain.handle('sb:new-window', () => void createWindow(true))
  ipcMain.handle('sb:update-state', () => ({ ...updateState(), auto: autoUpdate() }))
  ipcMain.handle('sb:update-check', () => checkForUpdates())
  ipcMain.handle('sb:update-install', () => {
    quitting = true
    installUpdate()
  })
  ipcMain.handle('sb:update-rollback', () => rollBack())
  ipcMain.handle('sb:update-auto', (_e, on: unknown) => {
    savePrefs({ autoUpdate: !!on })
    if (on) void checkForUpdates()
  })
}

app.on('second-instance', (_e, argv) => (argv.includes('--quit') ? void quitAll() : showWindow()))
app.on('activate', showWindow)
// Lines live in the hub; with no window the app stays in the tray.
app.on('window-all-closed', () => {})
app.on('before-quit', () => {
  quitting = true
})
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  share.stop(true)
  screenWindows.closeAll()
  snipper.close()
  wake.stop()
  stopInput()
  link.close()
})

void app.whenReady().then(async () => {
  // It can still get this far before it's gone, and would start a hub right after the one it ended.
  if (messenger) return
  app.setAppUserModelId('dev.switchboard.app')
  if (!isMac) Menu.setApplicationMenu(null)
  registerIpc()
  wake.register()
  // The microphone (and camera) only for Switchboard's own pages; anything else Electron would grant as before.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, d) => cb(permission !== 'media' || ownPage(d.requestingUrl)))
  // Sleep, wake and lock in the log. A gap in it with none of these, and no "quitting", means
  // something ended Switchboard from outside (as on 2026-12-14, when we couldn't tell).
  powerMonitor.on('suspend', () => diag.info('power', 'the computer is going to sleep'))
  powerMonitor.on('resume', () => diag.info('power', 'the computer woke up'))
  powerMonitor.on('lock-screen', () => diag.info('power', 'the screen locked'))
  powerMonitor.on('unlock-screen', () => diag.info('power', 'the screen unlocked'))
  powerMonitor.on('shutdown', () => diag.info('power', 'the computer is shutting down'))
  watchSelf('app', () => {
    // Memory of every process of the app, MB: the window, the graphics process, helpers.
    const kb = (type: string): number => Math.round(app.getAppMetrics().reduce((n, p) => n + (p.type === type ? p.memory.workingSetSize : 0), 0) / 1024)
    return { windows: BrowserWindow.getAllWindows().length, windowMb: kb('Tab'), gpuMb: kb('GPU') }
  })
  summonState = applyKey(undefined, prefs().summonKey ?? DEFAULT_SUMMON, summon)
  if (isWin) dictateState = applyKey(undefined, prefs().dictateKey ?? DEFAULT_DICTATE, dictateAnywhere)
  snipState = applyKey(undefined, prefs().snipKey ?? DEFAULT_SNIP_KEY, snipKeyPressed)

  // A hub left over from an older version restarts when nothing is running on it.
  const old = await health(userData)
  if (old && old.version !== app.getVersion() && old.live === 0) {
    await new DesktopLinkOnce(old.port).shutdown()
    await waitGone(userData)
  }

  await ensureHub(hubPaths).catch((e: Error) => (diag.error('hub', e), dialog.showErrorBox('Switchboard', e.message)))
  ensureTray()
  // Right-click on the taskbar icon: Quit Switchboard, besides Windows' own "Close window".
  if (process.platform === 'win32')
    app.setUserTasks([
      { program: process.execPath, arguments: '--quit', iconPath: process.execPath, iconIndex: 0, title: 'Quit Switchboard', description: 'End every line and close Switchboard' }
    ])
  link.on('hub', (h) => {
    keepOut({ url: h.remote.url })
    refreshTray()
  })
  // The hub went away (crash, or stopped elsewhere): start it again, its lines come back ready to resume.
  // Not while quitting: an installer closing Switchboard must not see a new hub appear.
  link.on('down', () => void (!quitting && ensureHub(hubPaths).catch(() => {})))
  link.on('shot', (rid, maxWidth) =>
    void captureScreen(maxWidth)
      .then((r) => link.send({ t: 'desktopShot', rid, data: r.data, meta: r.meta }))
      .catch((e: Error) => link.send({ t: 'desktopShot', rid, error: e.message }))
  )
  link.on('input', (i) => agentInput(i))
  // `sb screenshot`: the hub checked who's asking; the request was cleaned there and is again here.
  link.on('snip', (rid, raw) => {
    if (!raw) return link.send({ t: 'snipDone', rid, displays: snipper.screens().map(({ here: _, ...s }) => s) })
    const req = cleanSnipRequest(raw)
    if (!req) return link.send({ t: 'snipDone', rid, result: { error: 'That screenshot request doesn’t make sense.' } })
    void snipper.take(req).then((result) => link.send({ t: 'snipDone', rid, result }))
  })
  void link.open()

  initUpdates((s: UpdateState) => {
    for (const w of [win, ...extra]) if (w && !w.isDestroyed()) w.webContents.send('sb:update', { ...s, auto: autoUpdate() })
  })
  // Look shortly after start, then every 6 hours. A found update downloads quietly and waits:
  // the banner offers "Restart now", and otherwise it installs the next time you quit.
  setTimeout(() => autoUpdate() && void checkForUpdates(), 10_000)
  setInterval(() => autoUpdate() && updateState().status !== 'ready' && void checkForUpdates(), 6 * 3600_000)

  if (!background) createWindow()
})

/** A one-off connection used to ask an outdated, idle hub to step aside. */
class DesktopLinkOnce {
  constructor(private port: number) {}
  shutdown(): Promise<void> {
    const l = new DesktopLink(async () => ({ port: this.port, token: token() }))
    return new Promise((resolve) => {
      l.once('hub', () => {
        l.send({ t: 'shutdown' })
        setTimeout(() => (l.close(), resolve()), 300)
      })
      void l.open()
      setTimeout(() => (l.close(), resolve()), 3000)
    })
  }
}
