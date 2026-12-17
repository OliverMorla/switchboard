import type { PadState, ScreenInput, StreamSettings, StreamSignal, StreamStart } from '@shared/protocol'
import { streamPath, type NetPath } from './netpath'
import { cleanSettings, DEFAULT_SETTINGS, fullColor } from '@shared/stream'

// The viewer's side of the peer-to-peer remote screen: answers the computer's offer, shows the
// video (or Sharp text frames), and sends input, controllers and settings straight to it.

const PREFS = 'sb.stream'

export function loadSettings(): StreamSettings {
  try {
    return cleanSettings(JSON.parse(localStorage.getItem(PREFS) ?? 'null') ?? DEFAULT_SETTINGS)
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(s: StreamSettings): void {
  localStorage.setItem(PREFS, JSON.stringify({ ...s, fit: undefined }))
}

/** This screen in physical pixels, for "Fit this screen". */
export function screenFit(): { w: number; h: number } {
  const r = window.devicePixelRatio || 1
  const a = Math.round(screen.width * r)
  const b = Math.round(screen.height * r)
  return { w: Math.max(a, b), h: Math.min(a, b) } // landscape, as the computer's screen is
}

const SHARP_PROBE = ['vp09.01.51.08.03', 'av01.1.13M.08.0.000']

/** What this device can decode, sent when it asks to view. */
export async function viewerCaps(): Promise<Omit<StreamStart, 'settings'> | null> {
  if (typeof RTCPeerConnection === 'undefined' || typeof RTCRtpReceiver === 'undefined') return null
  const recv = [...new Set((RTCRtpReceiver.getCapabilities?.('video')?.codecs ?? []).map((c) => c.mimeType).filter((m) => /H264|AV1|VP9|VP8/i.test(m)))]
  let sharp = false
  if (typeof VideoDecoder !== 'undefined') {
    for (const codec of SHARP_PROBE) {
      try {
        if ((await VideoDecoder.isConfigSupported({ codec, codedWidth: 2560, codedHeight: 1440 })).supported) sharp = true
      } catch {
        /* not this one */
      }
    }
  }
  return { recv, sharp }
}

export interface StreamStats {
  w?: number
  h?: number
  fps?: number
  mbps?: number
  codec?: string
  decoder?: string
  hwDecode?: boolean
  rttMs?: number
  lossPct?: number
  /** Time a frame waits to be shown (jitter buffer). */
  bufferMs?: number
  decodeMs?: number
  /** From the computer: its encoder, whether it's hardware, and what limits quality. */
  enc?: string
  hwEncode?: boolean
  encMs?: number
  limit?: string
  sharp?: boolean
  /** What the stream runs over: the local network, Tailscale, the internet. */
  path?: NetPath
}

/** `failed`: never connected (fall back to pictures over the hub). `lost`: it worked, then the path went (a phone that slept): ask again. */
export type StreamPhase = 'connecting' | 'live' | 'failed' | 'lost'
/** No word from the computer's encoder for this long, in view: the picture froze. */
export const FROZEN_MS = 5000

type Send = (s: StreamSignal) => void

/**
 * One viewing session. The computer offers; we answer. Data channels it opens:
 * ctrl (settings, stats, rumble), input (keys, clicks, moves), fast (pointer spots,
 * controllers: unordered, newest wins), sharp (4:4:4 frames).
 */
export class ViewerStream {
  private pc: RTCPeerConnection
  private ch = new Map<string, RTCDataChannel>()
  private media = new MediaStream()
  private video: HTMLVideoElement | null = null
  private canvas: HTMLCanvasElement | null = null
  private ice: RTCIceCandidateInit[] = []
  private statsTimer: ReturnType<typeof setInterval>
  private last = { bytes: 0, at: 0, decode: 0, frames: 0, buffer: 0, emitted: 0, sharpBytes: 0 }
  private tx: Partial<StreamStats> = {}
  private sharp: SharpDecoder | null = null
  private sharpBytes = 0
  private padSeq = 0
  private failTimer?: ReturnType<typeof setTimeout>
  private lostTimer?: ReturnType<typeof setTimeout>
  /** When the computer last said how its encoder is doing (every second while it sends), and when the page was last shown. */
  private heardTx?: number
  private shownAt = performance.now()
  private shown = (): void => void (document.visibilityState === 'visible' && (this.shownAt = performance.now()))
  phase: StreamPhase = 'connecting'

  onPhase: ((p: StreamPhase) => void) | null = null
  onStats: ((s: StreamStats) => void) | null = null
  onRumble: ((i: number, large: number, small: number) => void) | null = null
  /** Sharp text frames started or stopped arriving. */
  onSharp: ((on: boolean) => void) | null = null
  onNotice: ((m: string) => void) | null = null

  constructor(private sendSignal: Send) {
    const pc = (this.pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' }))
    pc.onicecandidate = (e) =>
      this.sendSignal({ kind: 'ice', c: e.candidate ? { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex } : null })
    pc.ontrack = (e) => {
      if (!this.media.getTracks().includes(e.track)) this.media.addTrack(e.track)
      this.tuneReceivers()
      if (this.video && this.video.srcObject !== this.media) this.video.srcObject = this.media
      void this.video?.play().catch(() => {})
    }
    pc.ondatachannel = (e) => this.adopt(e.channel)
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState
      if (s === 'connected') {
        clearTimeout(this.lostTimer)
        this.setPhase('live')
      } else if (this.phase === 'live' && s === 'failed') this.setPhase('lost')
      // Disconnected often comes back by itself (a moment of bad signal); a few seconds of it means gone.
      else if (this.phase === 'live' && s === 'disconnected') {
        clearTimeout(this.lostTimer)
        this.lostTimer = setTimeout(() => this.phase === 'live' && this.pc.connectionState !== 'connected' && this.setPhase('lost'), 5000)
      } else if (s === 'failed') this.setPhase('failed')
    }
    // No direct path within 12 s (a firewall, or Tailscale relaying over TCP): give up so the caller can fall back.
    this.failTimer = setTimeout(() => this.phase === 'connecting' && this.setPhase('failed'), 12_000)
    this.statsTimer = setInterval(() => {
      this.frozen()
      void this.stats()
    }, 1000)
    document.addEventListener('visibilitychange', this.shown)
  }

  /**
   * The computer says how its encoder is doing every second. Silence for longer than `FROZEN_MS`
   * while the page is in view means the picture froze, even if the connection still looks up (it can
   * take ICE 10 s or more to notice): the same as lost, so it's asked for again. Only once it has
   * spoken at all, and not counting time the page was hidden (timers sleep then).
   */
  private frozen(): void {
    if (this.phase !== 'live' || this.heardTx === undefined || document.visibilityState !== 'visible') return
    if (performance.now() - Math.max(this.heardTx, this.shownAt) > FROZEN_MS) this.setPhase('lost')
  }

  private setPhase(p: StreamPhase): void {
    if (this.phase === p) return
    this.phase = p
    clearTimeout(this.failTimer)
    this.onPhase?.(p)
  }

  /** Is the direct path still there? Asked when the page comes back into view. */
  get alive(): boolean {
    const s = this.pc.connectionState
    return s === 'connected' || s === 'connecting' || s === 'new'
  }

  attach(video: HTMLVideoElement | null, canvas: HTMLCanvasElement | null): void {
    this.video = video
    this.canvas = canvas
    if (video && video.srcObject !== this.media) {
      video.srcObject = this.media
      void video.play().catch(() => {})
    }
    this.sharp?.setCanvas(canvas)
  }

  /**
   * Show each frame the moment it's decoded, in every mode: no jitter buffer held back to smooth
   * the timing. On a steady link (a LAN, Tailscale direct) that buffer is pure added delay.
   */
  private tuneReceivers(): void {
    for (const r of this.pc.getReceivers()) {
      const rx = r as unknown as { jitterBufferTarget?: number | null; playoutDelayHint?: number }
      try {
        if ('jitterBufferTarget' in r) rx.jitterBufferTarget = 0
        else rx.playoutDelayHint = 0
      } catch {
        /* not supported here */
      }
    }
  }

  private adopt(c: RTCDataChannel): void {
    c.binaryType = 'arraybuffer'
    this.ch.set(c.label, c)
    if (c.label === 'ctrl')
      c.onmessage = (e) => {
        if (typeof e.data !== 'string') return
        try {
          this.onCtrl(JSON.parse(e.data))
        } catch {
          /* not ours */
        }
      }
    if (c.label === 'sharp')
      c.onmessage = (e) => {
        if (!(e.data instanceof ArrayBuffer)) return
        this.sharpBytes += e.data.byteLength
        this.sharp?.piece(e.data)
      }
  }

  private onCtrl(m: Record<string, unknown>): void {
    switch (m.t) {
      case 'tx':
        this.heardTx = performance.now()
        this.tx = {
          enc: typeof m.enc === 'string' ? m.enc : undefined,
          hwEncode: typeof m.hw === 'boolean' ? m.hw : undefined,
          encMs: typeof m.encMs === 'number' ? m.encMs : undefined,
          limit: typeof m.limit === 'string' ? m.limit : undefined,
          sharp: m.sharp === true
        }
        if (m.sharp === true) this.tx = { ...this.tx, fps: num(m.fps), w: num(m.w), h: num(m.h), codec: typeof m.codec === 'string' ? m.codec : undefined }
        return
      case 'rumble':
        return this.onRumble?.(num(m.i) ?? 0, num(m.large) ?? 0, num(m.small) ?? 0)
      case 'sharpCfg':
        if (typeof m.codec !== 'string') return
        if (!this.sharp) {
          this.sharp = new SharpDecoder(() => this.send('ctrl', { t: 'key' }))
          this.onSharp?.(true)
        }
        this.sharp.setCanvas(this.canvas)
        return this.sharp.configure(m.codec)
      case 'sharpError':
        return this.onNotice?.(`Sharp text stopped: ${String(m.message ?? 'the encoder failed')}`)
    }
  }

  async signal(s: StreamSignal): Promise<void> {
    if (s.kind === 'offer') {
      await this.pc.setRemoteDescription({ type: 'offer', sdp: s.sdp })
      for (const c of this.ice.splice(0)) await this.pc.addIceCandidate(c).catch(() => {})
      this.tuneReceivers()
      const a = await this.pc.createAnswer()
      await this.pc.setLocalDescription(a)
      this.sendSignal({ kind: 'answer', sdp: this.pc.localDescription!.sdp })
    } else if (s.kind === 'ice' && s.c) {
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(s.c).catch(() => {})
      else this.ice.push(s.c)
    }
  }

  private send(name: string, m: unknown): boolean {
    const c = this.ch.get(name)
    if (c?.readyState !== 'open') return false
    c.send(JSON.stringify(m))
    return true
  }

  /** Input straight to the computer. False when the channel isn't open yet (send it through the hub). */
  input(e: ScreenInput): boolean {
    return this.send(e.k === 'to' ? 'fast' : 'input', e)
  }

  pad(p: PadState): void {
    this.send('fast', { pad: p, n: ++this.padSeq })
  }

  padOff(i: number): void {
    this.send('input', { off: i })
  }

  settings(s: StreamSettings): void {
    this.send('ctrl', { t: 'settings', v: s })
    if (!fullColor(s) && this.sharp) {
      this.sharp.close()
      this.sharp = null
      this.onSharp?.(false)
    }
  }

  private async stats(): Promise<void> {
    if (this.sharp) {
      const now = performance.now()
      const mbps = this.last.at ? ((this.sharpBytes - this.last.sharpBytes) * 8) / ((now - this.last.at) * 1000) : undefined
      this.last = { ...this.last, sharpBytes: this.sharpBytes, at: now }
      const rtt = await this.rtt()
      return this.onStats?.({ ...this.tx, mbps, rttMs: rtt, decodeMs: this.sharp.decodeMs, decoder: 'WebCodecs', sharp: true, enc: this.tx.enc, codec: this.tx.codec })
    }
    const r = await this.pc.getStats().catch(() => null)
    if (!r) return
    const out: StreamStats = { ...this.tx }
    r.forEach((x) => {
      if (x.type === 'inbound-rtp' && x.kind === 'video') {
        const now = performance.now()
        const bytes = x.bytesReceived ?? 0
        if (this.last.at) out.mbps = ((bytes - this.last.bytes) * 8) / ((now - this.last.at) * 1000)
        const frames = x.framesDecoded ?? 0
        const decode = x.totalDecodeTime ?? 0
        const df = frames - this.last.frames
        if (df > 0) out.decodeMs = ((decode - this.last.decode) / df) * 1000
        const emitted = x.jitterBufferEmittedCount ?? 0
        const buffer = x.jitterBufferDelay ?? 0
        if (emitted > this.last.emitted) out.bufferMs = ((buffer - this.last.buffer) / (emitted - this.last.emitted)) * 1000
        this.last = { ...this.last, bytes, at: now, frames, decode, emitted, buffer }
        out.fps = x.framesPerSecond
        out.w = x.frameWidth
        out.h = x.frameHeight
        out.decoder = x.decoderImplementation
        out.hwDecode = x.powerEfficientDecoder
        const lost = x.packetsLost ?? 0
        const got = x.packetsReceived ?? 0
        out.lossPct = got + lost > 0 ? (lost / (got + lost)) * 100 : 0
        if (x.codecId) out.codec = (r.get(x.codecId)?.mimeType ?? '').split('/')[1]
      }
      if (x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded' && typeof x.currentRoundTripTime === 'number') out.rttMs = x.currentRoundTripTime * 1000
    })
    if (r) out.path = streamPath(r as unknown as Parameters<typeof streamPath>[0])
    this.onStats?.(out)
  }

  private async rtt(): Promise<number | undefined> {
    const r = await this.pc.getStats().catch(() => null)
    let rtt: number | undefined
    r?.forEach((x) => {
      if (x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded' && typeof x.currentRoundTripTime === 'number') rtt = x.currentRoundTripTime * 1000
    })
    return rtt
  }

  close(): void {
    document.removeEventListener('visibilitychange', this.shown)
    clearInterval(this.statsTimer)
    clearTimeout(this.failTimer)
    clearTimeout(this.lostTimer)
    this.sharp?.close()
    this.pc.close()
    this.media.getTracks().forEach((t) => t.stop())
    if (this.video) this.video.srcObject = null
  }
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** Sharp text: 4:4:4 frames from the data channel, decoded with WebCodecs and drawn as they come. */
class SharpDecoder {
  private dec: VideoDecoder | null = null
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private parts: Uint8Array[] = []
  private key = false
  private ts = 0
  private waitKey = true
  private started = new Map<number, number>()
  decodeMs = 0

  constructor(private askKey: () => void) {}

  setCanvas(c: HTMLCanvasElement | null): void {
    this.canvas = c
    this.ctx = c?.getContext('2d', { alpha: false, desynchronized: true }) ?? null
  }

  configure(codec: string): void {
    if (this.dec && this.dec.state !== 'closed') this.dec.close()
    this.dec = new VideoDecoder({
      output: (f) => this.draw(f),
      error: () => {
        this.waitKey = true
        this.askKey()
      }
    })
    this.dec.configure({ codec, optimizeForLatency: true })
    this.waitKey = true
  }

  piece(buf: ArrayBuffer): void {
    if (buf.byteLength < 13) return
    const v = new DataView(buf)
    const flags = v.getUint8(0)
    if (flags & 2) {
      this.parts = []
      this.key = !!(flags & 1)
      this.ts = v.getFloat64(5)
    }
    this.parts.push(new Uint8Array(buf, 13))
    if (!(flags & 4)) return
    const size = this.parts.reduce((n, p) => n + p.length, 0)
    const data = new Uint8Array(size)
    let off = 0
    for (const p of this.parts) data.set(p, off), (off += p.length)
    this.parts = []
    const d = this.dec
    if (!d || d.state !== 'configured') return
    if (this.waitKey && !this.key) return
    this.waitKey = false
    // Behind: drop to the next key frame rather than showing old frames late.
    if (d.decodeQueueSize > 3) {
      this.waitKey = true
      return this.askKey()
    }
    this.started.set(this.ts, performance.now())
    d.decode(new EncodedVideoChunk({ type: this.key ? 'key' : 'delta', timestamp: this.ts, data }))
  }

  private draw(f: VideoFrame): void {
    const t0 = this.started.get(f.timestamp)
    this.started.delete(f.timestamp)
    if (t0 !== undefined) this.decodeMs = this.decodeMs * 0.9 + (performance.now() - t0) * 0.1
    const c = this.canvas
    if (c && this.ctx) {
      if (c.width !== f.displayWidth || c.height !== f.displayHeight) {
        c.width = f.displayWidth
        c.height = f.displayHeight
      }
      this.ctx.drawImage(f, 0, 0)
    }
    f.close()
  }

  close(): void {
    if (this.dec && this.dec.state !== 'closed') this.dec.close()
    this.dec = null
  }
}
