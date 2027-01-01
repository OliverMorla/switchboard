import '@fontsource-variable/inter'
import type { PadState, StreamSettings, StreamSignal, StreamStart } from '@shared/protocol'
import { cleanSettings, codecKey, fullColor, orderCodecs, targetMbps, targetSize, tuneAnswer } from '@shared/stream'

// Runs in the small "screen shared" bar. Two ways to send the screen:
//  - a peer-to-peer stream (WebRTC): hardware H.264/AV1/VP9 video, sound, and input and
//    controllers over data channels; or Sharp text, 4:4:4 frames encoded here and sent over
//    a data channel;
//  - JPEG pictures over the hub, one at a time, for viewers that can't take a stream.

type Size = { w: number; h: number }
interface StartMsg {
  sourceId: string
  device: string
  size: Size
  stream?: StreamStart
  platform: string
}
interface CaptureApi {
  onStart(cb: (o: StartMsg) => void): void
  onAck(cb: () => void): void
  onSwitch(cb: (o: { sourceId: string; size: Size }) => void): void
  onSignal(cb: (s: StreamSignal) => void): void
  onRumble(cb: (r: { i: number; large: number; small: number }) => void): void
  frame(buf: ArrayBuffer): void
  signal(s: StreamSignal): void
  input(e: unknown): void
  pad(p: PadState): void
  padOff(i: number): void
  started(o?: { rtc?: boolean; audio?: boolean }): void
  stop(): void
  error(msg: string): void
}
const api = (window as unknown as { capture: CaptureApi }).capture

const text = document.getElementById('text')!
document.getElementById('stop')!.addEventListener('click', () => api.stop())

let sourceId = ''
let size: Size = { w: 1920, h: 1080 }
let streamer: Streamer | null = null
let device = ''

function label(s?: StreamSettings): void {
  const name = document.createElement('b')
  name.textContent = device
  const extra = s ? [s.mode === 'gaming' ? 'Gaming' : '', fullColor(s) ? '4:4:4' : ''].filter(Boolean) : []
  text.replaceChildren('Screen shared with ', name, extra.length ? ` · ${extra.join(' · ')}` : '')
}

api.onStart(async (o) => {
  // Started again (it couldn't start on the lock screen): nothing of the first try stays.
  streamer?.close()
  streamer = null
  sourceId = o.sourceId
  size = o.size ?? size
  device = o.device
  label(o.stream ? cleanSettings(o.stream.settings) : undefined)
  if (o.stream && 'RTCPeerConnection' in window) {
    streamer = new Streamer(o.stream, o.platform)
    try {
      await streamer.start()
    } catch (e) {
      return api.error(`Couldn't start the stream: ${(e as Error).message}`)
    }
  } else await startJpeg()
})

api.onSwitch((o) => {
  sourceId = o.sourceId
  size = o.size ?? size
  const run = streamer ? streamer.recapture() : grabJpeg()
  run.catch((e) => api.error(`Couldn't switch screens: ${(e as Error).message}`))
})

api.onSignal((s) => {
  if (s.kind !== 'fallback') return void streamer?.signal(s).catch((e) => console.error('[capture] signal', e))
  // The viewer couldn't connect directly: send pictures over the hub instead.
  streamer?.close()
  streamer = null
  label()
  void startJpeg()
})
api.onRumble((r) => streamer?.send('ctrl', { t: 'rumble', ...r }))

// ── Peer-to-peer stream ──────────────────────────────────────────────────────

/** Data channel messages above this are split; Chromium accepts 256 KiB but smaller pieces interleave better. */
const PIECE = 60 * 1024

class Streamer {
  private pc!: RTCPeerConnection
  private videoTx!: RTCRtpTransceiver
  private audioTx!: RTCRtpTransceiver
  private ch = new Map<string, RTCDataChannel>()
  private media: MediaStream | null = null
  private settings: StreamSettings
  private hasAudio = false
  private ice: RTCIceCandidateInit[] = []
  private sharp: Sharp | null = null
  private padSeq = new Map<number, number>()
  private statsTimer?: ReturnType<typeof setInterval>
  private lastTx = { bytes: 0, frames: 0, encode: 0, at: 0 }
  private applying = Promise.resolve()

