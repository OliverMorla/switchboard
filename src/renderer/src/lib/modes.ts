import { create } from 'zustand'
import type { PerfMode, PerfOn, PerfState } from '@shared/protocol'
import { hub } from './client'
import { toast, useStore } from './store'

interface Modes {
  state: PerfState | null
  /** A switch is under way: the computer may be asking for permission. */
  busy: boolean
}
export const useModes = create<Modes>(() => ({ state: null, busy: false }))

export const MODE_NAME: Record<PerfMode, string> = { normal: 'Standard', work: 'Work', game: 'Gaming', focus: 'Focus', night: 'Night' }

/** The modes this hub has that change something, in the order they're offered (focus from hub API 10, night from 11). */
export const useModesOn = (): PerfOn[] => useStore((s) => { const api = s.hub?.api ?? 1; return api >= 11 ? ON_ALL : api >= 10 ? ON_10 : ON_OLD })
const ON_ALL: PerfOn[] = ['game', 'focus', 'night', 'work']
const ON_10: PerfOn[] = ['game', 'focus', 'work']
const ON_OLD: PerfOn[] = ['game', 'work']

/** This hub has modes, and you manage its computer. */
export const useHasModes = (): boolean => useStore((s) => (s.hub?.api ?? 1) >= 5 && !!s.me?.admin)

export async function loadModes(): Promise<void> {
  const r = await hub.perf()
  if (r) useModes.setState({ state: r.state })
}

/** Switch modes, or change what one does. The hub's answer says what came of it. */
export async function changeMode(o: Parameters<typeof hub.setPerf>[0]): Promise<void> {
  if (useModes.getState().busy) return
  useModes.setState({ busy: true })
  const r = await hub.setPerf(o)
  useModes.setState({ busy: false, ...(r ? { state: r.state } : {}) })
  if (r?.message) toast(r.message)
}

/** From the sidebar or the palette. The first time, show what a mode does before it does it. */
export function pickMode(mode: PerfMode): void {
  if (mode !== 'normal' && !useStore.getState().hub?.modeSetUp) return useStore.setState({ settings: 'performance' })
  if (mode !== useStore.getState().hub?.mode) void changeMode({ mode })
}

// A connection that drops mid-switch never answers; another computer has its own modes.
useStore.subscribe((s, was) => {
  if (s.hubId !== was.hubId) useModes.setState({ state: null, busy: false })
  else if (s.conn !== was.conn && s.conn !== 'open') useModes.setState({ busy: false })
})
