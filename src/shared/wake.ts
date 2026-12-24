/**
 * Hands-free voice: say a wake word ("Switchboard", "Claude") and dictation starts, no key held.
 * Pure parts only, shared by the window (lib/wake.ts), the main process (main/wake.ts) and the tests.
 *
 * What's local: the microphone is read on this computer and the wake word is spotted on it, by
 * main/wake-engine.ts. Nothing heard leaves the computer until the word is spotted; then only what's said
 * after it goes to the same speech to text that push-to-talk uses (Settings → Voice).
 */

export const DEFAULT_WAKE_WORDS = ['switchboard', 'claude']
export const MAX_WAKE_WORDS = 6

export interface WakePrefs {
  on: boolean
  words: string[]
  /** A short sound when the word is heard and when listening ends. */
  sound: boolean
  /** Quiet this long after speaking ends the utterance, ms. */
  pauseMs: number
  /** A pause sends what was said, instead of only typing it in. */
  pauseSends: boolean
  /** How sure the spotter must be, 0.1 (eager) to 0.9 (strict). */
  strictness: number
}

export const DEFAULT_WAKE: WakePrefs = { on: false, words: DEFAULT_WAKE_WORDS, sound: true, pauseMs: 1500, pauseSends: false, strictness: 0.5 }
export const PAUSE_RANGE = { min: 800, max: 4000 } as const

