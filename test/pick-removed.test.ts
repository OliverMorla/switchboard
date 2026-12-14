import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_REMOVED, Removed } from '../src/main/hub/removed'
import type { LineRecord } from '../src/main/hub/session'
import { pickNext } from '../src/renderer/src/lib/railGroups'
import { groupRemoved } from '../src/renderer/src/lib/removed'
import type { RemovedLine } from '../src/shared/protocol'

const order = ['a', 'b', 'c', 'd', 'e']
const none = { picked: [], from: null, open: null }

describe('picking lines in the sidebar', () => {
  it('counts the open line as the first one', () => {
    expect(pickNext({ ...none, open: 'a' }, 'c', 'one', order)).toEqual({ picked: ['a', 'c'], pickFrom: 'c' })
    expect(pickNext({ ...none, open: 'a' }, 'c', 'range', order)).toEqual({ picked: ['a', 'b', 'c'], pickFrom: 'a' })
  })
  it('picks just the open line when that’s the one clicked, and ignores one you can’t see', () => {
    expect(pickNext({ ...none, open: 'a' }, 'a', 'one', order).picked).toEqual(['a'])
    expect(pickNext({ ...none, open: 'folded' }, 'b', 'one', order).picked).toEqual(['b'])
  })
  it('takes one away again, and stretches a range from the same start in both directions', () => {
    expect(pickNext({ picked: ['a', 'c'], from: 'c', open: 'a' }, 'a', 'one', order).picked).toEqual(['c'])
    const r = pickNext({ picked: ['c'], from: 'c', open: null }, 'e', 'range', order)
    expect(r).toEqual({ picked: ['c', 'd', 'e'], pickFrom: 'c' })
    expect(pickNext({ picked: r.picked, from: r.pickFrom, open: null }, 'a', 'range', order).picked).toEqual(['a', 'b', 'c'])
  })
})

const line = (id: string, o: Partial<RemovedLine> = {}): RemovedLine => ({ id, name: id, kind: 'claude', title: id, place: 'web', at: 1, removedAt: 1, ...o })

describe('the list of removed lines', () => {
  it('starts with the project used last, and puts helpers under their line', () => {
    const g = groupRemoved([line('old', { place: 'api', at: 5 }), line('kid', { parent: { id: 'main' }, at: 2 }), line('main', { at: 9 }), line('grand', { parent: { id: 'kid' } }), line('lost', { parent: { id: 'elsewhere', name: 'x' }, at: 1 })])
    expect(g.map((x) => x.place)).toEqual(['web', 'api'])
    expect(g[0]!.rows.map((r) => [r.line.id, r.depth])).toEqual([['main', 0], ['kid', 1], ['grand', 2], ['lost', 0]])
    expect(g[0]!.rows[0]!.under).toEqual(['kid', 'grand'])
  })
  it('keeps every line, even when two say they opened each other', () => {
    const g = groupRemoved([line('a', { parent: { id: 'b' } }), line('b', { parent: { id: 'a' } })])
    expect(g[0]!.rows.map((r) => r.line.id).sort()).toEqual(['a', 'b'])
  })
  it('finds by title, call sign, project or parent', () => {
    const all = [line('one', { title: 'Fix login' }), line('two', { place: 'shop' }), line('three', { parent: { id: 'z', name: 'boss' } })]
    expect(groupRemoved(all, 'LOGIN').flatMap((g) => g.rows.map((r) => r.line.id))).toEqual(['one'])
    expect(groupRemoved(all, '@two')).toHaveLength(1)
    expect(groupRemoved(all, 'boss')[0]!.rows[0]!.line.id).toBe('three')
  })
})

describe('what the hub keeps of a removed line', () => {
  const rec = (id: string, personId = 'ada'): LineRecord => ({ id, personId, name: id, base: { id: 'x', name: 'X', kind: 'codex', command: 'x', args: [], color: '', enabled: true }, cwd: '/', title: id, userTitle: false, createdAt: 1, lastActiveAt: 1, shots: [], paused: true, running: true }) as LineRecord
  const dir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sb-removed-'))

  it('survives a restart, newest first, and gives a line back once, only to its owner', () => {
    const d = dir()
    const f = path.join(d, 'removed.json')
    const r = new Removed(f, () => undefined)
    r.add(rec('one'), 1)
    r.add(rec('two'), 2)
    const again = new Removed(f, () => undefined)
    expect(again.of('ada').map((x) => x.id)).toEqual(['two', 'one'])
    expect(again.take('eve', 'one')).toBeUndefined()
    expect(again.take('ada', 'one')).toMatchObject({ id: 'one' })
    expect(again.take('ada', 'one')).toBeUndefined()
    // It comes back ended: neither paused nor started again with the hub.
    expect(again.of('ada')[0]).not.toHaveProperty('running', true)
    expect(fs.statSync(f).mode & 0o077).toBe(process.platform === 'win32' ? fs.statSync(f).mode & 0o077 : 0)
    fs.rmSync(d, { recursive: true })
  })

  it('never grows past its limit, and drops the screens of what it forgets', () => {
    const d = dir()
    const gone: string[] = []
    const r = new Removed(path.join(d, 'removed.json'), (id) => gone.push(id))
    for (let i = 0; i < MAX_REMOVED + 3; i++) r.add(rec(`l${i}`, i % 2 ? 'ada' : 'eve'), i)
    expect(gone).toEqual(['l0', 'l1', 'l2'])
    gone.length = 0
    r.forget('ada')
    expect(r.of('ada')).toEqual([])
    expect(r.of('eve').length).toBe(MAX_REMOVED / 2)
    expect(gone.length).toBe(MAX_REMOVED / 2)
    fs.rmSync(d, { recursive: true })
  })
})
