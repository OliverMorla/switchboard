import { useEffect, useRef } from 'react'
import { MotionGroup } from './ui/motion'
import { hub } from '@/lib/client'
import { deviceInfo } from '@/lib/device'
import { desktop } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { Toasts } from '../App'
import { RemoteScreen } from './RemoteScreen'

/**
 * A screen window's whole page (desktop app): the other computer's screen over its own connection to
 * that computer's hub, so the main window keeps the chats. Asks for the screen once signed in; Stop,
 * or closing the window, ends the share, and the window goes with it.
 */
export function ScreenWindowApp({ name }: { name: string }) {
  const conn = useStore((s) => s.conn)
  const me = useStore((s) => s.me)
  const choosing = useStore((s) => s.hub !== null && !s.me && s.people.length > 1)
  const screen = useStore((s) => s.screen)
  const asked = useRef(false)

  useEffect(() => {
    if (conn !== 'open' || !me || asked.current) return
    asked.current = true
    hub.screenStart(deviceInfo())
  }, [conn, me])

  // Stop pressed, or Close after an error: nothing left to show. Only once there was a screen: in the
  // render that asks for it, it isn't there yet.
  const seen = useRef(false)
  useEffect(() => {
    if (screen) seen.current = true
    else if (seen.current) void desktop!.screenWindow.done()
  }, [screen])

  // The window's own close button: Stop first, so the other computer ends the share at once.
  useEffect(
    () =>
      desktop!.screenWindow.onClosing(() => {
        const s = useStore.getState()
        if (s.screen && s.conn === 'open') hub.screenStop()
        setTimeout(() => void desktop!.screenWindow.done(), 60)
      }),
    []
  )

  const waiting = !screen?.open
  return (
    <MotionGroup group="screen" mark>
      <main className="fixed inset-0 grid place-items-center bg-black p-8 text-center text-neutral-50">
        <h1 className="sr-only">{name}’s screen</h1>
        {waiting && (
          <div className="max-w-[360px]" role="status">
            {conn === 'unpaired' ? (
              <p className="text-body">This computer isn’t paired with {name} any more. Pair it again from the main window.</p>
            ) : choosing ? (
              <>
                <p className="text-body">Choose your profile on {name} in the main window, then open the screen again.</p>
                <button className="btn mt-5" onClick={() => void desktop!.screenWindow.done()}>
                  Close
                </button>
              </>
            ) : (
              <>
                <span className="spinner mx-auto mb-4 block" aria-hidden />
                <p className="text-body">{conn === 'open' ? `Asking ${name} for its screen…` : `Connecting to ${name}…`}</p>
              </>
            )}
          </div>
        )}
      </main>
      <RemoteScreen />
      <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex flex-col items-center gap-2 px-4">
        <Toasts />
      </div>
    </MotionGroup>
  )
}

/** The screen window was opened for a computer this app no longer knows. */
export function ScreenWindowMissing() {
  return (
    <main className="fixed inset-0 grid place-items-center bg-black p-8 text-center text-neutral-50">
      <div className="max-w-[360px]">
        <h1 className="text-body font-normal">That computer isn’t one of your machines any more. Add it again in Settings → Machines.</h1>
        <button className="btn mt-5" onClick={() => void desktop!.screenWindow.done()}>
          Close
        </button>
      </div>
    </main>
  )
}
