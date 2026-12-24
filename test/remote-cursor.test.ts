import { describe, expect, it } from 'vitest'
import {
  cleanMouseMode,
  cssCursor,
  CURSOR_SHAPES,
  effectiveMouse,
  isCursorShape,
  mouseForStreamMode,
  movedByOther,
  parseShapeLine,
  spotIn,
  viewerCursor
} from '../src/shared/cursor'
import { isScreenInput } from '../src/shared/stream'
import { commandsFor, helperLine, INPUT_HELPER, onCursorShape } from '../src/main/input'
import { loadMouseMode, MOUSE_KEY } from '../src/renderer/src/lib/mouseMode'

describe('mouse mode: choice and persistence', () => {
  it('defaults to Direct and keeps only known modes', () => {
    expect(cleanMouseMode(undefined)).toBe('direct')
    expect(cleanMouseMode('locked')).toBe('locked')
    expect(cleanMouseMode('separate')).toBe('separate')
    expect(cleanMouseMode('LOCKED')).toBe('direct')
    expect(cleanMouseMode({})).toBe('direct')
  })

  it('reads what this device remembered, and survives storage that throws', () => {
    expect(loadMouseMode({ getItem: (k) => (k === MOUSE_KEY ? 'separate' : null) })).toBe('separate')
    expect(loadMouseMode({ getItem: () => 'nonsense' })).toBe('direct')
    expect(
      loadMouseMode({
        getItem: () => {
          throw new Error('denied')
        }
      })
    ).toBe('direct')
  })

  it('Captured needs the direct stream; without it the mouse works as Direct', () => {
    expect(effectiveMouse('locked', { rtc: true })).toBe('locked')
    expect(effectiveMouse('locked', { rtc: false })).toBe('direct')
    expect(effectiveMouse('separate', { rtc: false })).toBe('separate')
  })

  it('Gaming turns on Captured, Balanced lets it go, other choices stay', () => {
    expect(mouseForStreamMode('direct', 'balanced', 'gaming')).toBe('locked')
    expect(mouseForStreamMode('separate', 'balanced', 'gaming')).toBe('locked')
    expect(mouseForStreamMode('locked', 'gaming', 'balanced')).toBe('direct')
    expect(mouseForStreamMode('separate', 'gaming', 'balanced')).toBe('separate')
    // Changing anything else (frame rate, codec) leaves the mouse alone, even Captured in Balanced.
    expect(mouseForStreamMode('locked', 'balanced', 'balanced')).toBe('locked')
    expect(mouseForStreamMode('direct', 'gaming', 'gaming')).toBe('direct')
  })
})

describe('mapping a pointer to the picture', () => {
  const r = { left: 100, top: 50, width: 800, height: 450 }
  it('gives fractions of the picture, clamped to its edges', () => {
    expect(spotIn(r, 500, 275)).toEqual({ x: 0.5, y: 0.5 })
    expect(spotIn(r, 100, 50)).toEqual({ x: 0, y: 0 })
    expect(spotIn(r, 0, 1000)).toEqual({ x: 0, y: 1 })
    expect(spotIn(r, 2000, 0)).toEqual({ x: 1, y: 0 })
  })
  it('gives nothing while the picture has no size', () => {
    expect(spotIn({ left: 0, top: 0, width: 0, height: 100 }, 1, 1)).toBeNull()
    expect(spotIn({ left: 0, top: 0, width: Number.NaN, height: 100 }, 1, 1)).toBeNull()
  })
})

