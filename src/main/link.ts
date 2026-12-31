import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'
import type { ClientMsg, HubInfo, HubMsg, ScreenInput, StreamSignal, StreamStart } from '../shared/protocol'
import type { SnipRequest } from '../shared/snip'

export interface LinkEvents {
  hub: [HubInfo]
  shot: [number, number | undefined]
  /** `sb screenshot`: take one (`req`), or list the screens. */
  snip: [number, SnipRequest | undefined]
  input: [{ x?: number; y?: number; e?: ScreenInput }]
  /** The last: one of the owner's own devices, which the hub vouches for (shown without asking). */
  screenStart: [{ id: string; name: string }, StreamStart | undefined, boolean]
  screenSignal: [StreamSignal]
  /** Whether Stop was pressed on the viewer (rather than its connection dropping). */
  screenStop: [boolean]
  screenForget: [string]
  screenForgetAll: []
  screenInput: [ScreenInput]
  screenAck: []
  screenPick: [string]
  screenDismiss: []
  screenClipIn: [string, boolean]
  screenFile: [{ name: string; path: string; from: string }]
  down: []
}

/** The desktop app's own connection to the hub: screen capture, input and the tray. */
export class DesktopLink extends EventEmitter<LinkEvents> {
  private ws: WebSocket | null = null
  private timer?: NodeJS.Timeout
  private closed = false
  private fails = 0
  hub: HubInfo | null = null

  constructor(private target: () => Promise<{ port: number; token: string }>) {
    super()
  }

  async open(): Promise<void> {
    if (this.closed) return
    let t: { port: number; token: string }
    try {
      t = await this.target()
    } catch {
      return this.retry()
    }
    const ws = new WebSocket(`ws://127.0.0.1:${t.port}/ws?t=${encodeURIComponent(t.token)}&role=desktop`)
    this.ws = ws
    ws.on('open', () => (this.fails = 0))
    ws.on('message', (raw, binary) => {
      if (binary) return
      try {
        this.onMessage(JSON.parse(String(raw)) as HubMsg)
      } catch {
        /* ignore */
      }
    })
    ws.on('close', () => {
      if (this.ws !== ws) return
      this.ws = null
      this.hub = null
      this.emit('screenStop', false)
      this.retry()
    })
    ws.on('error', () => {})
  }

  private retry(): void {
    if (this.closed) return
    this.fails++
    if (this.fails >= 2) this.emit('down')
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.open(), Math.min(5000, 300 * 2 ** this.fails))
  }

  private onMessage(m: HubMsg): void {
    switch (m.t) {
      case 'welcome':
      case 'hub':
        this.hub = m.hub
        return void this.emit('hub', m.hub)
      case 'desktopShot':
        return void this.emit('shot', m.rid, m.maxWidth)
      case 'snipRun':
        return void this.emit('snip', m.rid, m.list ? undefined : m.req)
      case 'desktopInput':
        return void this.emit('input', { x: m.x, y: m.y, e: m.e })
      case 'screenStart':
        return void this.emit('screenStart', m.device, m.stream, m.trusted === true)
      case 'screenSignal':
        return void this.emit('screenSignal', m.s)
      case 'screenStop':
        return void this.emit('screenStop', m.byViewer === true)
      case 'screenForget':
        return void this.emit('screenForget', m.id)
      case 'screenForgetAll':
        return void this.emit('screenForgetAll')
      case 'screenInput':
        return void this.emit('screenInput', m.e)
      case 'screenAck':
        return void this.emit('screenAck')
      case 'screenPick':
        return void this.emit('screenPick', m.display)
      case 'screenDismiss':
        return void this.emit('screenDismiss')
      case 'screenClipIn':
        return void this.emit('screenClipIn', m.text, m.paste === true)
      case 'screenFile':
        return void this.emit('screenFile', { name: m.name, path: m.path, from: m.from })
    }
  }

  send(m: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m))
  }

  sendBinary(buf: Buffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(buf, { binary: true })
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.ws?.close()
  }
}
