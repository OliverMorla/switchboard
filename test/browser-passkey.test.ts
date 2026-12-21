// passkey-main.js and passkey-relay.js, run against a stand-in page: what the page's own passkey
// requests see (nothing different), what Switchboard hears, and what a cancel does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Msg = Record<string, any>

interface Page {
  container: { get(o?: unknown): Promise<unknown>; create(o?: unknown): Promise<unknown> }
  /** What Chrome got for each request: the options, and a way to finish it. */
  asked: { options: Msg; resolve(v: unknown): void }[]
  heard: Msg[]
  /** What the relay sent the worker. */
  toWorker: Msg[]
  cancel(id?: string): void
  leave(): void
}

const g = globalThis as Msg

async function page(o: { noAny?: boolean } = {}): Promise<Page> {
  vi.resetModules()
  const asked: Page['asked'] = []
  class CredentialsContainer {
    get(options: Msg): Promise<unknown> {
      return this.ask(options)
    }
    create(options: Msg): Promise<unknown> {
      return this.ask(options)
    }
    ask(options: Msg): Promise<unknown> {
      // Like Chrome: the request ends when its signal aborts, with the signal's reason.
      return new Promise((resolve, reject) => {
        asked.push({ options, resolve })
        options?.signal?.addEventListener('abort', () => reject(options.signal.reason))
      })
    }
  }
  const doc = new EventTarget()
  const win = new EventTarget()
  const heard: Msg[] = []
  doc.addEventListener('switchboard-passkey', (e) => {
    try {
      heard.push(JSON.parse((e as CustomEvent).detail))
    } catch {
      /* what a page could send; the relay's test is about that */
    }
  })
  const toWorker: Msg[] = []
  const listeners: ((m: Msg, s: Msg) => void)[] = []
  Object.assign(g, {
    CredentialsContainer,
    document: doc,
    addEventListener: win.addEventListener.bind(win),
    chrome: { runtime: { id: 'ext', sendMessage: vi.fn(async (m: Msg) => void toWorker.push(m)), onMessage: { addListener: (f: (m: Msg, s: Msg) => void) => listeners.push(f) } } }
  })
  const any = AbortSignal.any
  if (o.noAny) (AbortSignal as Msg).any = undefined
  try {
    await import('../resources/browser-extension/passkey-main.js')
    await import('../resources/browser-extension/passkey-relay.js')
  } finally {
    AbortSignal.any = any
  }
  return {
    container: new CredentialsContainer(),
    asked,
    heard,
    toWorker,
    cancel: (id) => listeners.forEach((f) => f({ t: 'passkeyCancel', id }, { id: 'ext' })),
    leave: () => win.dispatchEvent(new Event('pagehide'))
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for('switchboard.passkeys'))
  delete g.__switchboardPasskeyRelay
})
afterEach(() => {
  for (const k of ['CredentialsContainer', 'document', 'addEventListener', 'chrome']) delete g[k]
})

describe('watching a page’s passkey requests', () => {
  it('passes the request on as the page made it, and the page gets Chrome’s answer', async () => {
    const p = await page()
    const mine = new AbortController()
    const options = { publicKey: { challenge: new Uint8Array(32), rpId: 'portal.example' }, signal: mine.signal }
    const req = p.container.get(options)
    expect(p.asked).toHaveLength(1)
    expect(p.asked[0]!.options.publicKey).toBe(options.publicKey)
    p.asked[0]!.resolve('credential')
    await expect(req).resolves.toBe('credential')
    await tick()
    expect(p.heard.map((h) => h.t)).toEqual(['open', 'closed'])
    expect(p.heard[0]).toMatchObject({ kind: 'get' })
    expect(p.toWorker.map((m) => m.state)).toEqual(['open', 'closed'])
    expect(p.toWorker[0]).toEqual({ t: 'passkey', state: 'open', id: p.heard[0]!.id, kind: 'get' })
  })

  it('the page’s own signal still cancels its request', async () => {
    const p = await page()
    const mine = new AbortController()
    const req = p.container.create({ publicKey: {}, signal: mine.signal })
    mine.abort(new DOMException('page gave up', 'AbortError'))
    await expect(req).rejects.toMatchObject({ name: 'AbortError', message: 'page gave up' })
    await tick()
    expect(p.heard.map((h) => [h.t, h.kind])).toEqual([
      ['open', 'create'],
      ['closed', undefined]
    ])
  })

  it('a cancel from Switchboard ends it as if the person pressed Cancel', async () => {
    const p = await page()
    const req = p.container.get({ publicKey: {} })
    const other = p.container.get({ publicKey: {} })
    p.cancel(p.heard[0]!.id)
    await expect(req).rejects.toMatchObject({ name: 'NotAllowedError' })
    // Only that one.
    p.asked[1]!.resolve('second')
    await expect(other).resolves.toBe('second')
  })

  it('leaves quiet requests, passwords and Chromes without AbortSignal.any alone', async () => {
    const p = await page()
    const conditional = { publicKey: {}, mediation: 'conditional' }
    void p.container.get(conditional)
    void p.container.get({ password: true })
    void p.container.get()
    expect(p.asked.map((a) => a.options)).toEqual([conditional, { password: true }, undefined])
    expect(p.heard).toEqual([])

    const old = await page({ noAny: true })
    const s = new AbortController().signal
    const withSignal = { publicKey: {}, signal: s }
    void old.container.get(withSignal)
    expect(old.asked[0]!.options).toBe(withSignal)
  })

  it('says the requests ended when the page goes away', async () => {
    const p = await page()
    void p.container.get({ publicKey: {} })
    p.leave()
    expect(p.heard.map((h) => h.t)).toEqual(['open', 'closed'])
  })

  it('the relay passes on only what it should', async () => {
    const p = await page()
    const say = (detail: string): boolean => g.document.dispatchEvent(new CustomEvent('switchboard-passkey', { detail }))
    say('not json')
    say(JSON.stringify({ t: 'open', id: 'BAD ID' }))
    say(JSON.stringify({ t: 'other', id: 'abc' }))
    say(JSON.stringify({ t: 'open', id: 'abc', kind: 'weird', site: 'https://evil.example' }))
    expect(p.toWorker).toEqual([{ t: 'passkey', state: 'open', id: 'abc', kind: 'get' }])
  })
})
