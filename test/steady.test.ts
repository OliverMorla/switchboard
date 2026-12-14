// What the window may not do for as long as an agent works or nothing happens: redraw itself all the time.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { lampStep, workingGlow } from '../src/renderer/src/lib/lamp'

const src = (f: string): string => fs.readFileSync(path.join(__dirname, '../src/renderer/src', f), 'utf8')

describe('a working lamp', () => {
  it('follows the output in a few steps, and ignores changes nobody sees', () => {
    expect([0, 0.2, 0.5, 0.8, 1].map(lampStep)).toEqual([0, 0.25, 0.5, 0.75, 1])
    expect(lampStep(0.61)).toBe(lampStep(0.52)) // one spinner redraw or two in a tick
    expect([workingGlow(0), workingGlow(1)]).toEqual([0.5, 1])
    expect(workingGlow(7)).toBe(1)
  })
  it('never fades: a fade as long as the time between two levels never ends', () => {
    expect(src('styles.css')).toMatch(/\.lamp\[data-state='working'\] \{\s*transition: none;/)
  })
})

describe('the computer readings', () => {
  it('move their bars at once, not on every frame for half of each reading', () => {
    expect(src('components/Resources.tsx')).not.toMatch(/transition-\[width\]|transition-all/)
  })
})
