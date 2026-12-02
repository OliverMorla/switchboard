import { contextBridge, ipcRenderer } from 'electron'

// The screen-sharing bar: captures frames and offers Stop.
contextBridge.exposeInMainWorld('capture', {
  onStart: (cb: (o: { sourceId: string; device: string }) => void) => ipcRenderer.on('cap:start', (_e, o) => cb(o)),
  onAck: (cb: () => void) => ipcRenderer.on('cap:ack', () => cb()),
  onSwitch: (cb: (o: { sourceId: string }) => void) => ipcRenderer.on('cap:switch', (_e, o) => cb(o)),
  frame: (buf: ArrayBuffer) => ipcRenderer.send('cap:frame', buf),
  started: () => ipcRenderer.send('cap:started'),
  stop: () => ipcRenderer.send('cap:stop'),
  error: (msg: string) => ipcRenderer.send('cap:error', msg)
})
