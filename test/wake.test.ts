import { describe, expect, it } from 'vitest'
import { cleanPrefs, cleanWord, DEFAULT_WAKE, micOpen, pickLine, readUtterance, SoundGate, WAKE_OFF, wakeLabel, wakeStep, type WakeEvent, type WakeState } from '../src/shared/wake'

const run = (events: WakeEvent[], from: WakeState = WAKE_OFF): WakeState => events.reduce(wakeStep, from)
const words = ['switchboard', 'claude']

describe('wake word states', () => {
  it('goes off → starting → armed → hearing → writing → armed', () => {
    let s = run([{ t: 'enable' }])
    expect(s.phase).toBe('starting')
    s = wakeStep(s, { t: 'ready' })
    expect(s.phase).toBe('armed')
    s = wakeStep(s, { t: 'wake', word: 'claude', target: 'L1' })
    expect(s).toMatchObject({ phase: 'hearing', target: 'L1', word: 'claude' })
    s = wakeStep(s, { t: 'ended' })
    expect(s.phase).toBe('writing')
    s = wakeStep(s, { t: 'done' })
    expect(s).toMatchObject({ phase: 'armed', target: null })
  })

  it('keeps the microphone open from armed through writing and back, so the next word is heard', () => {
    const phases = [{ t: 'enable' }, { t: 'ready' }, { t: 'wake', word: 'claude', target: 'L1' }, { t: 'ended' }, { t: 'done' }].reduce<WakeState[]>((all, e) => [...all, wakeStep(all.at(-1)!, e as WakeEvent)], [WAKE_OFF]).slice(1)
    expect(phases.map((s) => [s.phase, micOpen(s.phase)])).toEqual([['starting', true], ['armed', true], ['hearing', true], ['writing', true], ['armed', true]])
  })

  it('cancel while hearing goes straight back to armed', () => {
    const s = run([{ t: 'enable' }, { t: 'ready' }, { t: 'wake', word: 'claude', target: 'L1' }, { t: 'done' }])
    expect(s.phase).toBe('armed')
  })

  it('a word with no line to type into does nothing', () => {
    const s = run([{ t: 'enable' }, { t: 'ready' }, { t: 'wake', word: 'claude', target: null }])
    expect(s.phase).toBe('armed')
  })

  it('a word only counts while armed', () => {
    expect(run([{ t: 'enable' }, { t: 'wake', word: 'claude', target: 'L1' }]).phase).toBe('starting')
    expect(run([{ t: 'wake', word: 'claude', target: 'L1' }]).phase).toBe('off')
  })

  it('push-to-talk pauses it, and dropping it resumes by reopening the microphone', () => {
    let s = run([{ t: 'enable' }, { t: 'ready' }, { t: 'pause', why: 'push-to-talk', on: true }])
    expect(s.phase).toBe('paused')
    expect(micOpen(s.phase)).toBe(false)
    s = wakeStep(s, { t: 'pause', why: 'push-to-talk', on: false })
    expect(s.phase).toBe('starting')
  })

  it('stays paused until every reason is gone', () => {
    let s = run([{ t: 'enable' }, { t: 'ready' }, { t: 'pause', why: 'locked', on: true }, { t: 'pause', why: 'asleep', on: true }])
    s = wakeStep(s, { t: 'pause', why: 'asleep', on: false })
    expect(s).toMatchObject({ phase: 'paused', paused: ['locked'] })
    s = wakeStep(s, { t: 'pause', why: 'locked', on: false })
    expect(s.phase).toBe('starting')
  })

  it('a lock while hearing drops what was being said', () => {
    const s = run([{ t: 'enable' }, { t: 'ready' }, { t: 'wake', word: 'claude', target: 'L1' }, { t: 'pause', why: 'locked', on: true }])
    expect(s).toMatchObject({ phase: 'paused', target: null })
  })

  it('a pause while writing lets the writing finish, then stays paused', () => {
    let s = run([{ t: 'enable' }, { t: 'ready' }, { t: 'wake', word: 'claude', target: 'L1' }, { t: 'ended' }, { t: 'pause', why: 'sharing', on: true }])
    expect(s.phase).toBe('writing')
    s = wakeStep(s, { t: 'done' })
    expect(s.phase).toBe('paused')
  })

  it('turning it on while a reason holds starts paused; reasons are kept while off', () => {
    let s = run([{ t: 'pause', why: 'asleep', on: true }])
    expect(s.phase).toBe('off')
    s = wakeStep(s, { t: 'enable' })
    expect(s.phase).toBe('paused')
  })

  it('off from any state closes the microphone', () => {
    for (const ev of [[], [{ t: 'ready' }], [{ t: 'ready' }, { t: 'wake', word: 'c', target: 'L' }]] as WakeEvent[][]) {
      const s = run([{ t: 'enable' }, ...ev, { t: 'disable' }])
      expect(s.phase).toBe('off')
      expect(micOpen(s.phase)).toBe(false)
    }
  })

  it('an error stops it, and turning it on again retries', () => {
    let s = run([{ t: 'enable' }, { t: 'error', message: 'No microphone was found.' }])
    expect(s).toMatchObject({ phase: 'error', error: 'No microphone was found.' })
    expect(wakeLabel(s, words)).toBe('No microphone was found.')
    s = wakeStep(s, { t: 'enable' })
    expect(s.phase).toBe('starting')
    expect(run([{ t: 'error', message: 'x' }]).phase).toBe('off')
  })

  it('labels say which words it listens for', () => {
    expect(wakeLabel({ phase: 'armed', paused: [], target: null }, words)).toBe('Listening for “Switchboard” or “Claude”')
    expect(wakeLabel({ phase: 'paused', paused: ['push-to-talk'], target: null }, words)).toBe('Wake word paused: push-to-talk is on')
  })
})

