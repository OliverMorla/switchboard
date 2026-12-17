import { describe, expect, it } from 'vitest'
import { classifyCandidate, streamPath } from '../src/renderer/src/lib/netpath'

describe('what a stream runs over', () => {
  it('tells the local network, Tailscale and the internet apart', () => {
    expect(classifyCandidate({ address: '192.168.0.23', candidateType: 'host' })).toBe('lan')
    expect(classifyCandidate({ address: '10.0.0.5' })).toBe('lan')
    expect(classifyCandidate({ address: '172.20.1.1' })).toBe('lan')
    expect(classifyCandidate({ address: '3f2a1b7c-1111-2222-3333-444455556666.local', candidateType: 'host' })).toBe('lan')
    expect(classifyCandidate({ address: '100.101.1.2', candidateType: 'host' })).toBe('tailscale')
    expect(classifyCandidate({ address: 'fd7a:115c:a1e0::1' })).toBe('tailscale')
    expect(classifyCandidate({ address: '100.128.0.1' })).toBe('internet')
    expect(classifyCandidate({ address: '203.0.113.9', candidateType: 'srflx' })).toBe('internet')
    expect(classifyCandidate({ address: '203.0.113.9', candidateType: 'relay' })).toBe('relay')
    expect(classifyCandidate({ address: '' })).toBeUndefined()
  })

  it('reads the pair in use from getStats, falling back to our side when the far one is hidden', () => {
    const report = (entries: Record<string, unknown>[]) => {
      const m = new Map(entries.map((e) => [e.id as string, e]))
      return { forEach: (f: (x: Record<string, unknown>) => void) => m.forEach((v) => f(v)), get: (id: string) => m.get(id) }
    }
    expect(
      streamPath(
        report([
          { id: 'p1', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l1', remoteCandidateId: 'r1' },
          { id: 'p2', type: 'candidate-pair', nominated: false, state: 'waiting', localCandidateId: 'l2', remoteCandidateId: 'r2' },
          { id: 'l1', type: 'local-candidate', address: '192.168.0.10', candidateType: 'host' },
          { id: 'r1', type: 'remote-candidate', address: '100.101.1.2', candidateType: 'host' },
          { id: 'r2', type: 'remote-candidate', address: '192.168.0.11' }
        ])
      )
    ).toBe('tailscale')
    expect(streamPath(report([{ id: 'p', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l', remoteCandidateId: 'r' }, { id: 'l', address: '192.168.0.10' }, { id: 'r', address: '' }]))).toBe('lan')
    expect(streamPath(report([]))).toBeUndefined()
  })
})
