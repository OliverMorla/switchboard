import type { SessionInfo } from '@shared/protocol'

/** How the sidebar arranges lines. Kept on this device. */
export type RailGroup = 'project' | 'status' | 'agent' | 'none'
export type RailSort = 'recent' | 'newest' | 'oldest' | 'name'
export interface RailView {
  group: RailGroup
  sort: RailSort
  /** Show lines whose agent has exited. */
  ended: boolean
  /** Keys of groups folded shut. */
  collapsed: string[]
}

export const RAIL_VIEW_DEFAULTS: RailView = {
  group: 'project',
  sort: 'recent',
  ended: true,
  collapsed: []
}

const GROUPS: RailGroup[] = ['project', 'status', 'agent', 'none']
const SORTS: RailSort[] = ['recent', 'newest', 'oldest', 'name']

/** Whatever was stored, as a valid view. */
export function cleanRailView(v: unknown): RailView {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof RailView, unknown>>
  return {
    group: GROUPS.includes(o.group as RailGroup) ? (o.group as RailGroup) : RAIL_VIEW_DEFAULTS.group,
    sort: SORTS.includes(o.sort as RailSort) ? (o.sort as RailSort) : RAIL_VIEW_DEFAULTS.sort,
    ended: typeof o.ended === 'boolean' ? o.ended : RAIL_VIEW_DEFAULTS.ended,
    collapsed: Array.isArray(o.collapsed) ? o.collapsed.filter((k): k is string => typeof k === 'string').slice(0, 200) : []
  }
}

/** Where a new line from a group's + button opens. */
// A plain folder goes by one of its lines: the hub takes folder paths only from its own computer,
// but opens a fresh line beside an existing one for any device.
export type GroupTarget = { projectId: string } | { general: true } | { like: string }

export interface RailSection {
  key: string
  label: string
  /** Full path or longer description, for a tooltip. */
  title?: string
  /** Lines in order, each helper right after the line that opened it. */
  items: SessionInfo[]
  target?: GroupTarget
  /** How deep each line sits under the line that opened it (0 for most). */
  depth: Record<string, number>
  /** How many helpers each line has here (all levels). */
  kids: Record<string, number>
  /** Lines hidden because a line above them has its helpers folded. */
  hidden: string[]
  /** On a Windows hub, where a project group's lines run: WSL or Windows itself. */
  side?: Side
}

export type Side = 'local' | 'wsl'

/** Where a line runs, on a Windows hub (undefined elsewhere). */
export const sideOf = (s: SessionInfo): Side | undefined => s.side

/** Short and long names for a side, for tags and screen readers. */
export const SIDE_LABEL: Record<Side, { tag: string; long: string }> = {
  wsl: { tag: 'WSL', long: 'Runs in WSL' },
  local: { tag: 'Win', long: 'Runs on Windows' }
}

/** A line that can't go on without you: a question, a usage limit, or its bell. */
export const needsYou = (s: SessionInfo): boolean => s.state !== 'exited' && (s.state === 'waiting' || !!s.menu || !!s.gate || (!!s.limit && !s.limit.warn))
const STATUS: {
  key: string
  label: string
  test: (s: SessionInfo) => boolean
}[] = [
  {
    key: 'status:you',
    label: 'Needs you',
    test: needsYou
  },
  {
    key: 'status:working',
    label: 'Working',
    test: (s) => !needsYou(s) && (s.state === 'working' || s.state === 'starting')
  },
  { key: 'status:idle', label: 'Idle', test: (s) => !needsYou(s) && s.state === 'idle' },
  { key: 'status:paused', label: 'Paused', test: (s) => !!s.paused },
  { key: 'status:ended', label: 'Ended', test: (s) => s.state === 'exited' && !s.paused }
]

/** The last folder of a path, Windows or POSIX. */
export function folderName(p: string): string {
  return (
    p
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || p
  )
}

