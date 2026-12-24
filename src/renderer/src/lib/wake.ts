import { create } from 'zustand'
import { cleanPrefs, micOpen, pickLine, readUtterance, SoundGate, WAKE_OFF, wakeStep, type WakeEvent, type WakePrefs, type WakeState } from '@shared/wake'
import { hub } from './client'
import { micProblem, openMic } from './mic'
import { desktop } from './platform'
import { toast, useStore } from './store'
import { earKind, listen, type Listening } from './voice'

/**
 * Hands-free voice on the desktop app: say a wake word and dictation starts, with no key held.
 *
 * Local: the microphone is read here and its sound goes, 16 kHz, to the spotter in a process of its own on
 * this computer (main/wake.ts). Nothing heard is sent anywhere until the word is spotted. After it, what's
 * said next is recorded and written down the same way push-to-talk does it (Settings → Voice: a speech
 * server), or, with no server, by Windows voice typing while Switchboard is in front.
 */

const KEY = 'sb.wake'
const loadPrefs = (): WakePrefs => {
  try {
    return cleanPrefs(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
  } catch {
    return cleanPrefs({})
  }
}

interface WakeStore {
  prefs: WakePrefs
  state: WakeState
}

export const useWake = create<WakeStore>(() => ({ prefs: loadPrefs(), state: WAKE_OFF }))

/** The desktop app can; a browser or phone can't (no spotter there). */
export const canWake = !!desktop?.wake

export function setWakePrefs(p: Partial<WakePrefs>): void {
  const before = useWake.getState().prefs
  const prefs = cleanPrefs({ ...before, ...p })
  localStorage.setItem(KEY, JSON.stringify(prefs))
  useWake.setState({ prefs })
  if (prefs.on !== before.on) return dispatch({ t: prefs.on ? 'enable' : 'disable' })
  // New words or strictness: the spotter starts again with them.
  if (prefs.on && (prefs.words.join() !== before.words.join() || prefs.strictness !== before.strictness)) {
    dispatch({ t: 'disable' })
    dispatch({ t: 'enable' })
  }
}

export const toggleWake = (): void => setWakePrefs({ on: !useWake.getState().prefs.on })

// ── Effects ───────────────────────────────────────────────────────────────────

let mic: MediaStream | null = null
let ctx: AudioContext | null = null
let tap: AudioNode | null = null
let source: MediaStreamAudioSourceNode | null = null
let ear: Listening | null = null
let engineOn = false
let retry: ReturnType<typeof setTimeout> | undefined
let winTimer: ReturnType<typeof setTimeout> | undefined
/** Each start gets a number, so a slow one that's been overtaken lets go of what it opened. */
let run = 0

export function dispatch(e: WakeEvent): void {
  const was = useWake.getState().state
  const next = wakeStep(was, e)
  if (next === was) return
  useWake.setState({ state: next })
  if (next.phase === 'starting' && was.phase !== 'starting') void start()
  if (!micOpen(next.phase) && micOpen(was.phase)) closeMic()
  if ((next.phase === 'off' || next.phase === 'error') && engineOn) stopEngine()
  if (was.phase === 'hearing' && next.phase !== 'writing') ear?.cancel()
  if ((was.phase === 'hearing' || was.phase === 'writing') && (next.phase === 'armed' || next.phase === 'paused')) void desktop?.wake.reset()
}

async function start(): Promise<void> {
  const mine = ++run
  const { prefs } = useWake.getState()
  clearTimeout(retry)
  try {
    const stream = await openMic().catch((err: unknown) => {
      throw Object.assign(new Error(micProblem(err)), { busy: ['NotReadableError', 'AbortError'].includes((err as DOMException)?.name) })
    })
    if (mine !== run || useWake.getState().state.phase !== 'starting') return void stream.getTracks().forEach((t) => t.stop())
    mic = stream
    // The microphone unplugged, or taken by an app that keeps it to itself: try again in a while.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => mine === run && micBusy())
    if (!engineOn) {
      const r = await desktop!.wake.start({ words: prefs.words, strictness: prefs.strictness })
      if (!r.ok) throw new Error(r.error)
      engineOn = true
    }
    if (mine !== run || useWake.getState().state.phase !== 'starting') return
    // The context resamples the microphone to the spotter's 16 kHz.
    ctx = new AudioContext({ sampleRate: 16_000, latencyHint: 'playback' })
    source = ctx.createMediaStreamSource(stream)
    // Silence isn't sent at all: the spotter only works while there's sound.
    const gate = new SoundGate()
    tap = await makeTap(ctx, (chunk) => {
      if (useWake.getState().state.phase !== 'armed') return
      for (const c of gate.push(chunk)) desktop!.wake.audio(c)
    })
    if (mine !== run || !mic) return
    source.connect(tap)
    dispatch({ t: 'ready' })
  } catch (err) {
    if (mine !== run) return
    closeMic()
    if ((err as { busy?: boolean }).busy) return micBusy()
    dispatch({ t: 'error', message: (err as Error).message })
  }
}

/** The worklet (public/wake-worklet.js), or the older script node where a worklet can't be loaded. */
async function makeTap(c: AudioContext, on: (chunk: Float32Array) => void): Promise<AudioNode> {
  try {
    await c.audioWorklet.addModule(new URL('./wake-worklet.js', location.href).href)
    const node = new AudioWorkletNode(c, 'sb-wake-tap', { numberOfInputs: 1, numberOfOutputs: 0 })
    node.port.onmessage = (e: MessageEvent<Float32Array>) => on(e.data)
    return node
  } catch {
    const node = c.createScriptProcessor(2048, 1, 1)
    node.onaudioprocess = (e) => on(new Float32Array(e.inputBuffer.getChannelData(0)))
    // A script node only runs while it's connected onward; it writes nothing, so nothing is heard.
    node.connect(c.destination)
    return node
  }
}

function micBusy(): void {
  dispatch({ t: 'pause', why: 'mic-busy', on: true })
  clearTimeout(retry)
  retry = setTimeout(() => dispatch({ t: 'pause', why: 'mic-busy', on: false }), 15_000)
}

function closeMic(): void {
  run++
  clearTimeout(winTimer)
  source?.disconnect()
  tap?.disconnect()
  mic?.getTracks().forEach((t) => t.stop())
  void ctx?.close().catch(() => undefined)
  mic = ctx = tap = source = null
}

function stopEngine(): void {
  engineOn = false
  clearTimeout(retry)
  void desktop?.wake.stop()
}

// ── The word was heard ────────────────────────────────────────────────────────

function heard(word: string): void {
  const { state, prefs } = useWake.getState()
  if (state.phase !== 'armed' || !mic) return
  const st = useStore.getState()
  const focused = st.panes[st.focused] ?? null
  const record = earKind() === 'record'
  // Windows voice typing types into whatever has the keyboard: only when that's this window's line.
  const viaOs = !record && desktop?.platform === 'win32' && document.hasFocus()
  if (!focused || !st.sessions[focused] || st.sessions[focused]!.state === 'exited') {
    cue(false)
    return void toast('Open a line, then say the word again.')
  }
  if (!record && !viaOs) {
    cue(false)
    return void toast(desktop?.platform === 'win32' ? 'Bring Switchboard to the front, or add a speech server in Settings → Voice, to dictate hands-free.' : 'Add a speech server in Settings → Voice to dictate hands-free.')
  }
  dispatch({ t: 'wake', word, target: focused })
  cue(true)
  if (viaOs) {
    // Windows' own voice typing stops by itself after a pause; the spotter waits meanwhile.
    void desktop!.dictate()
    winTimer = setTimeout(() => dispatch({ t: 'done' }), 12_000)
    return
  }
  const l = (ear = listen({ stream: mic, endMs: prefs.pauseMs, giveUpMs: 7000, onWriting: () => dispatch({ t: 'ended' }) }))
  void l.text
    .then((said) => deliver(said, focused, prefs))
    .catch((e: Error) => toast(e.message, 'error'))
    .finally(() => {
      if (ear === l) ear = null
      cue(false)
      dispatch({ t: 'done' })
    })
}

function deliver(said: string, focused: string, prefs: WakePrefs): void {
  // Turned off, or held back, while it was being written down: drop it.
  const s = useWake.getState().state
  if (s.phase !== 'writing' && s.phase !== 'hearing') return
  const { text, action } = readUtterance(said, prefs.words, { endedByPause: true, pauseSends: prefs.pauseSends })
  if (action === 'cancel' || !text) return
  const st = useStore.getState()
  const lines = Object.values(st.sessions).map((x) => ({ id: x.id, name: x.name, exited: x.state === 'exited' }))
  const to = pickLine(text, lines, focused)
  if (!to.id) return void toast('That line has ended, so nothing was typed.', 'error')
  if (action === 'send') void hub.say(to.id, to.text, [])
  // A space after, so the next thing said carries on the sentence instead of sticking to it.
  else hub.input(to.id, `${to.text} `)
  if (to.id !== focused) toast(`Sent to @${st.sessions[to.id]?.name}`)
}

/** Two soft notes, up when it's listening to you, down when it's done. Off in Settings. */
function cue(up: boolean): void {
  if (!useWake.getState().prefs.sound || !ctx || ctx.state !== 'running') return
  const t = ctx.currentTime
  for (const [i, hz] of (up ? [587, 880] : [880, 587]).entries()) {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.frequency.value = hz
    const at = t + i * 0.08
    g.gain.setValueAtTime(0, at)
    g.gain.linearRampToValueAtTime(0.07, at + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.14)
    o.connect(g).connect(ctx.destination)
    o.start(at)
    o.stop(at + 0.16)
  }
}

let wired = false

/** Call once, from the desktop app: listens to its settings, push-to-talk and the main process. */
export function initWake(): void {
  if (wired || !desktop?.wake) return
  wired = true
  desktop.wake.onEvent((e) => {
    if (e.t === 'hit') heard(e.word)
    else if (e.t === 'pause') dispatch({ t: 'pause', why: e.why, on: e.on })
    else {
      engineOn = false
      dispatch({ t: 'error', message: e.message })
    }
  })
  // Push-to-talk has the microphone while it's held.
  useStore.subscribe((s, p) => s.listening !== p.listening && dispatch({ t: 'pause', why: 'push-to-talk', on: s.listening }))
  void desktop.wake.pauses().then((list) => {
    for (const why of list) dispatch({ t: 'pause', why, on: true })
    if (useWake.getState().prefs.on) dispatch({ t: 'enable' })
  })
}