describe("the viewer's own pointer", () => {
  it("takes the other computer's shape in Direct, in use, with that pointer blank", () => {
    expect(viewerCursor({ mode: 'direct', engaged: true, hostHidden: true, shape: 'text' })).toBe('text')
    expect(viewerCursor({ mode: 'direct', engaged: true, hostHidden: true, shape: 'hand' })).toBe('pointer')
    expect(viewerCursor({ mode: 'direct', engaged: true, hostHidden: true, shape: 'ew' })).toBe('ew-resize')
    expect(viewerCursor({ mode: 'direct', engaged: true, hostHidden: true })).toBe('default')
  })
  it('stays plain when the picture still shows the other pointer, or the mouse is not in use', () => {
    expect(viewerCursor({ mode: 'direct', engaged: true, hostHidden: false, shape: 'text' })).toBe('')
    expect(viewerCursor({ mode: 'direct', engaged: false, hostHidden: true, shape: 'text' })).toBe('')
    expect(viewerCursor({ mode: 'separate', engaged: true, hostHidden: true, shape: 'text' })).toBe('')
    expect(viewerCursor({ mode: 'locked', engaged: true, hostHidden: true, shape: 'text' })).toBe('')
  })
  it("hides itself where the other computer's pointer is hidden or an app's own picture", () => {
    expect(cssCursor('hidden')).toBe('none')
    expect(cssCursor('custom')).toBe('none')
  })
  it('has a CSS cursor for every shape', () => {
    for (const s of CURSOR_SHAPES) expect(cssCursor(s)).toMatch(/^[a-z-]+$/)
  })
})

describe('"someone else moved it": the shared computer\'s rule', () => {
  const put = { x: 500, y: 300, t: 1000 }
  it("is the viewer's own move while the pointer is where it was put", () => {
    expect(movedByOther({ at: { x: 501, y: 302 }, put, now: 5000 })).toBe(false)
  })
  it('is someone else once it is away from there, after the move had time to land', () => {
    expect(movedByOther({ at: { x: 520, y: 300 }, put, now: 5000 })).toBe(true)
    expect(movedByOther({ at: { x: 520, y: 300 }, put, now: 1100 })).toBe(false)
    expect(movedByOther({ at: { x: 520, y: 300 }, put, now: 1151 })).toBe(true)
  })
  it('never judges without a spot to compare against (raw movement, nothing sent yet)', () => {
    expect(movedByOther({ at: { x: 0, y: 0 }, put: null, now: 1e9 })).toBe(false)
  })
})

describe('the protocol and the input helper', () => {
  it('accepts the Direct-mode cursor request and nothing like it', () => {
    expect(isScreenInput({ k: 'cursor', hide: true })).toBe(true)
    expect(isScreenInput({ k: 'cursor', hide: false })).toBe(true)
    expect(isScreenInput({ k: 'cursor', hide: 'yes' })).toBe(false)
    expect(isScreenInput({ k: 'cursor' })).toBe(false)
  })
  it('leaves blanking to ScreenShare (no raw helper line from the viewer)', () => {
    expect(commandsFor({ k: 'cursor', hide: true })).toEqual([])
  })
  it("reads the helper's shape lines, and only known shapes", () => {
    expect(parseShapeLine('shape text')).toBe('text')
    expect(parseShapeLine('shape custom')).toBe('custom')
    expect(parseShapeLine('shape rm -rf')).toBeNull()
    expect(parseShapeLine('shape evil')).toBeNull()
    expect(isCursorShape('arrow')).toBe(true)
    expect(isCursorShape('evil')).toBe(false)
    const got: string[] = []
    const off = onCursorShape((s) => got.push(s))
    helperLine('shape hand')
    helperLine('shape nope')
    helperLine('blocked')
    off()
    helperLine('shape text')
    expect(got).toEqual(['hand'])
  })
  it('the helper restores the pointer when its input ends, in both forms (program and PowerShell)', () => {
    expect(INPUT_HELPER.source).toMatch(/SbCursor\.End\(\);\s*\}\s*\}/)
    expect(INPUT_HELPER.ps.trim().endsWith('[SbCursor]::End()')).toBe(true)
    // SPI_SETCURSORS (0x57) reloads the person's own scheme.
    expect(INPUT_HELPER.source).toContain('SystemParametersInfo(0x57')
    // Shapes come from a timer thread too, so the program's stdout must be synchronized.
    expect(INPUT_HELPER.source).toContain('TextWriter.Synchronized')
  })
})
