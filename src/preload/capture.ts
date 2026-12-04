import { contextBridge, ipcRenderer } from 'electron'

// The screen-sharing bar: captures the screen, streams it, and offers Stop.
contextBridge.exposeInMainWorld('capture', {
  onStart: (cb: (o: unknown) => void) => ipcRenderer.on('cap:start', (_e, o) => cb(o)),
  onAck: (cb: () => void) => ipcRenderer.on('cap:ack', () => cb()),
  onSwitch: (cb: (o: unknown) => void) => ipcRenderer.on('cap:switch', (_e, o) => cb(o)),
  onSignal: (cb: (s: unknown) => void) => ipcRenderer.on('cap:signal', (_e, s) => cb(s)),
  onRumble: (cb: (r: unknown) => void) => ipcRenderer.on('cap:rumble', (_e, r) => cb(r)),
  frame: (buf: ArrayBuffer) => ipcRenderer.send('cap:frame', buf),
  signal: (s: unknown) => ipcRenderer.send('cap:signal', s),
  input: (e: unknown) => ipcRenderer.send('cap:input', e),
  pad: (p: unknown) => ipcRenderer.send('cap:pad', p),
  padOff: (i: number) => ipcRenderer.send('cap:padOff', i),
  started: (o?: { rtc?: boolean; audio?: boolean }) => ipcRenderer.send('cap:started', o),
  stop: () => ipcRenderer.send('cap:stop'),
  error: (msg: string) => ipcRenderer.send('cap:error', msg)
})
