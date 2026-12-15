import { describe, expect, it } from 'vitest'
import { covered, screenFit, screenNote } from '../src/renderer/src/lib/viewport'
import { asksYou } from '../src/shared/kinds'

describe('covered', () => {
  it('measures nothing while the whole page shows, so the app follows the page as it grows', () => {
    // An iPhone 17 Pro Max Home Screen app at launch: page and visible part both one status bar short.
    expect(covered({ height: 894, offsetTop: 0 }, 894, false)).toBeNull()
    expect(covered({ height: 956, offsetTop: 0 }, 956, true)).toBeNull()
    expect(covered({ height: 955.6, offsetTop: 0.3 }, 956, false)).toBeNull()
  })
  it('follows the on-screen keyboard while typing, and pans with it', () => {
    expect(covered({ height: 560.4, offsetTop: 0 }, 956, true)).toEqual({ height: 560, top: 0, keyboard: true })
    expect(covered({ height: 560, offsetTop: 120.2 }, 956, true)).toEqual({ height: 560, top: 120, keyboard: true })
  })
  it('keeps the home bar space under a short bar that is not the keyboard', () => {
    // A Bluetooth keyboard's shortcut bar.
    expect(covered({ height: 901, offsetTop: 0 }, 956, true)).toEqual({ height: 901, top: 0, keyboard: false })
    // The keyboard, but nothing to type in has the focus.
    expect(covered({ height: 560, offsetTop: 0 }, 956, false)?.keyboard).toBe(false)
  })
})

describe('screenFit', () => {
  it('says how much of the screen the app misses, upright and sideways', () => {
    expect(screenFit({ width: 440, height: 956 }, { w: 440, h: 894 })).toEqual({ screen: { w: 440, h: 956 }, app: { w: 440, h: 894 }, short: 62 })
    expect(screenFit({ width: 440, height: 956 }, { w: 956, h: 440 }).short).toBe(0)
    expect(screenFit({ width: 956, height: 440 }, { w: 440, h: 956 }).short).toBe(0)
  })
})

describe('asksYou', () => {
  it('counts questions, steps to allow and no quota left, on lines still running', () => {
    expect(asksYou({ state: 'waiting', menu: { question: 'Allow?' } })).toBe(true)
    expect(asksYou({ state: 'working', gate: 'Push to main?' })).toBe(true)
    expect(asksYou({ state: 'idle', limit: { warn: false } })).toBe(true)
    expect(asksYou({ state: 'idle', limit: { warn: true } })).toBe(false)
    expect(asksYou({ state: 'waiting' })).toBe(false)
    expect(asksYou({ state: 'exited', menu: { question: 'Allow?' } })).toBe(false)
  })
})

describe('screenNote', () => {
  const fit = (short: number) => screenFit({ width: 440, height: 956 }, { w: 440, h: 956 - short })
  it('calls only an iPhone Home Screen app that is short a gap', () => {
    expect(screenNote(fit(0), true)).toBe('The app fills the screen.')
    expect(screenNote(fit(62), true)).toMatch(/^The app is 62 px shorter than the screen\. That’s the band at the bottom/)
    // A browser's or Android's own bars, or an iPad window, are not a problem.
    expect(screenNote(fit(62), false)).toBe('The rest of the screen is the system’s or the browser’s own.')
  })
})