  constructor(
    private req: StreamStart,
    private platform: string
  ) {
    this.settings = cleanSettings(req.settings)
  }

  async start(): Promise<void> {
    const pc = (this.pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' }))
    pc.onicecandidate = (e) => api.signal({ kind: 'ice', c: e.candidate ? { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex } : null })
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') this.forceKey()
    }

    // Input and settings in order; pointer spots and controllers unordered, newest wins.
    this.open('ctrl', { ordered: true }, (m) => this.onCtrl(m))
    this.open('input', { ordered: true }, (m) => this.onInput(m))
    this.open('fast', { ordered: false, maxRetransmits: 0 }, (m) => this.onInput(m))
    this.open('sharp', { ordered: true })

    this.media = await this.grab()
    const video = this.media.getVideoTracks()[0]!
    this.hint(video)
    this.videoTx = pc.addTransceiver(fullColor(this.settings) ? 'video' : video, { direction: 'sendonly', streams: [this.media] })
    this.audioTx = pc.addTransceiver(this.media.getAudioTracks()[0] ?? 'audio', { direction: 'sendonly', streams: [this.media] })
    this.prefer()
    api.started({ rtc: true, audio: this.hasAudio })
    await this.offer()
    if (fullColor(this.settings)) this.startSharp()
    this.statsTimer = setInterval(() => void this.stats(), 1000)
  }

  private open(name: string, init: RTCDataChannelInit, on?: (m: unknown) => void): void {
    const c = this.pc.createDataChannel(name, init)
    c.binaryType = 'arraybuffer'
    if (on)
      c.onmessage = (e) => {
        if (typeof e.data !== 'string' || e.data.length > 8192) return
        try {
          on(JSON.parse(e.data))
        } catch {
          /* not ours */
        }
      }
    this.ch.set(name, c)
  }

  send(name: string, m: unknown): void {
    const c = this.ch.get(name)
    if (c?.readyState === 'open') c.send(JSON.stringify(m))
  }

  private onInput(m: unknown): void {
    const x = m as { pad?: PadState; n?: number; off?: number }
    if (x.pad) {
      // Unordered: drop a state older than one already applied.
      const i = x.pad.i
      const n = typeof x.n === 'number' ? x.n : 0
      if (n && n <= (this.padSeq.get(i) ?? 0)) return
      this.padSeq.set(i, n)
      return api.pad(x.pad)
    }
    if (typeof x.off === 'number') {
      this.padSeq.delete(x.off)
      return api.padOff(x.off)
    }
    api.input(m) // checked in the main process
  }

  private onCtrl(m: unknown): void {
    const x = m as { t?: string; v?: unknown }
    if (x.t === 'settings') this.apply(cleanSettings(x.v))
    else if (x.t === 'key') this.forceKey()
  }

