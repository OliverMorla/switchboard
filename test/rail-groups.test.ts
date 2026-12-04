import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '@shared/protocol'
import { cleanRailView, folderName, kidsKey, railOrder, railSections, RAIL_VIEW_DEFAULTS, type RailView } from '@/lib/railGroups'

let n = 0
function line(p: Partial<SessionInfo>): SessionInfo {
  n++
  return {
    id: p.id ?? `s${n}`,
    name: 'claude',
    profileId: 'p',
    kind: 'claude',
    color: '#f60',
    title: `Line ${n}`,
    cwd: '/home/me/x',
    state: 'idle',
    exitCode: null,
    createdAt: n,
    lastActiveAt: n,
    usedAt: n,
    agentKeys: false,
    resumable: false,
    shots: [],
    ...p
  } as SessionInfo
}
const proj = (id: string, name: string) => ({
  id,
  name,
  where: 'wsl' as const,
  display: `~/projects/${name}`
})
const label = (k: string): string => ({ claude: 'Claude Code', codex: 'Codex' })[k] ?? k
const view = (p: Partial<RailView>): RailView => ({
  ...RAIL_VIEW_DEFAULTS,
  ...p
})

const site = proj('wsl:/p/site', 'site')
const api = proj('wsl:/p/api', 'api')
const lines = [
  line({
    id: 'a',
    project: site,
    title: 'Fix nav',
    usedAt: 50,
    createdAt: 1
  }),
  line({
    id: 'b',
    project: api,
    title: 'Add auth',
    kind: 'codex',
    state: 'working',
    usedAt: 90,
    createdAt: 2
  }),
  line({
    id: 'c',
    project: site,
    title: 'Tests',
    state: 'exited',
    exitCode: 0,
    usedAt: 99,
    createdAt: 3
  }),
  line({
    id: 'd',
    project: { ...proj('general:wsl', 'General') },
    title: 'Question',
    state: 'waiting',
    usedAt: 10,
    createdAt: 4
  }),
  line({
    id: 'e',
    cwd: 'C:\\Users\\me\\Games\\space-game\\',
    title: 'Launcher',
    usedAt: 70,
    createdAt: 5
  })
]
const ids = (v: RailView) => railSections(lines, v, label).map((g) => [g.label, g.items.map((s) => s.id).join('')])

