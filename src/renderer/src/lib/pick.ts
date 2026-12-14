import type { SessionInfo } from '@shared/protocol'
import { useShallow } from 'zustand/react/shallow'
import { pickNext } from './railGroups'
import { railLines, useStore } from './store'

/**
 * Picking several lines in the sidebar, as in a file list: Ctrl (⌘) + click adds or takes away one,
 * Shift + click takes everything between. A plain click opens a line and ends the picking.
 */

export function pick(id: string, how: 'one' | 'range'): void {
  const st = useStore.getState()
  useStore.setState(pickNext({ picked: st.picked, from: st.pickFrom, open: st.panes[st.focused] ?? null }, id, how, railLines(true).map((s) => s.id)))
}

/** A line with every line under it, folded ones too. */
export function pickFamily(id: string): void {
  const all = Object.values(useStore.getState().sessions)
  const out = new Set([id])
  for (let n = 0; n !== out.size; ) {
    n = out.size
    for (const s of all) if (s.parent && out.has(s.parent.id)) out.add(s.id)
  }
  useStore.setState({ picked: [...out], pickFrom: id })
}

export const clearPick = (): void => {
  if (useStore.getState().picked.length) useStore.setState({ picked: [], pickFrom: null })
}

export const usePicked = (): SessionInfo[] => useStore(useShallow((st) => st.picked.flatMap((id) => st.sessions[id] ?? [])))