  /** The screen (and sound, when asked and on Windows) at the size and rate the settings want. */
  private async grab(): Promise<MediaStream> {
    const t = targetSize(size, this.settings)
    const video = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: t.w, maxHeight: t.h, maxFrameRate: this.settings.fps } }
    const wantAudio = this.settings.audio && this.platform === 'win32'
    if (wantAudio) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } }, video } as unknown as MediaStreamConstraints)
        this.hasAudio = s.getAudioTracks().length > 0
        return s
      } catch {
        // Sound capture can fail on its own (no output device): carry on without it.
      }
    }
    this.hasAudio = false
    return navigator.mediaDevices.getUserMedia({ audio: false, video } as unknown as MediaStreamConstraints)
  }

  /** Motion for games (keep the frame rate), detail for desktop work (keep text sharp). */
  private hint(track: MediaStreamTrack): void {
    track.contentHint = this.settings.mode === 'gaming' ? 'motion' : 'detail'
  }

  private prefer(): void {
    const send = RTCRtpSender.getCapabilities('video')?.codecs ?? []
    try {
      this.videoTx.setCodecPreferences(orderCodecs(send, this.settings.codec, this.req.recv))
    } catch {
      // Older engines check preferences against what they can receive.
      try {
        const recv = RTCRtpReceiver.getCapabilities('video')?.codecs ?? []
        this.videoTx.setCodecPreferences(orderCodecs(recv, this.settings.codec, this.req.recv))
      } catch {
        /* default order */
      }
    }
  }

  private async offer(): Promise<void> {
    const o = await this.pc.createOffer()
    await this.pc.setLocalDescription(o)
    api.signal({ kind: 'offer', sdp: this.pc.localDescription!.sdp })
  }

  async signal(s: StreamSignal): Promise<void> {
    if (s.kind === 'answer') {
      const t = targetSize(size, this.settings)
      // Start at the target bitrate instead of ramping up from 300 kbps.
      const sdp = tuneAnswer(s.sdp, { startKbps: Math.min(targetMbps(this.settings, t), 40) * 1000, stereo: true })
      await this.pc.setRemoteDescription({ type: 'answer', sdp })
      for (const c of this.ice.splice(0)) await this.pc.addIceCandidate(c).catch(() => {})
      await this.tune()
    } else if (s.kind === 'ice') {
      if (!s.c) return
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(s.c).catch(() => {})
      else this.ice.push(s.c)
    }
  }

  /** Bitrate, frame rate and what to give up first when the network is short. */
  private async tune(): Promise<void> {
    const sender = this.videoTx.sender
    const p = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string }
    if (!p.encodings?.length) return
    const t = targetSize(size, this.settings)
    const e = p.encodings[0]!
    e.maxBitrate = targetMbps(this.settings, t) * 1e6
    e.maxFramerate = this.settings.fps
    e.priority = 'high'
    e.networkPriority = 'high'
    // Short of bits or time, Gaming keeps every frame; Balanced gives a little of both rather than
    // dropping to a few frames a second to keep full resolution (WebRTC's choice for screen content).
    p.degradationPreference = this.settings.mode === 'gaming' ? 'maintain-framerate' : 'balanced'
    try {
      await sender.setParameters(p)
    } catch {
      delete p.degradationPreference
      await sender.setParameters(p).catch(() => {})
    }
  }

  /** New settings from the viewer, one change at a time. */
  apply(next: StreamSettings): void {
    this.applying = this.applying.then(() => this.applyNow(next)).catch((e) => console.error('[capture] settings', e))
  }

  private async applyNow(next: StreamSettings): Promise<void> {
    const prev = this.settings
    this.settings = next
    label(next)
    const fitChanged = next.res === -1 && (prev.fit?.w !== next.fit?.w || prev.fit?.h !== next.fit?.h)
    if (prev.res !== next.res || prev.fps !== next.fps || fitChanged || (next.audio && !this.hasAudio && !prev.audio)) await this.recapture()
    const video = this.media?.getVideoTracks()[0]
    if (video) this.hint(video)
    for (const a of this.media?.getAudioTracks() ?? []) a.enabled = next.audio
    const wasSharp = fullColor(prev)
    const isSharp = fullColor(next)
    if (wasSharp && !isSharp) {
      this.stopSharp()
      await this.videoTx.sender.replaceTrack(video ?? null)
    } else if (!wasSharp && isSharp) {
      await this.videoTx.sender.replaceTrack(null)
      this.startSharp()
    } else if (isSharp) this.sharp?.update(next)
    if (prev.codec !== next.codec && !isSharp) {
      this.prefer()
      await this.offer() // the answer brings tune()
    } else await this.tune()
    api.started({ rtc: true, audio: this.hasAudio })
  }

  /** Capture again (another monitor, size, rate or sound) and swap the tracks without renegotiating. */
  async recapture(): Promise<void> {
    const next = await this.grab()
    const old = this.media
    this.media = next
    const video = next.getVideoTracks()[0]!
    this.hint(video)
    await this.videoTx.sender.replaceTrack(fullColor(this.settings) ? null : video)
    await this.audioTx.sender.replaceTrack(next.getAudioTracks()[0] ?? null)
    this.sharp?.setTrack(video)
    old?.getTracks().forEach((t) => t.stop())
  }

  private forceKey(): void {
    this.sharp?.key()
  }

  private startSharp(): void {
    const video = this.media?.getVideoTracks()[0]
    const ch = this.ch.get('sharp')
    if (!video || !ch) return
    this.sharp = new Sharp(video, ch, this.settings, (m) => this.send('ctrl', m))
  }

  private stopSharp(): void {
    this.sharp?.close()
    this.sharp = null
  }

  /** What the encoder is doing, for the viewer's stats: hardware or not, frame rate, what limits quality. */
  private async stats(): Promise<void> {
    if (this.sharp) return this.send('ctrl', { t: 'tx', ...this.sharp.stats() })
    const r = await this.videoTx.sender.getStats().catch(() => null)
    r?.forEach((x) => {
      if (x.type !== 'outbound-rtp' || x.kind !== 'video') return
      const now = performance.now()
      const frames = x.framesEncoded ?? 0
      const encode = x.totalEncodeTime ?? 0
      const df = frames - this.lastTx.frames
      const encMs = df > 0 ? ((encode - this.lastTx.encode) / df) * 1000 : undefined
      let codec: string | undefined
      if (x.codecId) codec = codecKey(r.get(x.codecId)?.mimeType ?? '')
      this.lastTx = { bytes: x.bytesSent ?? 0, frames, encode, at: now }
      this.send('ctrl', {
        t: 'tx',
        enc: x.encoderImplementation,
        hw: x.powerEfficientEncoder,
        fps: x.framesPerSecond,
        w: x.frameWidth,
        h: x.frameHeight,
        limit: x.qualityLimitationReason,
        target: x.targetBitrate,
        encMs,
        codec
      })
    })
  }

  close(): void {
    clearInterval(this.statsTimer)
    this.stopSharp()
    this.pc?.close()
    this.media?.getTracks().forEach((t) => t.stop())
  }
}

