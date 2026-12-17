import type { ExitNodeInfo } from '../../shared/protocol'
import { sameDevice } from './device-name'

/**
 * "Route through home": this computer's internet traffic goes out through one of your machines at
 * home (a Tailscale exit node), with the local network still reachable. Pure: the hub runs the CLI.
 *
 * Which one: the one you prefer while it's online, else the likeliest to be always on (a Mac or a
 * Linux box before a Windows PC, which sleeps more), never a phone. Tailscale doesn't move to another
 * exit node by itself when the one in use goes offline (traffic just stops), so while Switchboard
 * routes through home it moves to the next one that's online.
 */

const osRank = (os: string): number => (/linux/i.test(os) ? 0 : /mac/i.test(os) ? 1 : /windows/i.test(os) ? 2 : 3)

/** Exit nodes in the order to try them. */
export function rankExitNodes(nodes: ExitNodeInfo[], prefer?: string): ExitNodeInfo[] {
  return nodes
    .filter((n) => !/ios|android/i.test(n.os))
    .slice()
    .sort((a, b) => Number(b.online) - Number(a.online) || Number(sameDevice(b.name, prefer)) - Number(sameDevice(a.name, prefer)) || osRank(a.os) - osRank(b.os) || a.name.localeCompare(b.name))
}

export function pickExitNode(nodes: ExitNodeInfo[], prefer?: string): ExitNodeInfo | undefined {
  const best = rankExitNodes(nodes, prefer)[0]
  return best?.online ? best : undefined
}

/**
 * What to do now, while routing through home is on: nothing, move to another exit node (the one
 * in use went offline, or the preferred one is back), or stop (it was turned off outside
 * Switchboard, which wins).
 */
export function exitPlan(nodes: ExitNodeInfo[], prefer: string | undefined, active: { name?: string; online: boolean } | undefined): { do: 'none' } | { do: 'use'; node: ExitNodeInfo } | { do: 'stop' } {
  if (!active) return { do: 'stop' }
  const best = pickExitNode(nodes, prefer)
  if (!best) return { do: 'none' }
  if (!active.online) return sameDevice(best.name, active.name) ? { do: 'none' } : { do: 'use', node: best }
  // Back on the one you prefer once it's online again.
  if (prefer && sameDevice(best.name, prefer) && !sameDevice(active.name, prefer)) return { do: 'use', node: best }
  return { do: 'none' }
}
