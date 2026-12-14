import { useSyncExternalStore } from 'react'

/**
 * "2m ago" goes stale, so whoever shows it looks at the clock again every half minute. One timer for
 * all of them, and none while nobody can see the window.
 */
const readers = new Set<() => void>()
let turn = 0
let timer: ReturnType<typeof setInterval> | undefined

const beat = (): void => {
  turn++
  for (const r of readers) r()
}

function run(): void {
  const want = readers.size > 0 && !document.hidden
  if (want && !timer) timer = setInterval(beat, 30_000)
  else if (!want && timer) {
    clearInterval(timer)
    timer = undefined
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && readers.size) beat()
  run()
})

function subscribe(r: () => void): () => void {
  readers.add(r)
  run()
  return () => {
    readers.delete(r)
    run()
  }
}

/** Draw again every half minute. */
export const useHalfMinute = (): void => void useSyncExternalStore(subscribe, () => turn)
