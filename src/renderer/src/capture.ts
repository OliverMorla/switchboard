import '@fontsource-variable/inter'

// Runs in the small "screen shared" bar. Captures the screen and sends JPEG frames,
// one at a time: the next frame goes out only when the viewer has shown the last one,
// so a slow phone connection gets fewer frames instead of a growing delay.
interface CaptureApi {
  onStart(cb: (o: { sourceId: string; device: string }) => void): void
  onAck(cb: () => void): void
  onSwitch(cb: (o: { sourceId: string }) => void): void
  frame(buf: ArrayBuffer): void
  started(): void
  stop(): void
  error(msg: string): void
}
const api = (window as unknown as { capture: CaptureApi }).capture

const MAX_W = 1600
const MIN_GAP_MS = 33
const text = document.getElementById('text')!
document.getElementById('stop')!.addEventListener('click', () => api.stop())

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

async function capture(sourceId: string): Promise<void> {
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

api.onSwitch(({ sourceId }) => {
  capture(sourceId).catch((e) => api.error(`Couldn't switch screens: ${(e as Error).message}`))
})

api.onStart(async ({ sourceId, device }) => {
  const name = document.createElement('b')
  name.textContent = device
  text.replaceChildren('Screen shared with ', name)
  try {
    await capture(sourceId)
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
})
