import { Endpointer, mergeResults, sayChunks } from './speakable'
import { hub } from './client'
import { micId, micProblem, openMic } from './mic'
import { desktop } from './platform'
import { isIos, isStandalone } from './push'
import { useStore } from './store'

/**
 * Ears and a voice for voice mode. Hearing uses the browser's own speech recognition, except in an
 * iPhone's Home Screen app, which has none: there the phone records and the hub transcribes, through
 * the speech server in Settings → Voice. Talking always uses the phone's own voices.
 */

interface Recognition {
  continuous: boolean
  interimResults: boolean
  lang: string
  /** Newer Chrome listens to the microphone it's given; others ignore it and use the default. */
  start(track?: MediaStreamTrack): void
  stop(): void
  abort(): void
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
export const SpeechApi = (() => {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
})()

export interface Heard {
  /** What's been said so far, as it changes. */
  onText?: (t: string) => void
  /** How loud it is, 0–1. */
  onLevel?: (n: number) => void
  /** They stopped talking; the recording is being written down. */
  onWriting?: () => void
  /** Record from this microphone, already open, and leave it open (the wake word's). */
  stream?: MediaStream
  /** How long a quiet ends it, ms. */
  endMs?: number
  /** How long to wait for any talking at all, ms. */
  giveUpMs?: number
}

/** `code` says what would fix it. */
export class VoiceProblem extends Error {
  constructor(
    readonly code: 'insecure' | 'denied' | 'unsupported' | 'failed',
    message: string
  ) {
    super(message)
  }
}

export interface Listening {
  /** Resolves with what was said ('' when nothing was). */
  text: Promise<string>
  /** Done talking: take what was said so far. */
  finish(): void
  cancel(): void
}

const canRecord = (): boolean => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'
const homeScreenIphone = isIos && isStandalone

/** Which way this device hears. The hub's server only where the browser can't. */
export function earKind(): 'browser' | 'record' | null {
  const server = !!useStore.getState().hub?.options.voice?.ready && canRecord()
  if (desktop) return server ? 'record' : null
  if (homeScreenIphone) return server ? 'record' : SpeechApi ? 'browser' : null
  // A picked microphone is only sure to be used by recording: recognition may listen to the default one.
  if (server && micId()) return 'record'
  return SpeechApi ? 'browser' : server ? 'record' : null
}

const NEEDS_SERVER = 'An iPhone can’t turn speech into text in a Home Screen app. Add a speech key in Settings → Voice, or open Switchboard in Safari.'

/** Listen until they stop talking. Call it from a tap the first time. */
export function listen(o: Heard = {}): Listening {
  if (!window.isSecureContext) return failed(new VoiceProblem('insecure', 'The microphone only works over HTTPS. Turn on “Tailscale HTTPS” in Settings → Devices on your computer.'))
  const kind = earKind()
  if (kind === 'browser') return byBrowser(o)
  if (kind === 'record') return byRecording(o)
  return failed(new VoiceProblem('unsupported', homeScreenIphone ? NEEDS_SERVER : 'This browser can’t turn speech into text. Add a speech key in Settings → Voice.'))
}

const failed = (e: Error): Listening => {
  const text = Promise.reject(e)
  text.catch(() => undefined)
  return { text, finish: () => undefined, cancel: () => undefined }
}

const END_PAUSE_MS = 1700
const NOTHING_MS = 15_000

function byBrowser(o: Heard): Listening {
  const rec = new SpeechApi!()
  rec.continuous = true
  rec.interimResults = true
  rec.lang = navigator.language || 'en-US'
  let said = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let glow: ReturnType<typeof setInterval> | undefined
  let level = 0
  let error: VoiceProblem | undefined
  let gone = false
  let mic: MediaStream | undefined
  const text = new Promise<string>((resolve, reject) => {
    const arm = (ms: number): void => {
      clearTimeout(timer)
      timer = setTimeout(() => rec.stop(), ms)
    }
    rec.onresult = (e) => {
      const parts = Array.from({ length: e.results.length }, (_, i) => e.results[i]![0].transcript)
      said = mergeResults(parts)
      o.onText?.(said)
      level = 1
      arm(END_PAUSE_MS)
    }
    rec.onerror = (e) => {
      if (e.error === 'aborted' || e.error === 'no-speech') return
      if (homeScreenIphone || e.error === 'service-not-allowed') error = new VoiceProblem('unsupported', homeScreenIphone ? NEEDS_SERVER : 'Speech to text is off on this device. On an iPhone, turn on Settings → General → Keyboard → Enable Dictation.')
      else if (e.error === 'not-allowed') error = new VoiceProblem('denied', 'Let Switchboard use the microphone: allow it in your browser’s site settings.')
      else error = new VoiceProblem('failed', e.error === 'network' ? 'Speech to text needs the internet, and it isn’t answering.' : `Listening stopped (${e.error}).`)
    }
    rec.onend = () => {
      clearTimeout(timer)
      clearInterval(glow)
      mic?.getTracks().forEach((t) => t.stop())
      o.onLevel?.(0)
      if (gone) resolve('')
      else if (error && !said) reject(error)
      else resolve(said)
    }
    const begin = (): void => {
      try {
        audioMode('play-and-record')
        rec.start(...(mic ? [mic.getAudioTracks()[0]!] : []))
        arm(NOTHING_MS)
        // Browsers don't say how loud it is while recognizing: each new word gives the lamp a pulse.
        glow = setInterval(() => {
          level *= 0.86
          o.onLevel?.(level * 0.7)
        }, 50)
      } catch (e) {
        mic?.getTracks().forEach((t) => t.stop())
        reject(new VoiceProblem('failed', `Couldn’t start listening: ${(e as Error).message}`))
      }
    }
    // An iPhone can't have both a recording and speech recognition going: there it's the phone's own choice.
    if (!micId() || isIos) begin()
    else
      void openMic().then(
        (s) => {
          mic = s
          if (gone) s.getTracks().forEach((t) => t.stop()), resolve('')
          else begin()
        },
        () => (gone ? resolve('') : begin())
      )
  })
  return {
    text,
    finish: () => rec.stop(),
    cancel: () => {
      gone = true
      rec.abort()
    }
  }
}

let audio: AudioContext | null = null
const context = (): AudioContext => (audio ??= new AudioContext())

function byRecording(o: Heard): Listening {
  let stop: (keep: boolean) => void = () => undefined
  let ended: boolean | undefined
  const run = async (): Promise<string> => {
    audioMode('play-and-record')
    let stream: MediaStream
    try {
      stream = o.stream ?? (await openMic())
    } catch (e) {
      throw new VoiceProblem((e as DOMException).name === 'NotAllowedError' ? 'denied' : 'failed', micProblem(e))
    }
    const letGo = (): void => void (o.stream || stream.getTracks().forEach((t) => t.stop()))
    if (ended === false) {
      letGo()
      return ''
    }
    const ctx = context()
    void ctx.resume()
    const source = ctx.createMediaStreamSource(stream)
    const meter = ctx.createAnalyser()
    meter.fftSize = 1024
    source.connect(meter)
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t))
    const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32_000 } : undefined)
    const parts: Blob[] = []
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data)
    const ear = new Endpointer({ endMs: o.endMs ?? END_PAUSE_MS, giveUpMs: o.giveUpMs ?? NOTHING_MS })
    const buf = new Float32Array(meter.fftSize)
    let timer: ReturnType<typeof setInterval> | undefined
    const keep = await new Promise<boolean>((resolve) => {
      let last = performance.now()
      stop = (k) => resolve(k && (ear.talking || k))
      if (ended !== undefined) resolve(ended)
      rec.start()
      timer = setInterval(() => {
        const now = performance.now()
        meter.getFloatTimeDomainData(buf)
        let sum = 0
        for (const x of buf) sum += x * x
        const rms = Math.sqrt(sum / buf.length)
        o.onLevel?.(Math.min(1, rms * 7))
        const said = ear.push(rms, now - last)
        last = now
        if (said === 'end') resolve(true)
        if (said === 'nothing') resolve(false)
      }, 50)
    })
    clearInterval(timer)
    o.onLevel?.(0)
    await new Promise<void>((r) => {
      rec.onstop = () => r()
      rec.stop()
    })
    // Let go of the microphone: while it's held, an iPhone plays the answer quietly, or through the earpiece.
    letGo()
    source.disconnect()
    if (!keep) return ''
    o.onWriting?.()
    try {
      return await hub.transcribe(new Blob(parts, { type: (type ?? rec.mimeType ?? 'audio/webm').split(';')[0] }))
    } catch (e) {
      throw new VoiceProblem('failed', (e as Error).message)
    }
  }
  return {
    text: run(),
    finish: () => ((ended ??= true), stop(true)),
    cancel: () => ((ended ??= false), stop(false))
  }
}

