import type { ExitState, HomeRoutesState, MachineInfo } from '@shared/protocol'

const DAY = 86_400_000

/**
 * One short thing about a machine's Tailscale link, for its row: an expired or expiring key first,
 * then how traffic gets there (relayed is slower for screens and games). `bad` marks a problem.
 */
export function machineHealth(m: MachineInfo, now = Date.now()): { text: string; title: string; bad: boolean } | undefined {
  if (m.tags?.length) return undefined
  if (m.expired || (m.keyExpiry && m.keyExpiry <= now)) return { text: 'Key expired', title: 'Its Tailscale key has expired: sign in to Tailscale on it again.', bad: true }
  if (m.keyExpiry && m.keyExpiry - now < 14 * DAY) {
    const d = Math.max(0, Math.round((m.keyExpiry - now) / DAY))
    return { text: `Key expires ${d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`}`, title: 'Its Tailscale key expires soon. Sign in again there, or turn off key expiry for it in the admin console.', bad: true }
  }
  if (!m.online || !m.path) return undefined
  if (m.path.via === 'direct') return { text: 'Direct', title: 'Tailscale reaches it directly: the fastest path.', bad: false }
  if (m.path.via === 'peer-relay') return { text: 'Peer relay', title: 'Tailscale reaches it through one of your own relays.', bad: false }
  if (m.path.via === 'relay')
    return {
      text: m.path.region ? `Relayed (${m.path.region})` : 'Relayed',
      title: 'Tailscale can’t reach it directly, so traffic goes through a relay server. Remote screens and games will be slower. A different network, or allowing UDP on this one, usually fixes it.',
      bad: true
    }
  return undefined
}

/** What "Route through home" is doing, in a sentence. `bad`: internet is stopped. */
export function routeHomeText(e: ExitState): { text: string; bad: boolean } {
  if (e.active && e.stalled) {
    const next = e.nodes.find((n) => n.online && n.name !== e.active && !/ios|android/i.test(n.os))
    const then = !e.routeHome ? ' Turn this off, or off and on again to pick another.' : next ? ` Moving to ${next.name}…` : ' Switchboard moves to another as soon as one is on.'
    return { text: `${e.active} is offline, so internet is stopped here.${then}`, bad: true }
  }
  if (e.active) return { text: `Internet goes out through ${e.active}${e.routeHome ? '' : ' (turned on in Tailscale)'}. Your local network still works.`, bad: false }
  const best = e.nodes.find((n) => n.online)
  if (!best) return { text: 'None of your exit nodes is on right now.', bad: false }
  return { text: 'Off: internet goes straight out. Turn it on for public Wi-Fi, or for services that only work from home.', bad: false }
}

/** The line under "Home network routes": what Switchboard does, or the trap it would fix. `bad`: the trap is set. */
export function homeRoutesText(h: HomeRoutesState, windows: boolean): { text: string; bad: boolean } {
  const now = h.acceptRoutes === undefined ? '' : ` “Use Tailscale subnets” is ${h.acceptRoutes ? 'on' : 'off'}.`
  if (h.enabled) return { text: `${h.why}`, bad: false }
  if (h.atHome && h.acceptRoutes && windows)
    return { text: `“Use Tailscale subnets” is on while you’re at home, so Windows sends your local network through Tailscale and your other machines fall back to a relay. Turn this on to fix it.`, bad: true }
  return { text: `Off at home, on away, by itself, so your home network is reachable while you travel.${now}`, bad: false }
}