// ── Sharp text: 4:4:4 frames encoded here ────────────────────────────────────

type Processor = new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> }
const TrackProcessor = (window as unknown as { MediaStreamTrackProcessor?: Processor }).MediaStreamTrackProcessor

/** Codec strings with full-color chroma (profile 1 / High) at a level that covers 4K60. */
const SHARP_CODECS = { vp9: 'vp09.01.51.08.03', av1: 'av01.1.13M.08.0.000' }

/**
 * WebRTC can't send 4:4:4, so Sharp text encodes each frame with WebCodecs (VP9 profile 1, or
 * AV1 High) on the CPU and sends it over a reliable data channel. Frames are skipped, never
 * queued, when the encoder or the network falls behind, so delay stays low.
 */
class Sharp {
  private enc: VideoEncoder | null = null
  private reader: ReadableStreamDefaultReader<VideoFrame> | null = null
  private track: MediaStreamTrack
  private dims = { w: 0, h: 0 }
  private codec = SHARP_CODECS.vp9
  private needKey = true
  private id = 0
  private last = 0
  private closed = false
  private sent = { frames: 0, encMs: 0, at: performance.now() }
  private started = new Map<number, number>()

  constructor(
    track: MediaStreamTrack,
    private ch: RTCDataChannel,
    private settings: StreamSettings,
    private ctrl: (m: unknown) => void
  ) {
    this.track = track.clone()
    void this.run()
  }

  update(s: StreamSettings): void {
    const codecChanged = (s.codec === 'av1') !== (this.settings.codec === 'av1')
    this.settings = s
    if (codecChanged) this.dims = { w: 0, h: 0 } // reconfigure with the next frame
    else if (this.enc?.state === 'configured') this.configure(this.dims.w, this.dims.h)
  }

