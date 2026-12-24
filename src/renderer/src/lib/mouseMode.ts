import { create } from 'zustand'
import { cleanMouseMode, type MouseMode } from '@shared/cursor'

/** How the mouse works on another computer's screen, remembered on this device (shared/cursor.ts). */
export const MOUSE_KEY = 'sb.screenMouse'

export const loadMouseMode = (store?: Pick<Storage, 'getItem'>): MouseMode => {
  try {
    return cleanMouseMode((store ?? localStorage).getItem(MOUSE_KEY))
  } catch {
    return cleanMouseMode(null)
  }
}

export const useMouseMode = create<{ mode: MouseMode }>(() => ({ mode: loadMouseMode() }))

export function setMouseMode(mode: MouseMode): void {
  const next = cleanMouseMode(mode)
  useMouseMode.setState({ mode: next })
  try {
    localStorage.setItem(MOUSE_KEY, next)
  } catch {
    /* private mode: it holds for this window only */
  }
}

// The screen's own window and Settings are separate pages: a change in one shows in the other.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === MOUSE_KEY) useMouseMode.setState({ mode: cleanMouseMode(e.newValue) })
  })
