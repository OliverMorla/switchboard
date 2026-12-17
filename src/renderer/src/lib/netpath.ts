/**
 * Which network a WebRTC stream really runs over, from the candidate pair it picked: your local
 * network (straight, fastest), Tailscale (encrypted tunnel, works anywhere), or the open internet.
 * Pure, for tests.
 */
export type NetPath = 'lan' | 'tailscale' | 'internet' | 'relay'

export function classifyCandidate(c: { address?: string | null; candidateType?: string | null }): NetPath | undefined {
  if (c.candidateType === 'relay') return 'relay'
  const a = (c.address ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!a) return undefined
  // Safari and Chrome hide local addresses behind mDNS names: only ever on the local network.
  if (a.endsWith('.local')) return 'lan'
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(a.replace(/^::ffff:/, ''))
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])]
    if (x === 100 && y >= 64 && y <= 127) return 'tailscale'
    if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254)) return 'lan'
    return 'internet'
  }
  if (a.startsWith('fd7a:115c:a1e0:')) return 'tailscale'
  if (/^f[cd]|^fe80/.test(a)) return 'lan'
  return a.includes(':') ? 'internet' : undefined
}

export const PATH_LABEL: Record<NetPath, string> = { lan: 'Local network', tailscale: 'Tailscale', internet: 'Internet', relay: 'Relay server' }

/** The pair in use, and what it runs over, from `getStats()`. */
export function streamPath(stats: { forEach: (f: (x: Record<string, unknown>) => void) => void; get: (id: string) => Record<string, unknown> | undefined }): NetPath | undefined {
  let path: NetPath | undefined
  stats.forEach((x) => {
    if (x.type !== 'candidate-pair' || !x.nominated || x.state !== 'succeeded') return
    const remote = typeof x.remoteCandidateId === 'string' ? stats.get(x.remoteCandidateId) : undefined
    const local = typeof x.localCandidateId === 'string' ? stats.get(x.localCandidateId) : undefined
    const read = (c?: Record<string, unknown>) => (c ? classifyCandidate({ address: (c.address ?? c.ip) as string | undefined, candidateType: c.candidateType as string | undefined }) : undefined)
    // The far end says the most; the near end fills in when the far end hid its address.
    path = read(remote) ?? read(local) ?? path
  })
  return path
}

/** For the stream's pill: as short as it gets. */
export const PATH_SHORT: Record<NetPath, string> = { lan: 'LAN', tailscale: 'Tailscale', internet: 'Internet', relay: 'Relay' }
export const PATH_HINT: Record<NetPath, string> = {
  lan: 'Straight over your local network: the fastest path.',
  tailscale: 'Through Tailscale’s encrypted tunnel. Machines shows whether that path is direct or relayed.',
  internet: 'Over the open internet, encrypted end to end.',
  relay: 'Through a relay server: slower than a direct path.'
}