  setTrack(t: MediaStreamTrack): void {
    this.reader?.cancel().catch(() => {})
    this.track.stop()
    this.track = t.clone()
    this.needKey = true
    void this.run()
  }

  key(): void {
    this.needKey = true
  }

  private configure(w: number, h: number): void {
    this.dims = { w, h }
    this.codec = this.settings.codec === 'av1' ? SHARP_CODECS.av1 : SHARP_CODECS.vp9
    const mbps = targetMbps({ ...this.settings, mode: 'balanced' }, { w, h })
    const config: VideoEncoderConfig = {
      codec: this.codec,
      width: w,
      height: h,
      bitrate: mbps * 1e6,
      framerate: this.settings.fps,
      latencyMode: 'realtime',
      bitrateMode: 'variable',
      hardwareAcceleration: 'prefer-software'
    }
    ;(config as VideoEncoderConfig & { contentHint?: string }).contentHint = 'text'
    if (!this.enc || this.enc.state === 'closed')
      this.enc = new VideoEncoder({
        output: (chunk, meta) => this.output(chunk, meta),
        error: (e) => {
          this.ctrl({ t: 'sharpError', message: e.message })
          this.dims = { w: 0, h: 0 }
        }
      })
    this.enc.configure(config)
    this.needKey = true
  }

  private async run(): Promise<void> {
    if (!TrackProcessor) return this.ctrl({ t: 'sharpError', message: 'This version of the app can’t encode Sharp text.' })
    const reader = new TrackProcessor({ track: this.track }).readable.getReader()
    this.reader = reader
    for (;;) {
      const { value: frame, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
      if (done || !frame) return
      if (this.closed || reader !== this.reader) {
        frame.close()
        return
      }
      this.take(frame)
    }
  }

  private take(frame: VideoFrame): void {
    const now = performance.now()
    const w = frame.displayWidth & ~1
    const h = frame.displayHeight & ~1
    // Frame rate cap, and skip (never queue) when the encoder or the network is behind. What's
    // waiting to go is capped at about three frames: anything queued is that much delay on screen.
    const behind = (this.enc?.encodeQueueSize ?? 0) > 1 || this.ch.bufferedAmount > this.sendBudget() || this.ch.readyState !== 'open'
    if (now - this.last < 1000 / this.settings.fps - 2 || behind) return frame.close()
    if (w !== this.dims.w || h !== this.dims.h || !this.enc || this.enc.state !== 'configured') {
      try {
        this.configure(w, h)
      } catch (e) {
        frame.close()
        return this.ctrl({ t: 'sharpError', message: (e as Error).message })
      }
    }
    this.last = now
    this.started.set(frame.timestamp, now)
    this.enc!.encode(frame, { keyFrame: this.needKey })
    this.needKey = false
    frame.close()
  }

  /** Bytes allowed to wait in the data channel: three frames at the target bitrate, at least 512 KiB (a key frame). */
  private sendBudget(): number {
    const mbps = targetMbps({ ...this.settings, mode: 'balanced' }, this.dims.w ? this.dims : { w: 1920, h: 1080 })
    return Math.max(512 * 1024, ((mbps * 1e6) / 8 / this.settings.fps) * 3)
  }

  private output(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
    const t0 = this.started.get(chunk.timestamp)
    this.started.delete(chunk.timestamp)
    if (t0 !== undefined) this.sent.encMs = this.sent.encMs * 0.9 + (performance.now() - t0) * 0.1
    this.sent.frames++
    if (meta?.decoderConfig) this.ctrl({ t: 'sharpCfg', codec: meta.decoderConfig.codec || this.codec, w: this.dims.w, h: this.dims.h })
    // [u8 flags: 1 key, 2 first, 4 last][u32 frame id][f64 timestamp] then the data, in pieces.
    const data = new Uint8Array(chunk.byteLength)
    chunk.copyTo(data)
    const id = ++this.id >>> 0
    for (let off = 0; off < data.length || off === 0; off += PIECE) {
      const part = data.subarray(off, off + PIECE)
      const buf = new Uint8Array(13 + part.length)
      const v = new DataView(buf.buffer)
      v.setUint8(0, (chunk.type === 'key' ? 1 : 0) | (off === 0 ? 2 : 0) | (off + PIECE >= data.length ? 4 : 0))
      v.setUint32(1, id)
      v.setFloat64(5, chunk.timestamp)
      buf.set(part, 13)
      if (this.ch.readyState === 'open') this.ch.send(buf)
      if (!data.length) break
    }
  }

  stats(): Record<string, unknown> {
    const now = performance.now()
    const fps = (this.sent.frames * 1000) / Math.max(1, now - this.sent.at)
    this.sent.frames = 0
    this.sent.at = now
    return { enc: this.codec.startsWith('av01') ? 'AV1 4:4:4 (CPU)' : 'VP9 4:4:4 (CPU)', hw: false, fps, w: this.dims.w, h: this.dims.h, encMs: this.sent.encMs, codec: this.codec.startsWith('av01') ? 'av1' : 'vp9', sharp: true }
  }

  close(): void {
    this.closed = true
    this.reader?.cancel().catch(() => {})
    this.track.stop()
    if (this.enc && this.enc.state !== 'closed') this.enc.close()
  }
}

// ── JPEG pictures over the hub ───────────────────────────────────────────────

const MAX_W = 1600
const MIN_GAP_MS = 33
/** Frames allowed in flight before the viewer acknowledges one. */
const CREDITS = 3
let credits = CREDITS
let last = 0
let quality = 0.62

api.onAck(() => {
  credits = Math.min(CREDITS, credits + 1)
})

let video: HTMLVideoElement | null = null
let stream: MediaStream | null = null
const canvas = document.createElement('canvas')
const ctx = canvas.getContext('2d', { alpha: false })!
let fresh = true

async function grabJpeg(): Promise<void> {
  const next = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: 2560, maxFrameRate: 30 } }
  } as unknown as MediaStreamConstraints)
  stream?.getTracks().forEach((t) => t.stop())
  stream = next
  if (!video) {
    video = document.createElement('video')
    video.muted = true
  }
  video.srcObject = next
  await video.play()
  fresh = true
}