function projectOf(s: SessionInfo): {
  key: string
  label: string
  title?: string
  target: GroupTarget
} {
  if (s.project?.id.startsWith('general:')) return { key: 'general', label: 'General', target: { general: true } }
  if (s.project)
    return {
      key: `p:${s.project.id}`,
      label: s.project.name,
      title: s.project.display,
      target: { projectId: s.project.id }
    }
  if (s.ssh) return { key: `ssh:${s.ssh.host}`, label: s.ssh.host, title: `Terminals on ${s.ssh.host}`, target: { like: s.id } }
  return {
    key: `d:${s.cwd}`,
    label: folderName(s.cwd),
    title: s.cwd,
    target: { like: s.id }
  }
}

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })

/** Line order inside a group. Live lines stay above paused ones, and those above ended ones, whatever the sort. */
export function sortLines(list: SessionInfo[], sort: RailSort): SessionInfo[] {
  const cmp: Record<RailSort, (a: SessionInfo, b: SessionInfo) => number> = {
    // When you last typed into it, not when its agent last worked: lines don't jump around on their own.
    recent: (a, b) => (b.usedAt ?? b.createdAt) - (a.usedAt ?? a.createdAt) || b.createdAt - a.createdAt,
    newest: (a, b) => b.createdAt - a.createdAt,
    oldest: (a, b) => a.createdAt - b.createdAt,
    name: (a, b) => byName(a.title, b.title) || byName(a.name, b.name)
  }
  const ended = (s: SessionInfo): number => (s.state !== 'exited' ? 0 : s.paused ? 1 : 2)
  return [...list].sort((a, b) => ended(a) - ended(b) || cmp[sort](a, b) || (a.id < b.id ? -1 : 1))
}

/**
 * The sidebar's sections, in order. With `none` there is one unlabelled section. Empty sections are
 * left out; groups by project or agent are ordered by the same sort as their lines (a group's
 * newest or most recent line stands for it), and status groups keep a fixed order.
 */
export function railSections(sessions: SessionInfo[], view: RailView, agentLabel: (kind: string) => string): RailSection[] {
  const pinned = sessions.filter((s) => s.pinned)
  if (!pinned.length) return flatSections(sessions, view, agentLabel).map((g) => nest(g, view.collapsed))
  // Pinned lines leave their group for one section at the top, in the order they were pinned,
  // ended ones too: they're the ones you keep coming back to.
  pinned.sort((a, b) => a.pinned! - b.pinned! || (a.id < b.id ? -1 : 1))
  const top = nest({ key: PINNED, label: 'Pinned', items: pinned }, view.collapsed)
  return [top, ...flatSections(sessions.filter((s) => !s.pinned), view, agentLabel).map((g) => nest(g, view.collapsed))]
}

/** The key of the sidebar's Pinned section. */
export const PINNED = 'pinned'

/** The key that folds a line's helpers. */
export const kidsKey = (id: string): string => `kids:${id}`

/**
 * Put helpers under the line that opened them, when both are in this section. A family keeps the
 * place of its best member (a busy helper keeps its parent near the top); inside it, the sort holds.
 */
export function nest(g: Omit<RailSection, 'depth' | 'kids' | 'hidden'>, collapsed: string[]): RailSection {
  const here = new Set(g.items.map((s) => s.id))
  const rank = new Map(g.items.map((s, i) => [s.id, i]))
  const children = new Map<string, SessionInfo[]>()
  const roots: SessionInfo[] = []
  for (const s of g.items) {
    const p = s.parent?.id
    if (p && p !== s.id && here.has(p)) children.set(p, [...(children.get(p) ?? []), s])
    else roots.push(s)
  }
  const best = new Map<string, number>()
  const bestOf = (s: SessionInfo, seen: Set<string>): number => {
    if (best.has(s.id)) return best.get(s.id)!
    seen.add(s.id)
    let b = rank.get(s.id)!
    for (const c of children.get(s.id) ?? []) if (!seen.has(c.id)) b = Math.min(b, bestOf(c, seen))
    best.set(s.id, b)
    return b
  }
  roots.sort((a, b) => bestOf(a, new Set()) - bestOf(b, new Set()))
  const shut = new Set(collapsed)
  const items: SessionInfo[] = []
  const depth: Record<string, number> = {}
  const kids: Record<string, number> = {}
  const hidden: string[] = []
  const placed = new Set<string>()
  const walk = (s: SessionInfo, d: number, folded: boolean): number => {
    if (placed.has(s.id)) return 0
    placed.add(s.id)
    items.push(s)
    depth[s.id] = d
    if (folded) hidden.push(s.id)
    let n = 0
    for (const c of children.get(s.id) ?? []) n += 1 + walk(c, d + 1, folded || shut.has(kidsKey(s.id)))
    if (n) kids[s.id] = n
    return n
  }
  for (const r of roots) walk(r, 0, false)
  // Anything left (a loop of parents, which shouldn't happen) still shows, at the top level.
  for (const s of g.items) if (!placed.has(s.id)) walk(s, 0, false)
  return { ...g, items, depth, kids, hidden }
}

