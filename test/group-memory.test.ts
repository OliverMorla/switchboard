import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '@shared/protocol'
import { groupUse, memText } from '@/lib/groupMemory'
import { railSections, RAIL_VIEW_DEFAULTS } from '@/lib/railGroups'

const line = (id: string, p: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: id, kind: 'claude', title: id, cwd: '/x', state: 'idle', createdAt: 1, usedAt: 1, lastActiveAt: 1, resumable: true, shots: [], ...p }) as SessionInfo

describe('a group’s memory', () => {
  it('reads well at every size', () => {
    expect([2, 640.4, 999, 1000, 1229, 10188, 10190, 12288].map(memText)).toEqual(['2 MB', '640 MB', '999 MB', '1.0 GB', '1.2 GB', '9.9 GB', '10 GB', '12 GB'])
  })

  it('counts running lines only, and offers to pause what isn’t busy', () => {
    const u = groupUse(
      [line('a'), line('b', { state: 'working' }), line('sh', { kind: 'shell', resumable: false }), line('p', { state: 'exited', paused: true }), line('e', { state: 'exited' })],
      { a: 300, b: 400, sh: 5, e: 999 }
    )
    expect(u.mb).toBe(705)
    expect(u.idle.map((s) => s.id)).toEqual(['a'])
    expect(u.idleMb).toBe(300)
    expect(u.pausable.map((s) => s.id)).toEqual(['a', 'b'])
    expect([u.busy, u.terminals, u.paused.length, u.ended.length]).toEqual([1, 1, 1, 1])
    // Agents pause; only terminals end.
    expect(u.shells.map((s) => s.id)).toEqual(['sh'])
  })

  it('says nothing when nothing is running or known', () => {
    expect(groupUse([line('e', { state: 'exited' })], { e: 1 }).mb).toBeUndefined()
    expect(groupUse([line('a')], {}).mb).toBeUndefined()
    expect(groupUse([line('a')]).mb).toBeUndefined()
  })
})

describe('paused lines in the sidebar', () => {
  const all = [line('e', { state: 'exited', usedAt: 9 }), line('p', { state: 'exited', paused: true, usedAt: 5 }), line('a')]
  it('sit between running and ended ones, and stay when ended ones are hidden', () => {
    const ids = (ended: boolean): string[] => railSections(all, { ...RAIL_VIEW_DEFAULTS, ended }, (k) => k).flatMap((g) => g.items.map((s) => s.id))
    expect(ids(true)).toEqual(['a', 'p', 'e'])
    expect(ids(false)).toEqual(['a', 'p'])
  })
  it('have a status of their own', () => {
    expect(railSections(all, { ...RAIL_VIEW_DEFAULTS, group: 'status' }, (k) => k).map((g) => g.label)).toEqual(['Idle', 'Paused', 'Ended'])
  })
})
