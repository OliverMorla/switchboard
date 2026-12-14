import { useEffect } from 'react'
import type { ResourceEnv, ResourceInfo } from '@shared/protocol'
import { hub } from './client'
import { useStore } from './store'

/** Places on screen that show readings now. The hub samples only while there's at least one. */
let shown = 0
let asked = false

/** Ask for readings while something shows them, this window is visible and the hub can give them. */
function sync(): void {
  const s = useStore.getState()
  const open = s.conn === 'open' && !!s.me && (s.hub?.api ?? 1) >= 3
  // A dropped connection forgot about us.
  if (!open) asked = false
  const want = open && shown > 0 && !document.hidden
  if (want === asked) return
  asked = want
  if (open) hub.watchResources(want)
}
document.addEventListener('visibilitychange', sync)
useStore.subscribe((s, was) => {
  if (s.conn === was.conn && s.me?.id === was.me?.id && s.hub?.api === was.hub?.api && s.hubId === was.hubId) return
  // Another hub, or the same one again: these numbers are no longer its.
  if (s.conn !== 'open' || s.hubId !== was.hubId) {
    asked = false
    if (s.resources) useStore.setState({ resources: null })
  }
  sync()
})

/** How busy the hub's computer is, kept up to date while the component is on screen; null until it's known. */
export function useResources(): ResourceInfo | null {
  useEffect(() => {
    shown++
    sync()
    return () => {
      shown--
      sync()
    }
  }, [])
  return useStore((s) => s.resources)
}

/** The hub can say how busy its computer is (older ones can't). */
export const useHasResources = (): boolean => useStore((s) => (s.hub?.api ?? 1) >= 3)

/** The hub can pause lines and say what each takes (older ones can't). */
export const useCanPause = (): boolean => useStore((s) => (s.hub?.api ?? 1) >= 4)

export const share = (used: number, total: number): number => (total > 0 ? Math.max(0, Math.min(100, Math.round((used / total) * 100))) : 0)
/** 9.4, 61, 1.8 TB. */
export const size = (gb: number): string => (gb >= 1000 ? `${(gb / 1024).toFixed(1)} TB` : `${num(gb)} GB`)
const num = (gb: number): string => (gb >= 10 || Number.isInteger(gb) ? String(Math.round(gb)) : gb.toFixed(1))
/** "26 of 61 GB", "1.3 of 1.8 TB", "757 GB of 1.8 TB". */
export function usedOf(used: number, total: number): string {
  if (total < 1000) return `${num(used)} of ${num(total)} GB`
  return used >= 1000 ? `${(used / 1024).toFixed(1)} of ${(total / 1024).toFixed(1)} TB` : `${size(used)} of ${size(total)}`
}

/** At or past this, a reading is called high (with a sign and words, not just a colour). */
export const HIGH = 90

/** From here on, parts slow themselves down to stay safe (or are close to it). */
const HOT = { cpu: 95, gpu: 88, disk: 75 }
export const isHot = (part: keyof typeof HOT, temp?: number): boolean => (temp ?? 0) >= HOT[part]

export interface Reading {
  id: 'ram' | 'cpu' | 'gpu' | 'disk'
  label: string
  /** For screen readers and tooltips. */
  long: string
  pct?: number
  high: boolean
  /** °C, where it's known, and whether that's more than it should be. */
  temp?: number
  hot?: boolean
  /** Something else to look at, in words, while the number itself is fine (the cap on lines is full). */
  warn?: string
}

/** The four numbers of the small display. What this computer doesn't have is left out; before the first reading, all are blank. */
export function readings(i: ResourceInfo | null): Reading[] {
  const ram = i?.envs[0]
  const gpu = i?.gpus.find((g) => g.pct !== undefined)
  const disk = i?.disks[0]
  const row = (id: Reading['id'], label: string, long: string, pct: number | undefined, o: { warn?: string; temp?: number } = {}): Reading => ({ id, label, long, pct, high: (pct ?? 0) >= HIGH, ...(o.temp !== undefined ? { temp: o.temp, hot: id !== 'ram' && isHot(id, o.temp) } : {}), ...(o.warn ? { warn: o.warn } : {}) })
  const full = i?.envs.filter((e) => e.room === 'full').map((e) => e.name) ?? []
  return [
    row('ram', 'RAM', 'Memory', ram && share(ram.usedGb, ram.totalGb), { warn: full.length ? `nearly no room for more lines: ${full.join(' and ')}` : undefined }),
    row('cpu', 'CPU', 'Processor', i?.cpu, { temp: i?.cpuTemp }),
    ...(i && !gpu ? [] : [row('gpu', 'GPU', 'Graphics', gpu?.pct, { temp: gpu?.temp })]),
    ...(i && !disk ? [] : [row('disk', 'Disk', disk ? `Disk ${disk.name}` : 'Disk', disk && share(disk.usedGb, disk.totalGb), { temp: disk?.temp })])
  ]
}

/** What keeps the processor busy, in words: the line that uses most, or that it isn't your lines. Nothing while it's quiet. */
export function busiest(i: ResourceInfo, sessions: Record<string, { name: string; projectName?: string }>): string | undefined {
  if (!i.lineCpu || (i.cpu ?? 0) < 25) return undefined
  const list = Object.entries(i.lineCpu).sort((a, b) => b[1] - a[1])
  const all = list.reduce((n, [, p]) => n + p, 0)
  const top = list.find(([id]) => sessions[id])
  if (!top || all < i.cpu! / 4) return 'Mostly other programs, not your lines'
  const s = sessions[top[0]]!
  return `${top[1] >= i.cpu! / 2 ? 'Mostly' : 'Most from'} @${s.name}${s.projectName ? ` in ${s.projectName}` : ''}, ${top[1]}%`
}

/** The lines in a place, for the row under its memory. */
export const linesIn = (e: ResourceEnv): string => (e.lines === 1 ? '1 line' : e.lines ? `${e.lines} lines` : 'No lines')

/** Is there room for more lines, in a sentence: the warning where there isn't, else what's left. */
export function roomSummary(i: ResourceInfo): { ok: boolean; text: string } {
  const short = i.envs.filter((e) => e.room !== 'ok')
  if (short.length) return { ok: false, text: short.map((e) => e.note).join(' ') }
  const free = (e: ResourceEnv): string => size(e.freeGb).replace(' ', '\u00a0')
  const [here, wsl] = i.envs
  return { ok: true, text: `Room for more lines: ${here ? free(here) : 'some'} left${wsl ? ` on ${here!.name}, ${free(wsl)} in ${wsl.name}` : ''}.` }
}
