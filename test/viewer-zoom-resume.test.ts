import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cover, MAX_ZOOM, nextZoom, nudge, zoomText } from '../src/renderer/src/lib/zoom'

describe('zooming into the remote screen', () => {
  it('steps 1×, 2×, 3× and back, from wherever a pinch left it', () => {
    expect([1, 2, 3].map(nextZoom)).toEqual([2, 3, 1])
    expect([1.4, 2.5, 3.6, MAX_ZOOM].map(nextZoom)).toEqual([2, 3, 1, 1])
    expect([1, 2, 1.5, 2.25].map(zoomText)).toEqual(['1×', '2×', '1.5×', '2.3×'])
  })

  it('keeps a picture bigger than the view covering it, and centres a smaller one', () => {
    // A picture 800 wide zoomed from x=0 in a 400 view: it may move from 0 to -400, no further.
    expect(cover(50, 0, 800, 400)).toBeCloseTo(0)
    expect(cover(-200, 0, 800, 400)).toBeCloseTo(-200)
    expect(cover(-900, 0, 800, 400)).toBeCloseTo(-400)
    // Letterboxed: starts at 40 (zoomed), 600 wide in a 400 view.
    expect(cover(0, 40, 600, 400)).toBeCloseTo(-40)
    expect(cover(-500, 40, 600, 400)).toBeCloseTo(-240)
    // Smaller than the view (a tall picture's width): centred.
    expect(cover(123, 50, 300, 400)).toBeCloseTo(0)
  })

  it('moves the view only once the pointer nears an edge', () => {
    expect(nudge(200, 400, 0.28)).toBe(0)
    expect(nudge(100, 400, 0.28)).toBeCloseTo(12)
    expect(nudge(390, 400, 0.28)).toBeCloseTo(-102)
  })
})

/** Just enough of the browser's peer connection to drive its connection state. */
class FakePc {
  static last: FakePc
  connectionState: RTCPeerConnectionState = 'new'
  onconnectionstatechange: (() => void) | null = null
  onicecandidate = null
  ontrack = null
  ondatachannel = null
  constructor() {
    FakePc.last = this
  }
  set(s: RTCPeerConnectionState): void {
    this.connectionState = s
    this.onconnectionstatechange?.()
  }
  /** The computer's control channel, opened on this side: `tx` is what it says every second. */
  ctrl(): { tx: () => void } {
    const c = { label: 'ctrl', binaryType: '', onmessage: null as null | ((e: { data: string }) => void) }
    ;(this.ondatachannel as unknown as (e: { channel: typeof c }) => void)({ channel: c })
    return { tx: () => c.onmessage?.({ data: JSON.stringify({ t: 'tx', enc: 'x' }) }) }
  }
  getReceivers = (): unknown[] => []
  getStats = async (): Promise<Map<string, unknown>> => new Map()
  close(): void {}
}

/** Just enough of `document` for the page being in view or not. */
const page = {
  visibilityState: 'visible' as DocumentVisibilityState,
  on: new Set<() => void>(),
  addEventListener(_: string, f: () => void): void {
    this.on.add(f)
  },
  removeEventListener(_: string, f: () => void): void {
    this.on.delete(f)
  },
  show(v: DocumentVisibilityState): void {
    this.visibilityState = v
    for (const f of this.on) f()
  }
}

describe('a direct stream that drops', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('RTCPeerConnection', FakePc)
    vi.stubGlobal('MediaStream', class { getTracks = (): unknown[] => [] })
    page.visibilityState = 'visible'
    page.on.clear()
    vi.stubGlobal('document', page)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const open = async (): Promise<{ phases: string[]; pc: FakePc; v: { alive: boolean; close(): void } }> => {
    const { ViewerStream } = await import('../src/renderer/src/lib/stream')
    const v = new ViewerStream(() => {})
    const phases: string[] = []
    v.onPhase = (p) => phases.push(p)
    return { phases, pc: FakePc.last, v }
  }

  it('that never connected falls back (failed); one that worked and went is lost, to be asked for again', async () => {
    const a = await open()
    a.pc.set('failed')
    expect(a.phases).toEqual(['failed'])
    a.v.close()

    const b = await open()
    b.pc.set('connected')
    b.pc.set('failed')
    expect(b.phases).toEqual(['live', 'lost'])
    expect(b.v.alive).toBe(false)
    b.v.close()
  })

  it('gives a moment of bad signal five seconds to come back before calling it lost', async () => {
    const a = await open()
    a.pc.set('connected')
    a.pc.set('disconnected')
    vi.advanceTimersByTime(4000)
    a.pc.set('connected')
    vi.advanceTimersByTime(5000)
    expect(a.phases).toEqual(['live'])
    a.pc.set('disconnected')
    vi.advanceTimersByTime(5100)
    expect(a.phases).toEqual(['live', 'lost'])
    a.v.close()
  })

  it('calls a picture frozen after five seconds without word from the computer, while in view', async () => {
    const a = await open()
    a.pc.set('connected')
    const ctrl = a.pc.ctrl()
    // Every second, as the computer does: stays live.
    for (let i = 0; i < 10; i++) {
      ctrl.tx()
      vi.advanceTimersByTime(1000)
    }
    expect(a.phases).toEqual(['live'])
    // Then nothing.
    vi.advanceTimersByTime(4000)
    expect(a.phases).toEqual(['live'])
    vi.advanceTimersByTime(2100)
    expect(a.phases).toEqual(['live', 'lost'])
    a.v.close()
  })

  it('doesn\'t count time the page was hidden, or a computer that never says anything', async () => {
    const a = await open()
    a.pc.set('connected')
    a.pc.ctrl().tx()
    page.show('hidden')
    vi.advanceTimersByTime(60_000)
    page.show('visible')
    vi.advanceTimersByTime(4000)
    expect(a.phases).toEqual(['live'])
    vi.advanceTimersByTime(2100)
    expect(a.phases).toEqual(['live', 'lost'])
    a.v.close()

    // An older desktop app that sends no word at all is never called frozen.
    const b = await open()
    b.pc.set('connected')
    vi.advanceTimersByTime(60_000)
    expect(b.phases).toEqual(['live'])
    b.v.close()
    expect(page.on.size).toBe(0)
  })

  it('still gives up on one that never connects after 12 seconds', async () => {
    const a = await open()
    vi.advanceTimersByTime(12_100)
    expect(a.phases).toEqual(['failed'])
    a.v.close()
  })
})