/** Tells Safari what the sound is for: with "playback" it's loud, and the silent switch doesn't mute it. */
function audioMode(type: 'play-and-record' | 'playback'): void {
  const s = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
  try {
    if (s) s.type = type
  } catch {
    /* not that kind of browser */
  }
}

// ── Talking ───────────────────────────────────────────────────────────────────

const VOICE = 'sb.voice'
export interface VoicePrefs {
  /** The voice's URI; '' picks the best one for this device's language. */
  uri: string
  rate: number
  /** Ask the agent for answers short enough to listen to. */
  brief: boolean
}
export function voicePrefs(): VoicePrefs {
  try {
    const v = JSON.parse(localStorage.getItem(VOICE) ?? '{}') as Partial<VoicePrefs>
    return { uri: typeof v.uri === 'string' ? v.uri : '', rate: typeof v.rate === 'number' ? Math.max(0.6, Math.min(1.8, v.rate)) : 1, brief: v.brief !== false }
  } catch {
    return { uri: '', rate: 1, brief: true }
  }
}
export const setVoicePrefs = (p: Partial<VoicePrefs>): void => localStorage.setItem(VOICE, JSON.stringify({ ...voicePrefs(), ...p }))

export const canSpeak = typeof speechSynthesis !== 'undefined'

/** This device's voices for its language, the most natural first. */
export function voices(): SpeechSynthesisVoice[] {
  if (!canSpeak) return []
  const lang = (navigator.language || 'en').slice(0, 2).toLowerCase()
  const score = (v: SpeechSynthesisVoice): number =>
    (/premium/i.test(v.name) ? 8 : 0) + (/natural|neural|siri/i.test(v.name) ? 6 : 0) + (/enhanced/i.test(v.name) ? 5 : 0) + (/google/i.test(v.name) ? 3 : 0) + (v.lang === navigator.language ? 2 : 0) + (v.default ? 1 : 0) - (/eloquence|novelty|compact/i.test(v.voiceURI) ? 4 : 0)
  return speechSynthesis
    .getVoices()
    .filter((v) => v.lang.slice(0, 2).toLowerCase() === lang)
    .sort((a, b) => score(b) - score(a))
}

