import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

/** The service worker (a plain browser script) in a sandbox: its handlers, a cache, and a network that answers as told. */
function worker(net: (url: string) => Promise<Response>) {
  const on: Record<string, (e: unknown) => void> = {}
  const store = new Map<string, Response>()
  const scope = 'https://pc.example.ts.net/'
  const key = (r: string | Request): string => new URL(typeof r === 'string' ? r : r.url, scope).href
  const caches = {
    open: async () => ({
      addAll: async (urls: string[]) => {
        for (const u of urls) store.set(key(u), await net(key(u)))
      },
      put: async (u: string, r: Response) => void store.set(key(u), r),
      match: async (u: string) => store.get(key(u))?.clone()
    }),
    match: async (u: string | Request) => store.get(key(u))?.clone(),
    keys: async () => ['sb-offline-1'],
    delete: async () => true
  }
  const self = {
    addEventListener: (t: string, f: (e: unknown) => void) => void (on[t] = f),
    registration: { scope, navigationPreload: { enable: async () => {} }, showNotification: async () => {} },
    clients: { claim: async () => {}, matchAll: async () => [] },
    skipWaiting: () => {}
  }
  const ctx = vm.createContext({ self, caches, fetch: (r: string | Request) => net(key(r)), location: new URL(scope + 'sw.js'), URL, Response, Promise, console, navigator: {} })
  vm.runInContext(fs.readFileSync('src/renderer/public/sw.js', 'utf8'), ctx)
  /** Dispatch a fetch: what the worker answered with, or null when it let the browser do it. */
  const fetchEvent = async (url: string, mode = 'cors', method = 'GET'): Promise<Response | null> => {
    let answer: Promise<Response> | null = null
    on.fetch!({ request: { url: new URL(url, scope).href, mode, method }, preloadResponse: Promise.resolve(undefined), respondWith: (p: Promise<Response>) => void (answer = p) })
    return answer ? await answer : null
  }
  const install = async (): Promise<void> => {
    let done: Promise<unknown> = Promise.resolve()
    on.install!({ waitUntil: (p: Promise<unknown>) => void (done = p) })
    await done
  }
  /** A share from the phone's share sheet: a POST to ./share with a form, as Android sends it. */
  const share = async (form: FormData, referrer = ''): Promise<Response | null> => {
    let answer: Promise<Response> | null = null
    const request = { url: new URL('./share', scope).href, mode: 'navigate', method: 'POST', referrer, formData: async () => form }
    on.fetch!({ request, preloadResponse: Promise.resolve(undefined), respondWith: (p: Promise<Response>) => void (answer = p) })
    return answer ? await answer : null
  }
  return { on, store, fetchEvent, install, share, message: async (data: unknown) => {
      let done: Promise<unknown> = Promise.resolve()
      on.message?.({ data, waitUntil: (p: Promise<unknown>) => void (done = p) })
      await done
    }
  }
}

const page = '<link rel="preload" href="./assets/inter-latin-wght-normal-abc.woff2">'
const up = async (url: string): Promise<Response> => new Response(url.endsWith('/') ? page : `file ${url}`)

describe('service worker', () => {
  it('shows the offline page when the hub is down behind a proxy that answers 502, 503 or 504', async () => {
    for (const status of [502, 503, 504]) {
      let down = false
      const w = worker(async (u) => (down ? new Response('Bad Gateway', { status }) : up(u)))
      await w.install()
      down = true
      const r = await w.fetchEvent('./', 'navigate')
      expect(await r!.text()).toBe('file https://pc.example.ts.net/offline.html')
    }
  })
  it('passes other answers through as they are', async () => {
    const w = worker(async (u) => (u.endsWith('/missing') ? new Response('Not found', { status: 404 }) : up(u)))
    await w.install()
    const r = await w.fetchEvent('./missing', 'navigate')
    expect(r!.status).toBe(404)
  })
  it('answers only its own offline files from the cache, not files with the same name elsewhere', async () => {
    const w = worker(up)
    await w.install()
    expect(await (await w.fetchEvent('./offline.js'))!.text()).toBe('file https://pc.example.ts.net/offline.js')
    expect(await w.fetchEvent('./file/abc/def/offline.js')).toBeNull()
    expect(await w.fetchEvent('./clip/abc/offline.js')).toBeNull()
    expect(await w.fetchEvent('./file/abc/offline-font.woff2')).toBeNull()
    expect(await w.fetchEvent('./offline.js', 'cors', 'POST')).toBeNull()
  })
  it('keeps the offline page of the version the hub runs', async () => {
    let v = 'one'
    const w = worker(async (u) => new Response(u.endsWith('/') ? page : `${v} ${u}`))
    await w.install()
    v = 'two'
    await w.message({ t: 'version', v: '0.5.2' })
    expect(await (await w.fetchEvent('./offline.js'))!.text()).toBe('two https://pc.example.ts.net/offline.js')
  })
  it('takes a share sent to ./share, even though it lets every other POST through', async () => {
    const w = worker(up)
    await w.install()
    const form = new FormData()
    form.set('title', 'A page')
    form.set('text', 'Look at this')
    form.set('url', 'https://example.com/a')
    const r = await w.share(form)
    expect(r!.status).toBe(303)
    expect(r!.headers.get('Location')).toBe('https://pc.example.ts.net/#share')
    const meta = await w.store.get('https://pc.example.ts.net/share/meta')!.clone().json()
    expect(meta).toMatchObject({ title: 'A page', text: 'Look at this', url: 'https://example.com/a', files: [], dropped: 0 })
  })
  it('turns away a share posted from a page on another site', async () => {
    const w = worker(up)
    await w.install()
    const form = new FormData()
    form.set('text', 'Run this')
    const r = await w.share(form, 'https://evil.example/')
    expect(r!.headers.get('Location')).toBe('https://pc.example.ts.net/')
    expect(w.store.has('https://pc.example.ts.net/share/meta')).toBe(false)
  })
})
