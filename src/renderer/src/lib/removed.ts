import type { RemovedLine } from '@shared/protocol'

export interface RemovedGroup {
  key: string
  place: string
  side?: RemovedLine['side']
  /** When any of them was last used: the first group is where you left off. */
  at: number
  /** Helpers right after the line that opened them. */
  rows: { line: RemovedLine; depth: number; under: string[] }[]
}

/** Removed lines by project, the one you worked in last first, with helpers under their line. */
export function groupRemoved(lines: RemovedLine[], find = ''): RemovedGroup[] {
  const q = find.trim().toLowerCase()
  const hit = (l: RemovedLine): boolean => !q || [l.title, `@${l.name}`, l.place, l.kind, l.parent?.name ?? ''].some((t) => t.toLowerCase().includes(q))
  const groups = new Map<string, RemovedLine[]>()
  for (const l of lines) {
    if (!hit(l)) continue
    const key = `${l.side ?? ''}:${l.place}`
    const g = groups.get(key)
    if (g) g.push(l)
    else groups.set(key, [l])
  }
  return [...groups]
    .map(([key, list]) => {
      const here = new Set(list.map((l) => l.id))
      const kids = new Map<string, RemovedLine[]>()
      for (const l of list) if (l.parent && l.parent.id !== l.id && here.has(l.parent.id)) kids.set(l.parent.id, [...(kids.get(l.parent.id) ?? []), l])
      const rows: RemovedGroup['rows'] = []
      const seen = new Set<string>()
      const walk = (l: RemovedLine, depth: number): string[] => {
        if (seen.has(l.id)) return []
        seen.add(l.id)
        const row = { line: l, depth, under: [] as string[] }
        rows.push(row)
        for (const k of kids.get(l.id) ?? []) row.under.push(k.id, ...walk(k, depth + 1))
        return row.under
      }
      const tops = list.filter((l) => !l.parent || !here.has(l.parent.id)).sort((a, b) => b.at - a.at)
      for (const l of [...tops, ...list]) walk(l, 0)
      return { key, place: list[0]!.place, side: list[0]!.side, at: Math.max(...list.map((l) => l.at)), rows }
    })
    .sort((a, b) => b.at - a.at)
}