/** One wake word as typed: letters, spaces, an apostrophe or hyphen; lowercased. Null when it can't be one. */
export function cleanWord(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const w = raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
  if (w.length < 3 || w.length > 24) return null
  if (!/^[a-z][a-z' -]*[a-z]$/.test(w)) return null
  // Words people say all the time would start listening all day.
  if (COMMON.has(w)) return null
  return w
}
const COMMON = new Set(['the', 'and', 'yes', 'okay', 'send', 'stop', 'cancel', 'hello', 'what', 'that', 'this'])

export function cleanPrefs(raw: unknown): WakePrefs {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof WakePrefs, unknown>>
  const words = Array.isArray(p.words) ? [...new Set(p.words.map(cleanWord).filter((w): w is string => !!w))].slice(0, MAX_WAKE_WORDS) : DEFAULT_WAKE.words
  const num = (v: unknown, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d)
  return {
    on: p.on === true,
    words: words.length ? words : DEFAULT_WAKE.words,
    sound: p.sound !== false,
    pauseMs: Math.round(num(p.pauseMs, DEFAULT_WAKE.pauseMs, PAUSE_RANGE.min, PAUSE_RANGE.max)),
    pauseSends: p.pauseSends === true,
    strictness: num(p.strictness, DEFAULT_WAKE.strictness, 0.1, 0.9)
  }
}

// ── What was said ─────────────────────────────────────────────────────────────

export type WakeAction = 'send' | 'fill' | 'cancel'

/** The spoken endings that do something, last word(s) of the utterance. */
const ENDINGS: [RegExp, WakeAction][] = [
  [/(?:^|\s)(?:cancel(?: that)?|never ?mind|scratch that|forget it)$/, 'cancel'],
  [/(?:^|\s)(?:and )?send(?: it| that)?$/, 'send'],
  [/(?:^|\s)(?:stop(?: listening)?|that'?s it|done)$/, 'fill']
]

/** Words for comparing, without case, punctuation or the spaces between them. */
const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Turn what was heard into what to do. The wake word is often heard again at the start (recording
 * starts a moment early, so nothing said straight after it is lost): it's taken off. "… send" sends,
 * "… cancel" drops it, "… stop" and a pause type it in without sending (unless pauses send).
 */
export function readUtterance(heard: string, words: string[], o: { endedByPause: boolean; pauseSends: boolean }): { text: string; action: WakeAction } {
  let t = heard.trim()
  // Leading wake word, maybe with "hey"/"ok" and the comma or full stop speech to text puts after it.
  for (let again = true; again; ) {
    again = false
    const m = /^(?:(?:hey|ok|okay|hi)[\s,]+)?([a-z][a-z' -]*?)[\s,.!?:;]+/i.exec(t + ' ')
    if (m && words.some((w) => flat(w) === flat(m[1]!))) {
      t = t.slice(m[0].length).trim()
      again = true
    }
  }
  // The ending decides; compared without the full stop speech to text adds.
  const bare = t.replace(/[.!?,;:\s]+$/, '')
  const lower = bare.toLowerCase()
  for (const [re, action] of ENDINGS) {
    const m = re.exec(lower)
    if (!m) continue
    const text = bare.slice(0, m.index).replace(/[\s,;:]+$/, '').trim()
    if (action === 'cancel') return { text: '', action }
    return { text, action: text ? action : 'cancel' }
  }
  if (!bare) return { text: '', action: 'cancel' }
  return { text: t, action: o.endedByPause && o.pauseSends ? 'send' : 'fill' }
}

export interface WakeLine {
  id: string
  /** Call sign, without the @. */
  name: string
  exited?: boolean
}

/**
 * Which line gets the words. The one that was focused when the word was heard, chosen then and never
 * changed by clicking around while talking. "To @name, …" or "tell name …" at the start picks another,
 * but only on an exact call-sign match; anything less stays with the focused line.
 */
export function pickLine(text: string, lines: WakeLine[], focused: string | null): { id: string | null; text: string } {
  const live = lines.filter((l) => !l.exited)
  const t = text.trim()
  // "to remote cursor, …": the name can be several spoken words, so each split is tried, shortest first.
  const m = /^(?:(?:to|tell|for|at)\s+)?(@)?(.+)$/is.exec(t)
  if (m && (m[1] || /^(?:to|tell|for|at)\s/i.test(t))) {
    const parts = m[2]!.split(/(?<=[\s,:])/)
    let name = ''
    for (let i = 0; i < Math.min(parts.length - 1, 4); i++) {
      name += parts[i]
      const rest = parts.slice(i + 1).join('').trim()
      const hit = live.filter((l) => flat(l.name) === flat(name))
      if (hit.length === 1 && rest) return { id: hit[0]!.id, text: rest }
    }
  }
  const f = lines.find((l) => l.id === focused && !l.exited)
  return { id: f ? f.id : null, text }
}

// ── The states ────────────────────────────────────────────────────────────────

/** Why it isn't listening for the word right now, though it's on. */
export type WakePause = 'push-to-talk' | 'locked' | 'asleep' | 'sharing' | 'mic-busy'

export type WakePhase =
  /** Turned off. The microphone is closed. */
  | 'off'
  /** Opening the microphone and the spotter. */
  | 'starting'
  /** Listening for the word, on this computer only. */
  | 'armed'
  /** On, but held back (see `paused`). The microphone is closed. */
  | 'paused'
  /** The word was heard: recording what's said next. */
  | 'hearing'
  /** Turning the recording into text. */
  | 'writing'
  /** It couldn't start; `error` says why. The microphone is closed. */
  | 'error'

export interface WakeState {
  phase: WakePhase
  paused: WakePause[]
  /** The line the words will go to, chosen when the word was heard. */
  target: string | null
  word?: string
  error?: string
}

export type WakeEvent =
  | { t: 'enable' }
  | { t: 'disable' }
  | { t: 'ready' }
  | { t: 'wake'; word: string; target: string | null }
  | { t: 'ended' }
  | { t: 'done' }
  | { t: 'pause'; why: WakePause; on: boolean }
  | { t: 'error'; message: string }

export const WAKE_OFF: WakeState = { phase: 'off', paused: [], target: null }

/** The microphone is open in these. Writing keeps it, for the next word straight after; nothing is heard then. */
export const micOpen = (p: WakePhase): boolean => p === 'starting' || p === 'armed' || p === 'hearing' || p === 'writing'

/**
 * off → starting → armed ⇄ paused; armed → hearing (word) → writing (pause, "send", "stop") → armed.
 * A pause while hearing (push-to-talk pressed, screen locked, computer asleep) drops what was being said.
 * A word with no line to go to doesn't start hearing.
 */
export function wakeStep(s: WakeState, e: WakeEvent): WakeState {
  switch (e.t) {
    case 'enable':
      if (s.phase !== 'off' && s.phase !== 'error') return s
      return { phase: s.paused.length ? 'paused' : 'starting', paused: s.paused, target: null }
    case 'disable':
      return { ...WAKE_OFF, paused: s.paused }
    case 'ready':
      return s.phase === 'starting' ? { ...s, phase: 'armed' } : s
    case 'wake':
      if (s.phase !== 'armed' || !e.target) return s
      return { ...s, phase: 'hearing', target: e.target, word: e.word }
    case 'ended':
      return s.phase === 'hearing' ? { ...s, phase: 'writing' } : s
    case 'done':
      if (s.phase !== 'hearing' && s.phase !== 'writing') return s
      return { phase: s.paused.length ? 'paused' : 'armed', paused: s.paused, target: null }
    case 'pause': {
      const paused = e.on ? [...new Set([...s.paused, e.why])] : s.paused.filter((p) => p !== e.why)
      if (s.phase === 'off' || s.phase === 'error') return { ...s, paused }
      // Writing finishes on its own: the recording is already made.
      if (s.phase === 'writing') return { ...s, paused }
      if (paused.length) return { phase: 'paused', paused, target: null }
      return s.phase === 'paused' ? { phase: 'starting', paused, target: null } : { ...s, paused }
    }
    case 'error':
      return s.phase === 'off' ? s : { phase: 'error', paused: s.paused, target: null, error: e.message }
  }
}

/** Plain words for each state, for the button's label and the live region. */
export function wakeLabel(s: WakeState, words: string[]): string {
  const say = words.map((w) => `“${w[0]!.toUpperCase()}${w.slice(1)}”`).join(' or ')
  switch (s.phase) {
    case 'off':
      return 'Wake word is off'
    case 'starting':
      return 'Starting the wake word…'
    case 'armed':
      return `Listening for ${say}`
    case 'paused':
      return `Wake word paused: ${PAUSE_WORDS[s.paused[0]!] ?? 'paused'}`
    case 'hearing':
      return 'Listening to you'
    case 'writing':
      return 'Writing it down…'
    case 'error':
      return s.error ?? 'The wake word stopped'
  }
}

const PAUSE_WORDS: Record<WakePause, string> = {
  'push-to-talk': 'push-to-talk is on',
  locked: 'the screen is locked',
  asleep: 'the computer is asleep',
  sharing: 'the screen is shared',
  'mic-busy': 'the microphone is busy or unplugged'
}

// ── Quiet rooms ───────────────────────────────────────────────────────────────

/**
 * Passes sound on to the spotter only while there's some: in a quiet room it has nothing to do. It follows
 * the room's own floor, opens a little above it, and when it opens sends the last few tenths first, so
 * the start of the word isn't cut. Stays open a while after, for the end of the word.
 */
export class SoundGate {
  private floor = 0.002
  private open = 0
  private recent: Float32Array[] = []
  constructor(private o: { preroll?: number; hold?: number; ratio?: number } = {}) {}

  /** One chunk in; the chunks to pass on (none, this one, or this one with the ones just before). */
  push(chunk: Float32Array): Float32Array[] {
    const { preroll = 8, hold = 15, ratio = 2.5 } = this.o
    let sum = 0
    for (let i = 0; i < chunk.length; i++) sum += chunk[i]! * chunk[i]!
    const rms = Math.sqrt(sum / Math.max(1, chunk.length))
    // The floor falls fast and climbs slowly, so steady noise lifts it and talking doesn't.
    this.floor = rms < this.floor ? this.floor * 0.7 + rms * 0.3 : this.floor * 0.995 + rms * 0.005
    this.floor = Math.max(0.0005, this.floor)
    const loud = rms > this.floor * ratio && rms > 0.002
    if (loud) {
      const before = this.open > 0 ? [] : this.recent
      this.open = hold
      this.recent = []
      return [...before, chunk]
    }
    if (this.open > 0) {
      this.open--
      return [chunk]
    }
    this.recent.push(chunk)
    if (this.recent.length > preroll) this.recent.shift()
    return []
  }
}
