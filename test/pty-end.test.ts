// What node-pty leaves open of a Windows terminal, let go of by hand, and never by process id.
import type { IPty } from 'node-pty'
import { describe, expect, it } from 'vitest'
import { endPty, freePty } from '../src/main/hub/pty-end'

const terminal = (agent: object = {}): { p: IPty; did: string[] } => {
  const did: string[] = []
  const p = {
    kill: () => void did.push('kill'),
    _agent: {
      _useConpty: true,
      _useConptyDll: false,
      _inSocket: { destroy: () => void did.push('keys') },
      _conoutSocketWorker: { dispose: () => void did.push('thread') },
      ...agent
    }
  }
  return { p: p as unknown as IPty, did }
}

describe('a Windows terminal that ended', () => {
  it('by itself: closes its pipe and thread, without killing by process id', () => {
    const { p, did } = terminal()
    freePty(p)
    expect(did).toEqual(['keys', 'thread'])
  })
  it('because it was told to: is told once', () => {
    const { p, did } = terminal()
    endPty(p)
    endPty(p) // End, then Remove before it was gone
    freePty(p)
    expect(did).toEqual(['kill', 'keys', 'thread'])
  })
  it('leaves other systems, and the older Windows terminal, to node-pty', () => {
    const did: string[] = []
    const unix = { kill: () => void did.push('kill') } as unknown as IPty
    freePty(unix)
    endPty(unix)
    endPty(unix)
    expect(did).toEqual(['kill', 'kill'])
    const old = terminal({ _useConpty: false })
    freePty(old.p)
    expect(old.did).toEqual([])
  })
})
