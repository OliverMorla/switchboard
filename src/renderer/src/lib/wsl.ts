import { create } from 'zustand'
import type { WslStatus } from '@shared/protocol'
import { useStore } from './store'

/**
 * The WSL menu's state (Settings → Projects): the last status, what's running, and which
 * confirmation is open. Apart from the hub client, so the client can open it from a notice.
 */
export type WslAsk = 'restart' | 'shutdown'

interface WslState {
  status: WslStatus | null
  checking: boolean
  busy: WslAsk | null
  asking: WslAsk | null
}

export const useWsl = create<WslState>(() => ({ status: null, checking: false, busy: null, asking: null }))

/** WSL is this computer's, and its menu can stop every line in it: a Windows hub, the admin, at the computer. */
const may = (s: ReturnType<typeof useStore.getState>): boolean => !!s.hub?.local && s.hub.platform === 'win32' && !!s.me?.admin
export const useCanWsl = (): boolean => useStore(may)
export const canWsl = (): boolean => may(useStore.getState())

/** Open the WSL menu in Settings → Projects, with a confirmation already open when `ask` says which. */
export function openWsl(ask?: WslAsk): void {
  useWsl.setState({ asking: ask ?? null })
  useStore.setState({ settings: 'projects', palette: null })
}
