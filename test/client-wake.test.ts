// Coming back to a phone whose connection died while it slept, without the browser noticing.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sockets: FakeSocket[] = []
/** What the hub can do: 8 and up send the lines again on `refresh`. */
let api = 8
class FakeSocket {
  static OPEN = 1
  readyState = 0
  sent: { t: string }[] = []
  closed = false
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number }) => void
  constructor(readonly url: string) {
    sockets.push(this)
  }
  send = (m: string): void => void this.sent.push(JSON.parse(m))
  close = (): void => void (this.closed = true)
  open(): void {
    this.readyState = 1
    this.onopen?.()
    const me = { id: 'a', name: 'Ada', color: '#fff', admin: true }
    this.says({ t: 'welcome', hub: { version: '1', api }, people: [me], me, agents: [], profiles: [], defaultProfileId: '', sessions: [] })
  }
  says = (m: object): void => this.onmessage?.({ data: JSON.stringify(m) })
}

const at = (): FakeSocket => sockets.at(-1)!
let hub: typeof import('../src/renderer/src/lib/client').hub
let useStore: typeof import('../src/renderer/src/lib/store').useStore

beforeEach(async () => {
  vi.useFakeTimers()
  sockets.length = 0
  api = 8
  const on = { addEventListener: () => {}, removeEventListener: () => {} }
  const store = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  const page = { ...on, hidden: false, hasFocus: () => true, documentElement: { dataset: {}, style: {}, classList: { toggle: () => {} } } }
  const win = { ...on, matchMedia: () => ({ matches: true, ...on }), localStorage: store, sessionStorage: store, document: page, location: { hash: '', search: '', pathname: '/', hostname: 'pc' }, WebSocket: FakeSocket }
  for (const [k, v] of Object.entries({ ...win, window: win })) vi.stubGlobal(k, v)
  vi.resetModules()
  ;({ hub } = await import('../src/renderer/src/lib/client'))
  ;({ useStore } = await import('../src/renderer/src/lib/store'))
  hub.connect({ id: 'origin', name: 'pc', url: 'ws://pc/ws', token: 't' })
  at().open()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The phone sleeps for a minute: nothing comes in, and no timer runs. */
const sleep = (): void => void vi.setSystemTime(Date.now() + 60_000)

it('starts a new connection when the hub stays silent, and once only', async () => {
  sleep()
  hub.wake()
  hub.wake()
  await vi.advanceTimersByTimeAsync(2600)
  expect(sockets.length).toBe(2)
  expect(sockets[0]!.closed).toBe(true)
  expect(useStore.getState().conn).toBe('connecting')
  // What the old one still says goes unheard.
  sockets[0]!.says({ t: 'notice', message: 'late' })
  sockets[0]!.onclose?.({ code: 1006 })
  expect(useStore.getState().toasts).toEqual([])
  at().open()
  expect(useStore.getState().conn).toBe('open')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(sockets.length).toBe(2)
})

it('keeps a connection that answers, and doesn’t ask one that just spoke', async () => {
  const before = at().sent.length
  hub.wake()
  expect(at().sent.length).toBe(before)
  sleep()
  hub.wake()
  const m = at().sent.at(-1) as { t: string; rid: number }
  expect(m.t).toBe('refresh')
  await vi.advanceTimersByTimeAsync(900)
  at().says({ t: 'done', rid: m.rid })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(sockets.length).toBe(1)
})

it('gives a slow connection time: part of the answer is a sign of life', async () => {
  sleep()
  const r = hub.refresh()
  const m = at().sent.at(-1) as unknown as { rid: number }
  await vi.advanceTimersByTimeAsync(2000)
  at().says({ t: 'sessions', sessions: [] })
  await vi.advanceTimersByTimeAsync(3000)
  expect(sockets.length).toBe(1)
  at().says({ t: 'done', rid: m.rid })
  expect(await r).toBe(true)
})

it('asks an older hub something it knows, and reconnects only when you ask for the lines', async () => {
  api = 7
  hub.connect({ id: 'origin', name: 'pc', url: 'ws://pc/ws', token: 't' })
  at().open()
  const n = sockets.length
  sleep()
  hub.wake()
  expect(at().sent.at(-1)!.t).toBe('pushDevices')
  await vi.advanceTimersByTimeAsync(100)
  at().says({ t: 'pushDevices', list: [] })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(sockets.length).toBe(n)
  const r = hub.refresh()
  expect(sockets.length).toBe(n + 1)
  at().open()
  expect(await r).toBe(true)
})

it('starts over when it wakes in the middle of a connection that hangs', () => {
  hub.connect({ id: 'origin', name: 'pc', url: 'ws://pc/ws', token: 't' })
  const n = sockets.length
  sleep()
  hub.wake()
  expect(sockets.length).toBe(n + 1)
})

it('tries again when a connection is never made', () => {
  at().onclose!({ code: 1006 })
  vi.advanceTimersByTime(400)
  expect(sockets.length).toBe(2)
  // Nothing at all comes back.
  vi.advanceTimersByTime(8000)
  expect(useStore.getState().conn).toBe('offline')
  vi.advanceTimersByTime(1000)
  expect(sockets.length).toBe(3)
})

it('tells whoever waits for an answer that it won’t come', async () => {
  const r = hub.machines()
  sleep()
  hub.wake()
  await vi.advanceTimersByTimeAsync(2600)
  expect(await r).toBeNull()
})
