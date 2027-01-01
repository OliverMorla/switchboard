import { create } from 'zustand'
import type { HostEvent } from '@shared/host-input'

/**
 * The viewer's own connection to the shared computer's Switchboard Host (resources/host), for what the
 * computer's normal input can't reach: windows running as administrator, and the UAC, sign-in and lock
 * screens. Host runs as SYSTEM and checks this device itself: your Tailscale account (through
 * `tailscale serve`), then a ticket it gave this device after its PIN once. The ticket stays on this
 * device, so nothing running on the shared computer can borrow it to answer an admin prompt.
 */
export type HostPhase = 'off' | 'connecting' | 'pin' | 'ready' | 'denied' | 'offline'

interface HostState {
  phase: HostPhase
  /** Why Host said no (another account), or why the PIN failed. */
  message?: string
  /** Seconds before another PIN may be tried. */
  wait: number
  /** Host's view: a secure desktop in front (UAC, sign-in, lock), and the virtual screen's size. */
  secure: boolean
  desktop: string
  size: { w: number; h: number }
}

export const useHost = create<HostState>(() => ({ phase: 'off', wait: 0, secure: false, desktop: '', size: { w: 0, h: 0 } }))

const TICKET = 'sb.hostTicket:'

/**
 * Host's WebSocket for its page's address (`https://pc.tailnet.ts.net:7318/`), or null for anything else.
 * Host runs on the computer being watched, so its page must be on the same machine name as that
 * computer's hub (`hub`, the address this viewer reaches it at): a hub can't point the PIN and the
 * admin-window input anywhere else.
 */
export function hostSocketUrl(page: string | undefined, hub: string): string | null {
  if (!page) return null
  try {
    const u = new URL(page)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.hostname.toLowerCase() !== new URL(hub).hostname.toLowerCase()) return null
    return `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}/ws`
  } catch {
    return null
  }
}

class HostLink {
  private ws: WebSocket | null = null
  private url = ''
  private origin = ''
  private retry?: ReturnType<typeof setTimeout>
  private wanted = false
  /** Host's picture is shown: ask for the next frame as each one arrives. */
  private watching = false
  onFrame: ((jpeg: Blob) => void) | null = null

  /** Connect (or stay connected) to this Host page's computer, whose hub this viewer reaches at `hub`. */
  open(page: string | undefined, hub: string): void {
    const url = hostSocketUrl(page, hub)
    if (!url) return this.close()
    this.wanted = true
    if (this.ws && this.url === url) return
    this.close(false)
    this.wanted = true
    this.url = url
    this.origin = new URL(page!).origin
    this.connect()
  }

  close(reset = true): void {
    this.wanted = false
    clearTimeout(this.retry)
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onclose = null
      ws.close()
    }
    if (reset) useHost.setState({ phase: 'off', message: undefined, secure: false, desktop: '' })
  }

  private connect(): void {
    useHost.setState({ phase: 'connecting', message: undefined })
    const ws = new WebSocket(this.url)
    ws.binaryType = 'blob'
    this.ws = ws
    ws.onopen = () => this.send({ t: 'hello', ticket: localStorage.getItem(TICKET + this.origin) ?? undefined })
    ws.onmessage = (ev) => {
      if (ws !== this.ws) return
      if (typeof ev.data !== 'string') {
        if (this.watching) {
          this.onFrame?.(ev.data as Blob)
          this.send({ t: 'next' })
        }
        return
      }
      let m: Record<string, unknown>
      try {
        m = JSON.parse(ev.data as string)
      } catch {
        return
      }
      if (m.t === 'denied') {
        this.wanted = false
        useHost.setState({ phase: 'denied', message: typeof m.message === 'string' ? m.message.slice(0, 300) : undefined })
      } else if (m.t === 'pin') {
        localStorage.removeItem(TICKET + this.origin)
        useHost.setState({ phase: 'pin', wait: typeof m.wait === 'number' ? m.wait : 0, message: typeof m.error === 'string' ? m.error.slice(0, 200) : undefined })
      } else if (m.t === 'ok') {
        if (typeof m.ticket === 'string') localStorage.setItem(TICKET + this.origin, m.ticket)
        useHost.setState({ phase: 'ready', message: undefined, wait: 0 })
        if (this.watching) this.send({ t: 'next' })
      } else if (m.t === 'state') {
        useHost.setState({
          secure: m.secure === true,
          desktop: typeof m.desktop === 'string' ? m.desktop : '',
          size: { w: typeof m.w === 'number' ? m.w : 0, h: typeof m.h === 'number' ? m.h : 0 }
        })
      }
    }
    ws.onclose = () => {
      if (ws !== this.ws) return
      this.ws = null
      if (!this.wanted) return
      if (useHost.getState().phase !== 'denied') useHost.setState({ phase: 'offline' })
      this.retry = setTimeout(() => this.wanted && this.connect(), 3000)
    }
  }

  private send(m: object): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(m))
    return true
  }

  pin(pin: string, remember: boolean, device: string): void {
    this.send({ t: 'pin', pin, remember, device: device.slice(0, 60) })
  }

  /** Mouse and keys through Host. False when it isn't ready (the caller keeps them). */
  input(events: HostEvent[]): boolean {
    if (useHost.getState().phase !== 'ready') return false
    for (const e of events) this.send({ t: 'in', e })
    return true
  }

  /** Show Host's own picture (a secure screen the stream can't capture), as JPEGs, about 15 a second. */
  watch(on: boolean, width = 1920): void {
    if (on === this.watching) return
    this.watching = on
    if (on) {
      this.send({ t: 'view', w: Math.max(640, Math.min(3840, Math.round(width))), q: 75 })
      this.send({ t: 'next' })
    }
  }

  /** Ctrl+Alt+Del on the computer (only Host can send it). */
  sas(): void {
    this.send({ t: 'sas' })
  }
}

export const hostLink = new HostLink()
