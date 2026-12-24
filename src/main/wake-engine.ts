/**
 * The wake-word spotter, in a process of its own (Electron's utilityProcess, started by main/wake.ts).
 * It gets the microphone's sound as 16 kHz samples from the window, and answers only with the word it
 * heard. It has no network code and no way to send sound anywhere: nothing heard leaves the computer here.
 * Kept out of the main process so a slow or crashing engine can't freeze the app's windows.
 */
import type { SpotterMessage, SpotterReply } from './wake-spotter'
import { loadSpotter, type Spotter } from './wake-spotter'

const port = (process as NodeJS.Process & { parentPort?: Electron.ParentPort }).parentPort
let spotter: Spotter | null = null
const reply = (r: SpotterReply): void => port?.postMessage(r)

port?.on('message', (e: { data: SpotterMessage }) => {
  const m = e.data
  try {
    if (m.t === 'start') {
      spotter?.free()
      spotter = null
      spotter = loadSpotter(m)
      reply({ t: 'ready', engine: spotter.name })
    } else if (m.t === 'audio') {
      if (!spotter || !(m.samples instanceof Float32Array)) return
      const word = spotter.accept(m.samples)
      if (word) reply({ t: 'hit', word })
    } else if (m.t === 'reset') {
      spotter?.reset()
    } else if (m.t === 'stop') {
      spotter?.free()
      spotter = null
      process.exit(0)
    }
  } catch (err) {
    reply({ t: 'error', message: (err as Error).message || String(err) })
  }
})
