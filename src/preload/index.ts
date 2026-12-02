import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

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
  /** Open a file or folder in its own app (or `reveal` it in its folder). Resolves to an error message, if any. */
  openPath: (p: string, reveal?: boolean): Promise<string | undefined> => ipcRenderer.invoke('sb:open-path', p, reveal),
  openConfig: (): Promise<void> => ipcRenderer.invoke('sb:open-config'),
  openAgents: (): Promise<string> => ipcRenderer.invoke('sb:open-agents'),
  show: (): Promise<void> => ipcRenderer.invoke('sb:show'),
  newWindow: (): Promise<void> => ipcRenderer.invoke('sb:new-window'),
  /** Toggle the OS's own voice typing (Win+H). False where there isn't one to toggle. */
  dictate: (): Promise<boolean> => ipcRenderer.invoke('sb:dictate'),
  /** Match the window frame and title-bar buttons to the app's theme. */
  setTheme: (pref: 'system' | 'light' | 'dark'): Promise<void> => ipcRenderer.invoke('sb:theme', pref),
  loginItem: (on?: boolean): Promise<boolean> => ipcRenderer.invoke('sb:login-item', on),
  stopHub: (): Promise<void> => ipcRenderer.invoke('sb:stop-hub'),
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
