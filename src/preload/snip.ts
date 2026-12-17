import { contextBridge, ipcRenderer } from 'electron'

// The screenshot overlay (one per monitor, over a still picture of it) and the note afterwards.
// The page only reports where the pointer is and which keys were pressed; the main process keeps
// the selection and checks that these come from its own windows.
contextBridge.exposeInMainWorld('snip', {
  onShow: (cb: (o: unknown) => void) => ipcRenderer.on('snip:show', (_e, o) => cb(o)),
  onSel: (cb: (o: unknown) => void) => ipcRenderer.on('snip:sel', (_e, o) => cb(o)),
  onToast: (cb: (o: unknown) => void) => ipcRenderer.on('snip:toast', (_e, o) => cb(o)),
  ready: () => ipcRenderer.send('snip:ready'),
  ev: (kind: 'down' | 'move' | 'up' | 'confirm' | 'cancel' | 'nudge', p?: unknown) => ipcRenderer.send('snip:ev', kind, p),
  act: (a: 'open' | 'attach' | 'close' | 'hold' | 'release') => ipcRenderer.send('snip:toast-act', a)
})
