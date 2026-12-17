import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PanelEvent } from '../shared/browser'
import type { HostState, SnipScreen } from '../shared/protocol'
import type { SnipTarget } from '../shared/snip'

export type HostResult = { ok: boolean; error?: string; warnings?: string[] }

function on<T>(channel: string, cb: (v: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, v: T): void => cb(v)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

export interface UpdateView {
  supported: boolean
  current: string
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error'
  version?: string
  notes?: string
  progress?: number
  error?: string
  rollback?: boolean
  auto: boolean
}

const api = {
  platform: process.platform,
  connection: (): Promise<{ url: string; token: string }> => ipcRenderer.invoke('sb:connection'),
  pickFolder: (start?: string): Promise<string | null> => ipcRenderer.invoke('sb:pick-folder', start),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('sb:open-external', url),
  /** The browser panel beside the lines. The page itself lives in the main process; this only steers it. */
  browser: {
    open: (url: string): Promise<void> => ipcRenderer.invoke('sb:browser', 'open', url),
    act: (op: 'back' | 'forward' | 'reload' | 'stop' | 'close' | 'clear'): Promise<void> => ipcRenderer.invoke('sb:browser', op),
    /** Keyboard into the page, or back to Switchboard. */
    focus: (page: boolean): Promise<void> => ipcRenderer.invoke('sb:browser', 'focus', page),
    /** Where the page goes in this window; null hides it. */
    layout: (r: { x: number; y: number; width: number; height: number } | null): Promise<void> => ipcRenderer.invoke('sb:browser', 'layout', r),
    /** A picture of the page, to draw while something is over it. */
    snapshot: (): Promise<string | null> => ipcRenderer.invoke('sb:browser', 'snapshot'),
    onEvent: (cb: (e: PanelEvent) => void) => on('sb:browser-event', cb)
  },
  /** Open a file or folder in its own app (or `reveal` it in its folder). Resolves to an error message, if any. */
  openPath: (p: string, reveal?: boolean): Promise<string | undefined> => ipcRenderer.invoke('sb:open-path', p, reveal),
  openConfig: (): Promise<void> => ipcRenderer.invoke('sb:open-config'),
  /** The folder with Switchboard's own logs. Resolves to an error message, if any. */
  openLogs: (): Promise<string | undefined> => ipcRenderer.invoke('sb:open-logs'),
  openAgents: (): Promise<string> => ipcRenderer.invoke('sb:open-agents'),
  show: (): Promise<void> => ipcRenderer.invoke('sb:show'),
  newWindow: (): Promise<void> => ipcRenderer.invoke('sb:new-window'),
  /** How many files in this window's editor have unsaved edits, so quitting can ask first. */
  unsaved: (n: number): void => ipcRenderer.send('sb:unsaved', n),
  /** Toggle the OS's own voice typing (Win+H). False where there isn't one to toggle. */
  dictate: (): Promise<boolean> => ipcRenderer.invoke('sb:dictate'),
  /** The system's own sound settings. */
  soundSettings: (): Promise<void> => ipcRenderer.invoke('sb:soundSettings'),
  /** Make the microphone with this name the one every app uses. Resolves to an error message, if any. */
  systemMic: (name: string): Promise<string | undefined> => ipcRenderer.invoke('sb:system-mic', name),
  /** Match the window frame and title-bar buttons to the app's theme. */
  setTheme: (pref: 'system' | 'light' | 'dark'): Promise<void> => ipcRenderer.invoke('sb:theme', pref),
  loginItem: (on?: boolean): Promise<boolean> => ipcRenderer.invoke('sb:login-item', on),
  /** The system-wide key that brings Switchboard forward ('off' for none); `error` when another app holds it. */
  summonKey: (key?: string): Promise<{ key: string; error?: string }> => ipcRenderer.invoke('sb:summon-key', key),
  /** The system-wide key for voice typing in any app; null where there's none (not Windows). */
  dictateKey: (key?: string): Promise<{ key: string; error?: string } | null> => ipcRenderer.invoke('sb:dictate-key', key),
  /** Sign-in screen access (Switchboard Host, Windows). Install and uninstall show a UAC prompt. */
  host: {
    state: (): Promise<HostState> => ipcRenderer.invoke('sb:host-state'),
    install: (o: { pin?: string; unattended: boolean; keepDevices: boolean }): Promise<HostResult> => ipcRenderer.invoke('sb:host-install', o),
    uninstall: (): Promise<HostResult> => ipcRenderer.invoke('sb:host-uninstall')
  },
  stopHub: (): Promise<void> => ipcRenderer.invoke('sb:stop-hub'),
  /** Screenshots of this computer (the camera button): the screens and the button's choices, taking one, and what came of it. */
  snip: {
    screens: (): Promise<{ screens: (SnipScreen & { here: boolean })[]; delay: number; include: boolean; key?: { key: string; error?: string } } | null> => ipcRenderer.invoke('sb:snip-screens'),
    take: (target: SnipTarget): Promise<void> => ipcRenderer.invoke('sb:snip', target),
    prefs: (o: { delay?: number; include?: boolean }): Promise<void> => ipcRenderer.invoke('sb:snip-prefs', o),
    /** The system-wide key for selecting an area ('off' for none); `error` when another app holds it. */
    key: (key?: string): Promise<{ key: string; error?: string } | null> => ipcRenderer.invoke('sb:snip-key', key),
    onDone: (cb: (d: { path?: string; thumb?: string; w?: number; h?: number; error?: string }) => void) => on('sb:snip-done', cb),
    /** "Attach to a line" in the floating note: attach this file to the line in front. */
    onAttach: (cb: (file: string) => void) => on('sb:snip-attach', cb)
  },
  screenDevices: (forget?: string): Promise<{ id: string; name: string; at: number }[]> => ipcRenderer.invoke('sb:screen-devices', forget),
  updates: {
    state: (): Promise<UpdateView> => ipcRenderer.invoke('sb:update-state'),
    check: (): Promise<void> => ipcRenderer.invoke('sb:update-check'),
    install: (): Promise<void> => ipcRenderer.invoke('sb:update-install'),
    rollback: (): Promise<void> => ipcRenderer.invoke('sb:update-rollback'),
    setAuto: (on: boolean): Promise<void> => ipcRenderer.invoke('sb:update-auto', on),
    onChange: (cb: (s: UpdateView) => void) => on('sb:update', cb)
  },
  onWindowFocus: (cb: (focused: boolean) => void) => on('sb:window-focus', cb),
  onFocusSession: (cb: (id: string) => void) => on('sb:focus-session', cb)
}

export type DesktopApi = typeof api

contextBridge.exposeInMainWorld('desktop', api)
