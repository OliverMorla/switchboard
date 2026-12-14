import type { IPty } from 'node-pty'

/** The parts of node-pty 1.1 that hold a Windows terminal open (`lib/windowsPtyAgent.js`). */
interface Agent {
  _useConpty?: boolean
  _useConptyDll?: boolean
  _inSocket?: { destroy(): void }
  _conoutSocketWorker?: { dispose(): void }
}
const agentOf = (p: IPty): Agent | undefined => (p as unknown as { _agent?: Agent })._agent

/** Windows terminals already told to close: a second `kill()` would free the same console twice. */
const told = new WeakSet<IPty>()

/** End a terminal's program. */
export function endPty(p: IPty): void {
  if (agentOf(p)) {
    if (told.has(p)) return
    told.add(p)
  }
  try {
    p.kill()
  } catch {
    /* already gone */
  }
}

/**
 * Let go of a terminal whose program has ended. On Windows node-pty never closes the pipe its keys go
 * through, and ends the thread that reads its output only in `kill()`: each program that ended by itself
 * left that thread, its console's process and 14 handles behind, about 3 MB. With both closed the console
 * goes too (3 handles stay, inside node-pty). `kill()` itself won't do: the program is gone, and it would
 * end whatever has that process id by now.
 */
export function freePty(p: IPty): void {
  const agent = agentOf(p)
  if (!agent?._useConpty || agent._useConptyDll) return
  agent._inSocket?.destroy()
  agent._conoutSocketWorker?.dispose()
}