describe('sidebar groups', () => {
  it('groups by project, most recent first, with live lines above ended ones', () => {
    expect(ids(view({}))).toEqual([
      ['api', 'b'],
      ['space-game', 'e'],
      ['site', 'ac'],
      ['General', 'd']
    ])
  })

  it('keeps its order while agents work: only typing into a line moves it', () => {
    const before = ids(view({}))
    // Every agent just started a step (lastActiveAt is now), but nobody typed.
    // Activity in the opposite order to use, which used to flip the list.
    const busy = lines.map((s) => ({ ...s, lastActiveAt: 9_000 - (s.usedAt ?? 0), state: s.state === 'exited' ? s.state : ('working' as const) }))
    expect(railSections(busy, view({}), label).map((g) => [g.label, g.items.map((s) => s.id).join('')])).toEqual(before)
    // You typed into the General line: it (and its group) go to the top.
    const typed = lines.map((s) => (s.id === 'd' ? { ...s, usedAt: 5_000 } : s))
    expect(railSections(typed, view({}), label)[0]!.label).toBe('General')
  })

  it('gives each project group a place for its + button', () => {
    const g = railSections(lines, view({}), label)
    expect(g.find((x) => x.label === 'site')?.target).toEqual({
      projectId: 'wsl:/p/site'
    })
    expect(g.find((x) => x.label === 'General')?.target).toEqual({
      general: true
    })
    expect(g.find((x) => x.label === 'space-game')?.target).toEqual({ like: 'e' })
    expect(g.find((x) => x.label === 'site')?.title).toBe('~/projects/site')
  })

  it('sorts groups and lines by name', () => {
    expect(ids(view({ sort: 'name' }))).toEqual([
      ['api', 'b'],
      ['General', 'd'],
      ['site', 'ac'],
      ['space-game', 'e']
    ])
  })

  it('groups by status in a fixed order, and by agent', () => {
    expect(ids(view({ group: 'status' }))).toEqual([
      ['Needs you', 'd'],
      ['Working', 'b'],
      ['Idle', 'ea'],
      ['Ended', 'c']
    ])
    expect(ids(view({ group: 'agent', sort: 'oldest' }))).toEqual([
      ['Claude Code', 'adec'],
      ['Codex', 'b']
    ])
  })

  it('hides ended lines, and empty groups with them', () => {
    expect(ids(view({ group: 'status', ended: false })).map(([l]) => l)).toEqual(['Needs you', 'Working', 'Idle'])
    expect(ids(view({ group: 'none', sort: 'newest', ended: false }))).toEqual([['Lines', 'edba']])
  })

  it('numbers only the rows you can see', () => {
    const g = railSections(lines, view({}), label)
    const site = g.find((x) => x.label === 'site')!.key
    expect(railOrder(g, [site], true).map((s) => s.id)).toEqual(['b', 'e', 'd'])
    expect(railOrder(g, [site], false).map((s) => s.id)).toEqual(['b', 'e', 'a', 'c', 'd'])
  })

  it('repairs whatever was stored', () => {
    expect(
      cleanRailView({
        group: 'folder',
        sort: 7,
        ended: 'no',
        collapsed: ['x', 3]
      })
    ).toEqual({ ...RAIL_VIEW_DEFAULTS, collapsed: ['x'] })
    expect(cleanRailView(null)).toEqual(RAIL_VIEW_DEFAULTS)
    expect(folderName('/home/me/site/')).toBe('site')
    expect(folderName('C:\\a\\b')).toBe('b')
  })

  it('says where a project group runs when its lines agree (Windows hubs)', () => {
    const win = proj('local:C:/p/site', 'site')
    const g = railSections(
      [
        line({ id: 'w1', project: site, side: 'wsl' }),
        line({ id: 'w2', project: win, side: 'local' }),
        line({ id: 'm1', project: { ...proj('general:wsl', 'General') }, side: 'wsl' }),
        line({ id: 'm2', project: { ...proj('general:local', 'General') }, side: 'local' }),
        line({ id: 'x', project: api })
      ],
      view({}),
      label
    )
    const by = (k: string) => g.find((x) => x.key === k)!
    expect(by('p:wsl:/p/site').side).toBe('wsl')
    expect(by('p:local:C:/p/site').side).toBe('local')
    // Mixed (General on both sides) or unknown (not a Windows hub): each line says it instead.
    expect(by('general').side).toBeUndefined()
    expect(by('p:wsl:/p/api').side).toBeUndefined()
    expect(railSections([line({ id: 'z', side: 'wsl' })], view({ group: 'status' }), label)[0].side).toBeUndefined()
  })

  describe('helpers under the line that opened them', () => {
    const up = (id: string, name = 'claude') => ({ id, name })
    const fam = [
      line({ id: 'p', project: site, title: 'Lead', usedAt: 10, createdAt: 1 }),
      line({ id: 'k1', project: site, title: 'Helper 1', parent: up('p'), usedAt: 95, createdAt: 2 }),
      line({ id: 'g', project: site, title: 'Grandkid', parent: up('k1', 'helper'), usedAt: 5, createdAt: 3 }),
      line({ id: 'k2', project: site, title: 'Helper 2', parent: up('p'), usedAt: 20, createdAt: 4 }),
      line({ id: 'o', project: site, title: 'Other', usedAt: 50, createdAt: 5 }),
      line({ id: 'x', project: api, title: 'Elsewhere', parent: up('p'), usedAt: 60, createdAt: 6 })
    ]
    const siteOf = (v: Partial<RailView> = {}) => railSections(fam, view(v), label).find((g) => g.label === 'site')!

    it('nests a family, ranked by its busiest member', () => {
      const g = siteOf()
      // Helper 1 was active last, so its family leads; inside, the sort holds (k1 before k2).
      expect(g.items.map((s) => s.id)).toEqual(['p', 'k1', 'g', 'k2', 'o'])
      expect(g.depth).toMatchObject({ p: 0, k1: 1, g: 2, k2: 1, o: 0 })
      expect(g.kids).toEqual({ p: 3, k1: 1 })
    })

    it('leaves a helper at the top level when its parent is in another group', () => {
      const api2 = railSections(fam, view({}), label).find((g) => g.label === 'api')!
      expect(api2.items.map((s) => s.id)).toEqual(['x'])
      expect(api2.depth.x).toBe(0)
    })

    it('folds a line\'s helpers, and Ctrl+Alt+1–9 skip them', () => {
      const v = { collapsed: [kidsKey('p')] }
      const g = siteOf(v)
      expect(g.hidden.sort()).toEqual(['g', 'k1', 'k2'])
      const all = railSections(fam, view(v), label)
      expect(railOrder(all, v.collapsed, true).map((s) => s.id)).toEqual(['p', 'o', 'x'])
    })

    it('survives a parent loop', () => {
      const loop = [line({ id: 'a1', project: site, parent: up('b1') }), line({ id: 'b1', project: site, parent: up('a1') })]
      const g = railSections(loop, view({}), label)[0]
      expect(g.items.map((s) => s.id).sort()).toEqual(['a1', 'b1'])
    })
  })
})
