import { create } from 'zustand'
import { hub } from './client'
import { deviceInfo } from './device'
import { desktop } from './platform'
import { useStore } from './store'

/** This page is a screen window's (main/screen-window.ts): only the other computer's screen, nothing else. */
export const isScreenWindow = !!desktop && new URLSearchParams(location.search).get('view') === 'screen'

/**
 * Where the remote screen is, beside the lines: `windows`, the hubs whose screen has a window of its
 * own (desktop app); `mini`, the phone's or browser's viewer shrunk to a corner so the chats are free.
 */
export const useScreenView = create<{ windows: string[]; mini: boolean }>(() => ({ windows: [], mini: false }))

if (desktop?.screenWindow && !isScreenWindow) {
  void desktop.screenWindow.list().then((windows) => useScreenView.setState({ windows }))
  desktop.screenWindow.onList((windows) => useScreenView.setState({ windows }))
}

/** The hub this window is connected to, when its screen can have a window of its own. */
const windowHub = (): string | null => {
  const id = useStore.getState().hubId
  return desktop?.screenWindow && !isScreenWindow && id && id !== 'local' && id !== 'origin' ? id : null
}

/** Whether the connected computer's screen is open in a window of its own right now. */
export const useScreenWindowOpen = (): boolean => {
  const id = useStore((s) => s.hubId)
  return useScreenView((v) => !!id && v.windows.includes(id))
}

/**
 * See the connected computer's screen. In the desktop app it opens in its own window (or that window
 * comes forward), so the chats stay usable here; on a phone or in a browser it opens over the app,
 * and when it's already open (shrunk to a corner) it comes back full size, still connected.
 */
export function openScreen(): void {
  const id = windowHub()
  if (id) {
    const s = useStore.getState()
    void desktop!.screenWindow.open({
      hub: id,
      name: s.hub?.hostname ?? s.hubName ?? 'Remote computer',
      person: s.me?.id,
      ticket: sessionStorage.getItem('sb.ticket') ?? undefined
    })
    return
  }
  if (useStore.getState().screen?.open) return useScreenView.setState({ mini: false })
  hub.screenStart(deviceInfo())
}
