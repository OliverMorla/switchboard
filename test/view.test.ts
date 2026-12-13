// The room beside the sidebar, shared between the lines, the file editor and the browser; and the keys that show and hide them.
import { describe, expect, it } from 'vitest'
import { BROWSER_MIN, EDITOR, LINES_MIN, shareRoom } from '../src/renderer/src/lib/view'
import { shortcutFor } from '../src/shared/shortcuts'

const GAP = 8
const want = (o: Partial<Parameters<typeof shareRoom>[1]> = {}): Parameters<typeof shareRoom>[1] => ({ editor: null, browser: null, hideLines: false, front: 'editor', ...o })

describe('sharing the room', () => {
  it('never asks for more than there is, nor squeezes a part below its least', () => {
    for (let room = 330; room <= 2600; room += 7)
      for (const editor of [null, 100, 560, 5000])
        for (const browser of [null, 100, 480, 5000])
          for (const hideLines of [false, true])
            for (const front of ['editor', 'browser'] as const) {
              const s = shareRoom(room, { editor, browser, hideLines, front })
              const at = JSON.stringify({ room, editor, browser, hideLines, front, s })
              const parts = [s.lines ? LINES_MIN : null, s.editor, s.browser].filter((x) => x !== null)
              expect(parts.length, at).toBeGreaterThan(0)
              expect(parts.reduce((a, b) => a + b, 0) + GAP * (parts.length - 1), at).toBeLessThanOrEqual(room)
              if (s.lines && s.editor !== null) expect(s.editor, at).toBeGreaterThanOrEqual(EDITOR.min)
              if (parts.length > 1 && s.browser !== null) expect(s.browser, at).toBeGreaterThanOrEqual(BROWSER_MIN)
            }
  })
  it('fits all three in a 1280 window', () => {
    const s = shareRoom(1280 - 264 - 8, want({ editor: 560, browser: 480 }))
    expect(s.lines && s.editor !== null && s.browser !== null).toBe(true)
  })
  it('keeps the panel you opened last when only one fits', () => {
    expect(shareRoom(500, want({ editor: 560, browser: 480, front: 'browser' }))).toMatchObject({ lines: false, editor: null, browser: 500 })
    expect(shareRoom(500, want({ editor: 560, browser: 480 }))).toMatchObject({ lines: false, editor: 500, browser: null })
  })
  it('gives hidden lines’ room to the panels, and keeps the lines when there are no panels', () => {
    expect(shareRoom(1000, want({ editor: 560, hideLines: true }))).toMatchObject({ lines: false, editor: 1000 })
    expect(shareRoom(1000, want({ hideLines: true })).lines).toBe(true)
  })
})

describe('the keys', () => {
  const press = (code: string, mods: string): Parameters<typeof shortcutFor>[0] => ({ code, key: '', ctrlKey: mods.includes('c'), metaKey: mods.includes('m'), altKey: false, shiftKey: mods.includes('s') })
  it.each([
    ['KeyI', 'files'],
    ['KeyS', 'rail'],
    ['KeyX', 'wide']
  ])('%s with Ctrl+Shift or ⌘⇧, and plain Ctrl stays with the agent', (code, a) => {
    expect(shortcutFor(press(code, 'cs'), false)).toEqual({ a })
    expect(shortcutFor(press(code, 'ms'), true)).toEqual({ a })
    expect(shortcutFor(press(code, 'c'), false)).toBeNull()
    expect(shortcutFor(press(code, 'm'), true)).toBeNull()
    expect(shortcutFor(press(code, 'c'), true)).toBeNull()
  })
})