async function startJpeg(): Promise<void> {
  try {
    await grabJpeg()
  } catch (e) {
    return api.error(`Couldn't capture the screen: ${(e as Error).message}`)
  }
  api.started()

  const send = async (): Promise<void> => {
    const v = video
    if (!v) return
    const now = performance.now()
    // A lost acknowledgement mustn't freeze the picture.
    if (credits === 0 && now - last > 1500) credits = 1
    if (credits > 0 && now - last >= MIN_GAP_MS && v.videoWidth && fresh) {
      const scale = Math.min(1, MAX_W / v.videoWidth)
      canvas.width = Math.round(v.videoWidth * scale)
      canvas.height = Math.round(v.videoHeight * scale)
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
      credits--
      last = now
      fresh = false
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality))
      if (blob) {
        // Keep frames under ~180 KB so they move quickly over a phone connection.
        quality = blob.size > 180_000 ? Math.max(0.35, quality - 0.05) : Math.min(0.72, quality + 0.01)
        api.frame(await blob.arrayBuffer())
      }
    }
  }

  // Only encode when the screen actually changed: a still desktop costs next to nothing.
  const rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype
  const onFrame = (): void => {
    fresh = true
    video?.requestVideoFrameCallback(onFrame)
  }
  if (rvfc) video!.requestVideoFrameCallback(onFrame)
  const loop = async (): Promise<void> => {
    if (!rvfc) fresh = true
    await send()
    setTimeout(() => void loop(), fresh ? 16 : 60)
  }
  void loop()
}

window.addEventListener('beforeunload', () => streamer?.close())