let saying = 0

/** Phones only let a page talk after a tap: say nothing, quietly, inside one. */
export function unlockVoice(): void {
  if (!canSpeak) return
  const u = new SpeechSynthesisUtterance(' ')
  u.volume = 0
  speechSynthesis.speak(u)
  void context().resume()
}

/** Two soft notes: rising when it starts listening, falling when it has heard you. You can't look while driving. */
export function chime(up: boolean): void {
  if (!audio || audio.state !== 'running') return
  const t = audio.currentTime
  for (const [i, hz] of (up ? [523, 784] : [784, 523]).entries()) {
    const o = audio.createOscillator()
    const g = audio.createGain()
    o.frequency.value = hz
    const at = t + i * 0.09
    g.gain.setValueAtTime(0, at)
    g.gain.linearRampToValueAtTime(0.09, at + 0.015)
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16)
    o.connect(g).connect(audio.destination)
    o.start(at)
    o.stop(at + 0.18)
  }
}

export function hush(): void {
  saying++
  if (canSpeak) speechSynthesis.cancel()
}

/** Read text aloud; resolves when it's finished, or cut off by `hush` or other speech (false). */
export async function readAloud(text: string, onWord?: () => void): Promise<boolean> {
  if (!canSpeak || !text.trim()) return true
  hush()
  const mine = saying
  audioMode('playback')
  const p = voicePrefs()
  const list = voices()
  const voice = list.find((v) => v.voiceURI === p.uri) ?? list[0]
  for (const part of sayChunks(text)) {
    if (mine !== saying) return false
    await new Promise<void>((resolve) => {
      const u = new SpeechSynthesisUtterance(part)
      if (voice) {
        u.voice = voice
        u.lang = voice.lang
      }
      u.rate = p.rate
      let idle = 0
      const done = (): void => {
        clearInterval(watch)
        resolve()
      }
      // Some phones never say that they finished: notice when the voice has gone quiet.
      const watch = setInterval(() => {
        idle = speechSynthesis.speaking && !speechSynthesis.paused ? 0 : idle + 1
        if (idle > 8) done()
      }, 250)
      u.onend = done
      u.onerror = done
      u.onboundary = () => onWord?.()
      u.onstart = () => onWord?.()
      speechSynthesis.speak(u)
    })
  }
  return mine === saying
}

/** Keeps the screen on while it's called (a locked phone stops listening). Returns how to let go. */
export function stayAwake(): () => void {
  let lock: { release(): Promise<void> } | null = null
  let over = false
  const take = (): void => {
    const w = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
    if (over || document.hidden || !w) return
    void w.request('screen').then((l) => {
      if (over) void l.release()
      else lock = l
    }, () => undefined)
  }
  take()
  document.addEventListener('visibilitychange', take)
  return () => {
    over = true
    document.removeEventListener('visibilitychange', take)
    void lock?.release().catch(() => undefined)
  }
}