describe('what was said', () => {
  const read = (t: string, o = { endedByPause: true, pauseSends: false }) => readUtterance(t, words, o)

  it('a pause types it in without sending', () => {
    expect(read('Fix the failing test.')).toEqual({ text: 'Fix the failing test.', action: 'fill' })
  })
  it('a pause sends when the setting says so', () => {
    expect(read('Fix the failing test.', { endedByPause: true, pauseSends: true }).action).toBe('send')
  })
  it('"send" at the end sends, without the word', () => {
    expect(read('Fix the failing test, send.')).toEqual({ text: 'Fix the failing test', action: 'send' })
    expect(read('run the build and send it')).toEqual({ text: 'run the build', action: 'send' })
  })
  it('"cancel" or "never mind" drops it', () => {
    expect(read('delete everything. Cancel.')).toEqual({ text: '', action: 'cancel' })
    expect(read('Never mind')).toEqual({ text: '', action: 'cancel' })
  })
  it('"stop" types it in without sending, even when pauses send', () => {
    expect(read('Look at the logs, stop.', { endedByPause: false, pauseSends: true })).toEqual({ text: 'Look at the logs', action: 'fill' })
  })
  it('"send" alone, or nothing, does nothing', () => {
    expect(read('Send.').action).toBe('cancel')
    expect(read('   ').action).toBe('cancel')
  })
  it('takes the wake word off the start, with hey/ok and punctuation', () => {
    expect(read('Claude, open the readme.').text).toBe('open the readme.')
    expect(read('Hey Switchboard. run tests send').text).toBe('run tests')
    expect(read('switchboard claude make it blue').text).toBe('make it blue')
  })
  it('keeps the word when it is part of the sentence', () => {
    expect(read('Ask Claude about it').text).toBe('Ask Claude about it')
  })
  it('a word inside a word is not an ending', () => {
    expect(read('make the godsend function').action).toBe('fill')
    expect(read('the backstop').action).toBe('fill')
  })
})

describe('which line gets it', () => {
  const lines = [
    { id: 'a', name: 'claude' },
    { id: 'b', name: 'remote-cursor' },
    { id: 'c', name: 'old', exited: true }
  ]
  it('the focused line by default', () => {
    expect(pickLine('fix it', lines, 'a')).toEqual({ id: 'a', text: 'fix it' })
  })
  it('"to <call sign>" picks that line, spoken with spaces or not', () => {
    expect(pickLine('to remote cursor, check the mouse', lines, 'a')).toEqual({ id: 'b', text: 'check the mouse' })
    expect(pickLine('tell @remote-cursor check the mouse', lines, 'a')).toEqual({ id: 'b', text: 'check the mouse' })
    expect(pickLine('@remote-cursor check it', lines, 'a').id).toBe('b')
  })
  it('an unknown name stays with the focused line, with every word kept', () => {
    expect(pickLine('to Paris, book a flight', lines, 'a')).toEqual({ id: 'a', text: 'to Paris, book a flight' })
  })
  it('never an ended line, and nothing when nothing is focused', () => {
    expect(pickLine('to old, hi', lines, 'a').id).toBe('a')
    expect(pickLine('hi', lines, 'c').id).toBe(null)
    expect(pickLine('hi', lines, null).id).toBe(null)
  })
})

describe('wake words and settings', () => {
  it('cleans what was typed', () => {
    expect(cleanWord('  Hey  Jarvis ')).toBe('hey jarvis')
    expect(cleanWord('Switchboard')).toBe('switchboard')
    expect(cleanWord('a')).toBe(null)
    expect(cleanWord('rm -rf /')).toBe(null)
    expect(cleanWord('send')).toBe(null)
    expect(cleanWord(42)).toBe(null)
  })
  it('settings: off by default, bad values replaced', () => {
    expect(cleanPrefs(undefined)).toEqual(DEFAULT_WAKE)
    expect(cleanPrefs({ on: true, words: ['Claude', 'claude', '!!'], pauseMs: 99_999, strictness: -1 })).toMatchObject({ on: true, words: ['claude'], pauseMs: 4000, strictness: 0.1 })
    expect(cleanPrefs({ words: [] }).words).toEqual(DEFAULT_WAKE.words)
  })
})

describe('the quiet-room gate', () => {
  const tone = (amp: number): Float32Array => Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 3) * amp)
  it('sends nothing in a quiet room', () => {
    const g = new SoundGate()
    let sent = 0
    for (let i = 0; i < 300; i++) sent += g.push(tone(0.001)).length
    expect(sent).toBe(0)
  })
  it('opens on talking with the tenths just before, and stays open for the end of the word', () => {
    const g = new SoundGate({ preroll: 4, hold: 5 })
    for (let i = 0; i < 50; i++) g.push(tone(0.001))
    expect(g.push(tone(0.2))).toHaveLength(5)
    expect(g.push(tone(0.2))).toHaveLength(1)
    let tail = 0
    for (let i = 0; i < 20; i++) tail += g.push(tone(0.001)).length
    expect(tail).toBe(5)
  })
  it('follows a steady noise up, so it doesn’t stay open on a fan', () => {
    const g = new SoundGate()
    let late = 0
    for (let i = 0; i < 2000; i++) {
      const n = g.push(tone(0.01)).length
      if (i > 1500) late += n
    }
    expect(late).toBe(0)
  })
})
