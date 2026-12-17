import { describe, expect, it } from 'vitest'
import { exitPlan, pickExitNode, rankExitNodes } from '../src/main/hub/exit-node'
import { routeHomeText } from '../src/renderer/src/lib/tailnet'

const mac = { name: 'mac-studio', os: 'macOS', online: true, active: false, address: '100.101.1.2' }
const pc = { name: 'desktop', os: 'windows', online: true, active: false, address: '100.101.1.1' }
const phone = { name: 'iphone', os: 'iOS', online: true, active: false }

describe('route through home', () => {
  it('prefers the chosen one while it’s on, else a Mac or Linux box before a PC, never a phone', () => {
    expect(pickExitNode([pc, mac, phone])?.name).toBe('mac-studio')
    expect(pickExitNode([pc, mac], 'desktop')?.name).toBe('desktop')
    expect(pickExitNode([pc, { ...mac, online: false }], 'mac-studio')?.name).toBe('desktop')
    expect(pickExitNode([{ ...pc, online: false }, phone])).toBeUndefined()
    expect(rankExitNodes([pc, mac, phone]).map((n) => n.name)).toEqual(['mac-studio', 'desktop'])
  })

  it('moves off an exit node that went offline, back to the preferred one, and stops when turned off elsewhere', () => {
    const off = { ...mac, online: false }
    expect(exitPlan([off, pc], 'mac-studio', { name: 'mac-studio', online: false })).toEqual({ do: 'use', node: pc })
    expect(exitPlan([mac, pc], 'mac-studio', { name: 'desktop', online: true })).toEqual({ do: 'use', node: mac })
    expect(exitPlan([mac, pc], 'mac-studio', { name: 'mac-studio', online: true })).toEqual({ do: 'none' })
    expect(exitPlan([mac, pc], undefined, { name: 'desktop', online: true })).toEqual({ do: 'none' })
    expect(exitPlan([off, { ...pc, online: false }], undefined, { name: 'mac-studio', online: false })).toEqual({ do: 'none' })
    expect(exitPlan([mac], undefined, undefined)).toEqual({ do: 'stop' })
  })

  it('says what’s happening', () => {
    expect(routeHomeText({ nodes: [mac], offers: false, routeHome: true, active: 'mac-studio' })).toEqual({ text: 'Internet goes out through mac-studio. Your local network still works.', bad: false })
    expect(routeHomeText({ nodes: [mac], offers: false, routeHome: false, active: 'mac-studio' }).text).toMatch(/turned on in Tailscale/)
    expect(routeHomeText({ nodes: [mac], offers: false, routeHome: true, active: 'mac-studio', stalled: true })).toMatchObject({ bad: true, text: expect.stringMatching(/offline, so internet is stopped.*moves to another/) })
    expect(routeHomeText({ nodes: [mac, pc], offers: false, routeHome: true, active: 'mac-studio', stalled: true }).text).toMatch(/Moving to desktop…$/)
    expect(routeHomeText({ nodes: [mac], offers: false, routeHome: false }).text).toMatch(/^Off/)
    expect(routeHomeText({ nodes: [{ ...mac, online: false }], offers: false, routeHome: false }).text).toMatch(/None of your exit nodes/)
  })
})
