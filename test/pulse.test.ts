import { describe, expect, it } from 'vitest'
import { pulseAge } from '../src/renderer/src/lib/pulse'

describe('pulseAge', () => {
  it('starts a wait at 0 and counts from there, so a lamp drawn again carries on', () => {
    expect(pulseAge('a:1', 1000)).toBe(0)
    expect(pulseAge('a:1', 4500)).toBe(3500)
  })
  it('starts over for the next wait of the same line', () => {
    expect(pulseAge('a:2', 9000)).toBe(0)
  })
  it('forgets waits that ended long ago', () => {
    expect(pulseAge('b:1', 0)).toBe(0)
    pulseAge('c:1', 4_000_000)
    expect(pulseAge('b:1', 4_000_001)).toBe(0)
  })
})