function flatSections(sessions: SessionInfo[], view: RailView, agentLabel: (kind: string) => string): Omit<RailSection, 'depth' | 'kids' | 'hidden'>[] {
  const shown = view.ended ? sessions : sessions.filter((s) => s.state !== 'exited' || s.paused)
  if (view.group === 'none') return shown.length ? [{ key: 'all', label: 'Lines', items: sortLines(shown, view.sort) }] : []

  if (view.group === 'status') {
    return STATUS.map((g) => ({
      key: g.key,
      label: g.label,
      items: sortLines(shown.filter(g.test), view.sort)
    })).filter((g) => g.items.length)
  }

  const groups = new Map<string, Omit<RailSection, 'depth' | 'kids' | 'hidden'>>()
  for (const s of shown) {
    const g = view.group === 'project' ? projectOf(s) : { key: `a:${s.kind}`, label: agentLabel(s.kind) }
    const cur = groups.get(g.key)
    if (cur) cur.items.push(s)
    else groups.set(g.key, { ...g, items: [s] })
  }
  const list = [...groups.values()].map((g) => {
    const items = sortLines(g.items, view.sort)
    // A project group says where it runs when its lines agree (Windows hubs only).
    const sides = new Set(items.map(sideOf))
    const side = view.group === 'project' && sides.size === 1 ? [...sides][0] : undefined
    return { ...g, items, ...(side ? { side } : {}) }
  })
  // A group with a live line ranks above one with only ended lines.
  const live = (g: { items: SessionInfo[] }): number => (g.items[0].state === 'exited' ? 1 : 0)
  const lead = sortLines(
    list.map((g) => g.items[0]),
    view.sort
  )
  const rank = new Map(lead.map((s, i) => [s.id, i]))
  return list.sort((a, b) => (view.sort === 'name' ? byName(a.label, b.label) : live(a) - live(b) || (rank.get(a.items[0].id) ?? 0) - (rank.get(b.items[0].id) ?? 0)))
}

/** Lines in sidebar order. With `visibleOnly`, lines in folded groups are skipped (for Ctrl+Alt+1–9). */
export function railOrder(sections: RailSection[], collapsed: string[], visibleOnly: boolean): SessionInfo[] {
  const shut = new Set(collapsed)
  if (!visibleOnly) return sections.flatMap((g) => g.items)
  return sections.flatMap((g) => {
    if (shut.has(g.key)) return []
    const off = new Set(g.hidden)
    return g.items.filter((s) => !off.has(s.id))
  })
}

/** What's picked after clicking `id`. `order` is the rows you can see, top to bottom; `open` the line in front. */
export function pickNext(st: { picked: string[]; from: string | null; open: string | null }, id: string, how: 'one' | 'range', order: string[]): { picked: string[]; pickFrom: string | null } {
  // The line in front counts as the first one, the way a file you clicked before does.
  const start = st.picked.length ? st.picked : st.open && order.includes(st.open) ? [st.open] : []
  if (how === 'range') {
    const anchor = st.picked.length && st.from && order.includes(st.from) ? st.from : (start[0] ?? id)
    const [a, b] = [order.indexOf(anchor), order.indexOf(id)]
    return { picked: a < 0 || b < 0 ? [id] : order.slice(Math.min(a, b), Math.max(a, b) + 1), pickFrom: anchor }
  }
  // Ctrl + click on the open line, with nothing else picked, picks just that one.
  const was = st.picked.length || id !== st.open ? start : []
  return { picked: was.includes(id) ? was.filter((x) => x !== id) : [...was, id], pickFrom: id }
}
