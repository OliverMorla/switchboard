import { useEffect, useReducer, useState, type ComponentType, type ReactNode } from 'react'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Fetch it, also over a connection that drops for a moment. */
async function fetched<T>(load: () => Promise<T>): Promise<T> {
  for (const pause of [400, 1500]) {
    try {
      return await load()
    } catch {
      await wait(pause)
    }
  }
  return load()
}

interface Around {
  /** Shown until it's there. */
  waiting?: ReactNode
  /** Shown when it can't be fetched, instead of a message where it would have been. */
  missing?: (retry: () => void) => ReactNode
}

export interface Later<P> {
  (props: P & Around): ReactNode
  /** Fetch it now, before anything shows it. */
  load(): Promise<void>
}

/**
 * A part of the app that isn't needed to draw the first screen, in a file of its own. Once fetched it
 * draws at once like any other component. Unlike `lazy`, a fetch that failed is tried again, and what
 * failed shows a way on in its own place instead of taking the whole window down.
 */
export function later<P extends object>(load: () => Promise<ComponentType<P>>): Later<P> {
  let Part: ComponentType<P> | undefined
  let going: Promise<void> | undefined
  const get = (): Promise<void> =>
    (going ??= fetched(load).then(
      (c) => void (Part = c),
      (e) => {
        going = undefined
        throw e
      }
    ))
  function LaterPart({ waiting = null, missing, ...props }: P & Around): ReactNode {
    const [, draw] = useReducer((n: number) => n + 1, 0)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (Part || failed) return
      let on = true
      void get().then(
        () => on && draw(),
        () => on && setFailed(true)
      )
      return () => {
        on = false
      }
    }, [failed])
    if (Part) return <Part {...(props as unknown as P)} />
    const retry = (): void => setFailed(false)
    return !failed ? waiting : missing ? missing(retry) : <Missing onRetry={retry} />
  }
  return Object.assign(LaterPart, { load: get })
}

function Missing({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="m-auto flex max-w-[320px] flex-col items-center gap-4 p-6 text-center">
      <p className="text-[15px] leading-relaxed text-fog">This part of Switchboard couldn’t be loaded. Check the connection, or reload if Switchboard was just updated.</p>
      <div className="flex gap-2">
        <button className="btn" onClick={() => location.reload()}>
          Reload
        </button>
        <button className="btn btn-primary" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  )
}
