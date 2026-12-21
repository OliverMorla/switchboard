// The extension's service worker, run against a fake `chrome`: what it does when Chrome refuses the
// debugger on a tab because another extension has a frame in the page (a shopping, password or
// wallet helper), and that it still uses the debugger where Chrome allows it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { debuggerBlocked } from '../resources/browser-extension/lib/mode.js'

const HELPER = 'b'.repeat(32)
const REFUSED = 'Cannot access a chrome-extension:// URL of different extension'
// A 1×1 PNG, enough for the width and height the extension reads from its header.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

type Msg = Record<string, any>
const ev = () => {
  const fns: ((...a: any[]) => unknown)[] = []
  return { addListener: (f: (...a: any[]) => unknown) => fns.push(f), removeListener: (f: (...a: any[]) => unknown) => fns.splice(fns.indexOf(f), 1), fns }
}

interface Rig {
  sock: { sent: Msg[]; receive(m: Msg): void }
  winUpdate: ReturnType<typeof vi.fn>
  /** Every WebSocket the worker opened, oldest first: `sent`, `onmessage`, `onclose`, `closed`. */
  sockets: Msg[]
  /** `gate`: the sites and the always-ask guard the hub sends along; else only https://shop.example. */
  call(tool: string, args?: Msg, gate?: Msg): Promise<Msg>
  page: Record<string, ReturnType<typeof vi.fn>>
  cdp: string[]
  /** The same commands, with what was sent. */
  sent: { method: string; params: Msg }[]
  store: Msg
  /** Says something to the worker as the popup does. */
  popup(m: Msg): Promise<Msg>
  detached(tabId: number, reason: string): void
  dbg: { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn>; sendCommand: ReturnType<typeof vi.fn>; onEvent: ReturnType<typeof ev> }
  win: { state: string }
  tabs: Map<number, Msg>
  capture: ReturnType<typeof vi.fn>
  /** Chrome swaps tab `id` for a new one showing the same page, history and all (a prerender activating). */
  replace(id: number): Promise<number>
  /** Chrome's tabs.goBack and goForward refuse even though the page has history. */
  tabHistoryRefuses: { on: boolean }
  /** Content scripts registered now, by id, and what was injected into open tabs. */
  scripts: { registered: Map<string, Msg>; injected: Msg[] }
  /** Messages the worker sent into tabs. */
  tabMessages: ReturnType<typeof vi.fn>
  /** Says something to the worker as a content script in a web page does. */
  fromPage(m: Msg, sender: Msg): void
  removeTab(id: number): Promise<void>
}

async function load(
  o: {
    attach?: () => Promise<void>
    send?: (method: string, params: Msg) => Promise<unknown>
    mode?: string
    frames?: string[][]
    after?: Rig
    /** Chrome starting the profile: the worker's own start, onStartup and the alarm all at once. */
    startup?: boolean
    /** What storage.local holds instead of the usual pairing. */
    store?: Msg
    /** The profile's primary account, for identity.getProfileUserInfo. */
    account?: { email: string; id: string }
    /** Chrome's windows, for windows.getAll. */
    windows?: Msg[]
    /** How it was installed (management.getSelf): `development` is loaded from a folder. */
    installType?: string
  } = {}
): Promise<Rig> {
  vi.resetModules()
  const store: Msg = { port: 47317, ...(o.store ?? { browserId: 'b1', token: 'tok' }), ...(o.mode ? { mode: o.mode } : {}), ...o.after?.store }
  const sent: { method: string; params: Msg }[] = []
  const sessionStore: Msg = {}
  // `after`: the extension was reloaded; Chrome, its tabs and the extension's local storage are as they were.
  const tabs = o.after?.tabs ?? new Map<number, Msg>()
  let next = Math.max(99, ...tabs.keys()) + 1
  const win = { state: 'minimized' }
  const cdp: string[] = []
  const dbg = {
    attach: vi.fn(o.attach ?? (async () => {})),
    sendCommand: vi.fn(async (_t: unknown, method: string, params: Msg) => {
      cdp.push(method)
      sent.push({ method, params })
      if (o.send) return o.send(method, params)
      if (method === 'Page.getLayoutMetrics') return { cssLayoutViewport: { clientWidth: 1, clientHeight: 1 }, cssVisualViewport: { clientWidth: 1, clientHeight: 1, pageX: 0, pageY: 0 } }
      if (method === 'Page.captureScreenshot') return { data: PNG }
      return {}
    }),
    detach: vi.fn(async () => {}),
    onDetach: ev(),
    onEvent: ev()
  }
  const capture = vi.fn(async () => `data:image/png;base64,${PNG}`)
  const winUpdate = vi.fn(async () => {})
  const tabHistoryRefuses = { on: false }
  /** Each tab's history: the addresses it went through, and where it is in them. */
  const step = (id: number, by: number): Msg => {
    const t = tabs.get(id)
    if (!t) throw new Error(`No tab with id: ${id}.`)
    const at = t.at + by
    if (at < 0 || at >= t.hist.length) throw new Error('Cannot find a next page in history.')
    Object.assign(t, { at, url: t.hist[at] })
    return t
  }
  const onReplaced = ev()
  const scripts = { registered: new Map<string, Msg>(), injected: [] as Msg[] }
  const tabMessages = vi.fn(async () => {})
  const onRemoved = ev()
  const g = globalThis as Msg
  g.chrome = {
    runtime: { id: 'ext', getManifest: () => ({ version: '0.1.0' }), getURL: (p = '') => `chrome-extension://ext/${p}`, onMessage: ev(), onStartup: ev(), onInstalled: ev(), sendMessage: vi.fn(), reload: vi.fn() },
    storage: {
      // Chrome answers storage over IPC, a few milliseconds later; other events arrive meanwhile.
      local: { get: async (keys: string[]) => (o.startup && (await new Promise((r) => setTimeout(r, 5))), Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]]))), set: async (v: Msg) => Object.assign(store, v), remove: async (keys: string | string[]) => void [keys].flat().forEach((k) => delete store[k]) },
      session: { get: async () => ({ ...sessionStore }), set: async (v: Msg) => Object.assign(sessionStore, v) }
    },
    alarms: { create: () => {}, onAlarm: ev() },
    identity: { getProfileUserInfo: vi.fn(async () => o.account ?? { email: '', id: '' }) },
    system: { display: { getInfo: async () => [{ id: 'p', isPrimary: true, bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: { left: 0, top: 0, width: 1920, height: 1040 } }] } },
    action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    commands: { onCommand: ev() },
    windows: {
      get: async (id: number) => ({ id, state: win.state, incognito: false }),
      getLastFocused: async () => ({ id: 1, incognito: false }),
      create: async () => ({ id: 1 }),
      update: winUpdate,
      getAll: async () => o.windows ?? [],
      onCreated: ev()
    },
    tabs: {
      get: async (id: number) => {
        const t = tabs.get(id)
        if (!t) throw new Error(`No tab with id: ${id}.`)
        return { ...t }
      },
      create: async (p: Msg) => {
        const t = { id: next++, url: p.url, title: '', status: 'complete', active: !!p.active, windowId: p.windowId, groupId: -1, hist: [p.url], at: 0 }
        tabs.set(t.id, t)
        return { ...t }
      },
      update: async (id: number, p: Msg) => {
        const t = tabs.get(id)!
        if (p.url) {
          t.hist = [...t.hist.slice(0, t.at + 1), p.url]
          Object.assign(t, { url: p.url, title: 'Webshop', at: t.hist.length - 1 })
        }
        if (p.active) t.active = true
        return { ...t }
      },
      query: async (q: Msg) => [...tabs.values()].filter((t) => (q.active === undefined || t.active === q.active) && (q.windowId === undefined || t.windowId === q.windowId) && (q.groupId === undefined || t.groupId === q.groupId)),
      reload: vi.fn(async (id: number) => void Object.assign(tabs.get(id)!, { discarded: false, status: 'complete' })),
      group: vi.fn(async (p: Msg) => {
        for (const id of p.tabIds) tabs.get(id)!.groupId = 7
        return 7
      }),
      goBack: async (id: number) => {
        if (tabHistoryRefuses.on) throw new Error('Cannot find a next page in history.')
        step(id, -1)
      },
      goForward: async (id: number) => {
        if (tabHistoryRefuses.on) throw new Error('Cannot find a next page in history.')
        step(id, 1)
      },
      remove: async (id: number) => tabs.delete(id),
      captureVisibleTab: capture,
      sendMessage: tabMessages,
      onUpdated: ev(),
      onRemoved,
      onCreated: ev(),
      onReplaced
    },
    tabGroups: { get: async (id: number) => (id === 7 ? { id: 7, windowId: 1, title: '@codex' } : Promise.reject(new Error('No group'))), update: async () => {} },
    scripting: {
      registerContentScripts: async (list: Msg[]) => void list.forEach((x) => scripts.registered.set(x.id, x)),
      unregisterContentScripts: async ({ ids }: { ids: string[] }) => void ids.forEach((i) => scripts.registered.delete(i)),
      getRegisteredContentScripts: async ({ ids }: { ids: string[] }) => ids.filter((i) => scripts.registered.has(i)).map((i) => scripts.registered.get(i)),
      executeScript: async (p: Msg) => (p.files ? (scripts.injected.push(p), [{}]) : p.target.allFrames ? (o.frames ?? [[]]).map((result) => ({ result })) : [{ result: await p.func(...(p.args ?? [])) }])
    },
    management: { get: async (id: string) => (id === HELPER ? { id, name: 'Coupon Helper' } : Promise.reject(new Error('No such extension'))), getSelf: async () => ({ id: 'ext', installType: o.installType ?? 'development' }) },
    debugger: dbg
  }
  // What the page scripts answer (page.js and indicator.js run in the page; here they are stand-ins).
  const page = {
    snapshot: vi.fn(() => ({ tree: '- button "Add to cart" [ref_5]', truncated: false, count: 1 })),
    text: vi.fn(() => ({ text: 'Webshop', truncated: false })),
    locate: vi.fn(() => ({ ok: true, x: 40, y: 80, label: 'button “Add to cart”', covered: '' })),
    focus: vi.fn(() => ({ ok: true })),
    armLinks: vi.fn(() => true),
    domClick: vi.fn(() => ({ ok: true })),
    domType: vi.fn(() => ({ ok: true })),
    domKey: vi.fn(() => ({ ok: true })),
    scrollInfo: vi.fn(() => ({ ok: true, y: 0, height: 2000, view: 700, canScroll: true, x: 640, at: 350, what: 'the page' })),
    reveal: vi.fn(() => ({ ok: true, inView: true, label: 'button “Add to cart”' })),
    settle: vi.fn(async () => true),
    stateOf: vi.fn(() => ({ ok: true })),
    choose: vi.fn(() => ({ ok: true, chosen: ['Blue'], changed: true, value: 'Blue' })),
    setFiles: vi.fn(() => ({ ok: true, input: 'Resume', ref: 'ref_9', names: ['cv.pdf'], odd: [], accept: '' })),
    scrollBy: vi.fn(() => true),
    ratio: vi.fn(() => 1),
    entry: vi.fn(() => [...tabs.values()].map((t) => `${t.id}:${t.at}`).join()),
    // history.back() and forward() in the page: the tab it runs in is the only one with history here.
    go: vi.fn((dir: string) => {
      const t = [...tabs.values()].find((x) => x.hist.length > 1)
      if (!t) return { ok: false }
      step(t.id, dir === 'back' ? -1 : 1)
      return { ok: true }
    })
  }
  g.__sbPage = page
  g.__sbIndicator = { show: vi.fn(), hide: vi.fn(), ghost: vi.fn() }
  let ws: Msg | undefined
  const sockets: Msg[] = []
  g.WebSocket = class {
    static CONNECTING = 0
    static OPEN = 1
    readyState = 0
    sent: Msg[] = []
    onopen?: () => void
    onmessage?: (e: { data: string }) => void
    onclose?: (e: { code: number }) => void
    closed?: number
    constructor() {
      ws = this as unknown as Msg
      sockets.push(ws)
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()
      }, 0)
    }
    send(s: string): void {
      this.sent.push(JSON.parse(s))
    }
    close(code = 1000): void {
      if (this.readyState === 3) return
      this.readyState = 3
      this.closed = code
      setTimeout(() => this.onclose?.({ code }), 0)
    }
  }
  await import('../resources/browser-extension/background.js')
  if (o.startup) {
    for (const f of g.chrome.runtime.onStartup.fns) f()
    for (const f of g.chrome.alarms.onAlarm.fns) f({ name: 'sb-reconnect' })
  }
  for (let i = 0; i < 100 && !ws?.sent.length; i++) await new Promise((r) => setTimeout(r, 5))
  // This worker's own socket, while it's open. A worker from an earlier test can still dial out (its
  // retry timer outlives the test) and its socket must not take this one's calls.
  const first = ws!
  const sock = { sent: first.sent as Msg[], receive: (m: Msg) => (first.readyState === 3 ? ws! : first).onmessage({ data: JSON.stringify(m) }) }
  let id = 0
  const call = async (tool: string, args: Msg = {}, gate: Msg = {}): Promise<Msg> => {
    const n = ++id
    sock.receive({ t: 'call', id: n, tool, args, allow: ['https://shop.example'], session: { id: 'L1', name: 'codex', color: '#3b82f6' }, ...gate })
    for (let i = 0; i < 400; i++) {
      const r = sock.sent.find((m) => m.t === 'result' && m.id === n)
      if (r) return r
      await new Promise((res) => setTimeout(res, 5))
    }
    throw new Error(`no result for ${tool}`)
  }
  const replace = async (id: number): Promise<number> => {
    const old = tabs.get(id)!
    const t = { ...old, hist: [...old.hist], id: next++ }
    tabs.delete(id)
    tabs.set(t.id, t)
    await Promise.all(onReplaced.fns.map((f) => f(t.id, id)))
    return t.id
  }
  const popup = (m: Msg): Promise<Msg> => new Promise((r) => g.chrome.runtime.onMessage.fns[0](m, { id: 'ext', url: 'chrome-extension://ext/popup.html' }, r))
  const detached = (tabId: number, reason: string): void => dbg.onDetach.fns.forEach((f) => f({ tabId }, reason))
  const fromPage = (m: Msg, sender: Msg): void => void g.chrome.runtime.onMessage.fns[0](m, { id: 'ext', ...sender }, () => {})
  const removeTab = async (id: number): Promise<void> => {
    tabs.delete(id)
    await Promise.all(onRemoved.fns.map((f) => f(id)))
  }
  return { winUpdate, sock, sockets, call, page, cdp, sent, store, popup, detached, dbg, win, tabs, capture, replace, tabHistoryRefuses, scripts, tabMessages, fromPage, removeTab }
}

beforeEach(() => vi.useRealTimers())
afterEach(() => {
  const g = globalThis as Msg
  delete g.chrome
  delete g.__sbPage
  delete g.__sbIndicator
})

describe('when another extension’s frame keeps the debugger out', () => {
  it('still navigates, reads, clicks, types, presses keys and scrolls, through page scripts', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error(REFUSED)) })
    expect(r.sock.sent[0]).toMatchObject({ t: 'hello' })
    const nav = await r.call('navigate', { url: 'https://shop.example/' })
    expect(nav).toMatchObject({ ok: true, data: { url: 'https://shop.example/', title: 'Webshop' } })
    const snap = await r.call('snapshot')
    expect(snap).toMatchObject({ ok: true, data: { tree: '- button "Add to cart" [ref_5]' } })
    expect((await r.call('text')).ok).toBe(true)
    // Reading never needed the debugger.
    expect(r.dbg.attach).not.toHaveBeenCalled()

    const click = await r.call('click', { ref: 'ref_5' })
    expect(click.ok).toBe(true)
    expect(click.data.note).toMatch(/Another extension has a frame in this page/)
    expect(r.page.domClick).toHaveBeenCalledWith('ref_5', 40, 80, 'left', false)

    const type = await r.call('type', { ref: 'ref_9', text: 'kettle', submit: true, clear: true })
    expect(type.ok).toBe(true)
    expect(r.page.domType).toHaveBeenCalledWith('ref_9', 'kettle', true)
    expect(r.page.domKey).toHaveBeenCalledWith(expect.objectContaining({ key: 'Enter' }), 0)

    expect((await r.call('press_key', { key: 'a', mods: ['ctrl'] })).ok).toBe(true)
    expect(r.page.domKey).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'a', code: 'KeyA' }), 2)

    expect((await r.call('scroll', { amount: 3 })).ok).toBe(true)
    expect(r.page.scrollBy).toHaveBeenCalledWith(null, 300)

    // Nothing went through the DevTools protocol.
    expect(r.cdp).toEqual([])
  })

  it('takes a screenshot only of a tab on screen, and says what to use instead when it is in the background', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error(REFUSED)) })
    await r.call('navigate', { url: 'https://shop.example/' })
    const hidden = await r.call('screenshot')
    expect(hidden).toMatchObject({ ok: false, error: { code: 'debugger_blocked' } })
    expect(hidden.error.message).toMatch(/switchboard_browser_snapshot/)
    expect(r.capture).not.toHaveBeenCalled()
    // Brought forward by the person, it can be pictured.
    for (const t of r.tabs.values()) t.active = true
    r.win.state = 'normal'
    const shown = await r.call('screenshot')
    expect(shown).toMatchObject({ ok: true, data: { width: 1, height: 1 } })
    expect(r.capture).toHaveBeenCalledTimes(1)
  })

  it('falls back when Chrome drops the debugger in the middle (such a frame loaded later)', async () => {
    const r = await load({
      send: async (method) => {
        if (method.startsWith('Input.')) throw new Error('Debugger is not attached to the tab with id: 100.')
        return {}
      }
    })
    await r.call('navigate', { url: 'https://shop.example/' })
    const click = await r.call('click', { ref: 'ref_5' })
    expect(click.ok).toBe(true)
    expect(r.cdp).toContain('Input.dispatchMouseEvent')
    expect(r.page.domClick).toHaveBeenCalledTimes(1)
  })

  it('still refuses other debugger errors instead of hiding them', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error('Cannot attach to this target.')) })
    await r.call('navigate', { url: 'https://shop.example/' })
    const click = await r.call('click', { ref: 'ref_5' })
    expect(click).toMatchObject({ ok: false, error: { code: 'failed' } })
    expect(click.error.message).toMatch(/Cannot attach to this target/)
    expect(r.page.domClick).not.toHaveBeenCalled()
  })
})

describe('where Chrome allows the debugger', () => {
  it('uses real input through it, with focus emulation, and no page-script events', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const click = await r.call('click', { ref: 'ref_5' })
    expect(click.ok).toBe(true)
    expect(click.data.note ?? '').not.toMatch(/page script/)
    expect(click.data.via).toBe('direct')
    expect(r.cdp).toEqual(expect.arrayContaining(['Emulation.setFocusEmulationEnabled', 'Input.dispatchMouseEvent']))
    expect(r.page.domClick).not.toHaveBeenCalled()
    await r.call('type', { ref: 'ref_9', text: 'kettle' })
    const typed = r.sent.filter((c) => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyDown').map((c) => c.params.text)
    expect(typed.join('')).toBe('kettle')
    expect(r.page.domType).not.toHaveBeenCalled()
  })
})

describe('recognising the refusal', () => {
  it('knows Chrome’s messages for it, and nothing else', () => {
    expect(debuggerBlocked(REFUSED)).toBe(true)
    expect(debuggerBlocked('Debugger is not attached to the tab with id: 12.')).toBe(true)
    expect(debuggerBlocked('Detached while handling command.')).toBe(true)
    expect(debuggerBlocked('Another debugger is already attached to the tab with id: 12.')).toBe(false)
    expect(debuggerBlocked('No tab with id: 12.')).toBe(false)
    expect(debuggerBlocked(undefined)).toBe(false)
  })
})

describe('when Chrome swaps a tab for a prerendered page (tabs.onReplaced)', () => {
  it('keeps the new tab as the line’s current tab, in its group, with the indicator, and goes back in its history', async () => {
    const r = await load({ attach: async () => Promise.reject(new Error(REFUSED)) })
    await r.call('navigate', { url: 'https://shop.example/' })
    await r.call('navigate', { url: 'https://shop.example/kettles' })
    const [old] = r.tabs.keys()
    const g = globalThis as Msg
    g.__sbIndicator.show.mockClear()
    // The click on a search result shows the prerendered page: same tab on screen, new id.
    const added = await r.replace(old)
    const tabs = await r.call('tabs')
    expect(tabs.data.tabs).toEqual([expect.objectContaining({ id: added, url: 'https://shop.example/kettles', current: true })])
    expect(r.tabs.get(added)!.groupId).toBe(7)
    expect(g.__sbIndicator.show).toHaveBeenCalledWith('codex', '#3b82f6')

    const back = await r.call('navigate', { url: 'back' })
    expect(back).toMatchObject({ ok: true, data: { url: 'https://shop.example/' } })
    // No stray tab was opened for the line.
    expect([...r.tabs.keys()]).toEqual([added])
    expect((await r.call('navigate', { url: 'forward' })).data.url).toBe('https://shop.example/kettles')
    // An agent still using the old id reaches the same tab.
    expect(await r.call('text', { tab: old })).toMatchObject({ ok: true })
    expect(r.sock.sent.filter((m) => m.t === 'result' && m.ok === false)).toEqual([])
  })

  it('leaves other people’s tabs alone', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const theirs = (await (globalThis as Msg).chrome.tabs.create({ url: 'https://news.example/', windowId: 1 })).id
    const added = await r.replace(theirs)
    const tabs = await r.call('tabs')
    expect(tabs.data.tabs.map((t: Msg) => t.id)).not.toContain(added)
  })
})

describe('back and forward', () => {
  it('ask the page’s own history: Chrome’s Back refuses, or skips pages, after page-script clicks', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    await r.call('navigate', { url: 'https://shop.example/kettles' })
    r.tabHistoryRefuses.on = true
    expect(await r.call('navigate', { url: 'back' })).toMatchObject({ ok: true, data: { url: 'https://shop.example/' } })
    expect(r.page.go).toHaveBeenCalledWith('back')
  })

  it('say so when there really is nothing there', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const fwd = await r.call('navigate', { url: 'forward' })
    expect(fwd).toMatchObject({ ok: false, error: { code: 'failed', message: 'There’s nothing to go forward to.' } })
  })
})

describe('whose tab is whose', () => {
  const g = globalThis as Msg
  const opened = async (r: Rig, p: Msg): Promise<number> => {
    const t = await g.chrome.tabs.create({ windowId: 1, ...p })
    Object.assign(r.tabs.get(t.id)!, p)
    await Promise.all(g.chrome.tabs.onCreated.fns.map((f: any) => f({ ...r.tabs.get(t.id) })))
    return t.id
  }
  const ids = async (r: Rig): Promise<number[]> => (await r.call('tabs')).data.tabs.map((t: Msg) => t.id)

  it('back from a page that opened in its own tab goes to the tab it came from', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const [first] = r.tabs.keys()
    await r.call('click', { ref: 'ref_5' })
    r.tabs.get(first!)!.hist = ['https://shop.example/']
    r.tabs.get(first!)!.at = 0
    const result = await opened(r, { url: 'https://shop.example/result', openerTabId: first })
    expect((await r.call('tabs')).data.tabs.find((t: Msg) => t.current).id).toBe(result)
    const back = await r.call('navigate', { url: 'back' })
    expect(back).toMatchObject({ ok: true, data: { tab: first, url: 'https://shop.example/' } })
    expect(back.data.note).toMatch(/own tab/)
    expect(await ids(r)).toEqual([first, result])
  })

  it('leaves a tab the person opens beside the agent’s alone', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const [mine] = r.tabs.keys()
    // Ctrl+T in the group, long after the agent did anything.
    await opened(r, { url: 'https://bank.example/', openerTabId: mine, groupId: 7 })
    expect(await ids(r)).toEqual([mine])
    await r.call('click', { ref: 'ref_5' })
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 9_000)
    await opened(r, { url: 'https://bank.example/', openerTabId: mine, groupId: 7 })
    now.mockRestore()
    expect(await ids(r)).toEqual([mine])
    // And a browser page is never the agent's, even right after a click.
    await r.call('click', { ref: 'ref_5' })
    await opened(r, { url: '', pendingUrl: 'chrome://newtab/', openerTabId: mine, groupId: 7 })
    expect(await ids(r)).toEqual([mine])
  })

  it('loads a tab again that Chrome put to sleep', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const [id] = r.tabs.keys()
    Object.assign(r.tabs.get(id!)!, { discarded: true, status: 'unloaded' })
    expect((await r.call('snapshot')).ok).toBe(true)
    expect(g.chrome.tabs.reload).toHaveBeenCalledWith(id)
  })

  it('takes its tabs back after the extension was reloaded, but not one the person put in the group', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const [mine] = r.tabs.keys()
    const theirs = (await g.chrome.tabs.create({ url: 'https://bank.example/', windowId: 1 })).id
    r.tabs.get(theirs)!.groupId = 7
    const again = await load({ after: r })
    expect(await ids(again)).toEqual([mine])
    // Taken out of the group: it's the person's now.
    again.tabs.get(mine!)!.groupId = -1
    expect(await ids(await load({ after: again }))).toEqual([])
  })
})

describe('Direct, Compatible and Automatic', () => {
  const refuse = async (): Promise<void> => Promise.reject(new Error(REFUSED))

  it('Direct does nothing on a blocked page, names the extension in the way and says how to let it in', async () => {
    const r = await load({ mode: 'direct', attach: refuse, frames: [[], [HELPER, 'ext', 'not-an-id']] })
    await r.call('navigate', { url: 'https://shop.example/' })
    for (const [tool, args] of [['click', { ref: 'ref_5' }], ['type', { ref: 'ref_9', text: 'kettle' }], ['press_key', { key: 'Enter' }], ['scroll', { amount: 3 }], ['screenshot', {}]] as const) {
      const x = await r.call(tool, args)
      expect(x, tool).toMatchObject({ ok: false, error: { code: 'direct_blocked' } })
      expect(x.error.message).toContain('“Coupon Helper” has a frame in this page')
      expect(x.error.message).toMatch(/chrome:\/\/extensions.*Site access to “On click”/)
    }
    for (const f of ['domClick', 'domType', 'domKey', 'scrollBy']) expect(r.page[f], f).not.toHaveBeenCalled()
    expect(r.capture).not.toHaveBeenCalled()
    // Reading isn't input: it still works.
    expect((await r.call('snapshot')).ok).toBe(true)
    // Switchboard's Settings and the popup hear who it was.
    const want = { site: 'https://shop.example', by: [{ id: HELPER, name: 'Coupon Helper' }] }
    expect(r.sock.sent.findLast((m) => m.t === 'mode')).toEqual({ t: 'mode', mode: 'direct', blocked: want })
    expect((await r.popup({ t: 'status' })).blocked).toEqual(want)
  })

  it('Automatic goes on with page scripts there, says so and names the extension; a page without it clears that', async () => {
    let allowed = false
    const r = await load({ attach: async () => (allowed ? undefined : refuse()), frames: [[HELPER]] })
    await r.call('navigate', { url: 'https://shop.example/' })
    const x = await r.call('click', { ref: 'ref_5' })
    expect(x).toMatchObject({ ok: true, data: { via: 'compatible' } })
    expect(x.data.note).toMatch(/“Coupon Helper” has a frame.*page script/)
    allowed = true
    expect((await r.call('click', { ref: 'ref_5' })).data.via).toBe('direct')
    expect(r.sock.sent.findLast((m) => m.t === 'mode')).toEqual({ t: 'mode', mode: 'auto', blocked: null })
  })

  it('Compatible never touches the debugger, even where Chrome allows it', async () => {
    const r = await load({ mode: 'compatible' })
    await r.call('navigate', { url: 'https://shop.example/' })
    const x = await r.call('click', { ref: 'ref_5' })
    expect(x).toMatchObject({ ok: true, data: { via: 'compatible' } })
    expect(x.data.note).toMatch(/set to Compatible/)
    const shot = await r.call('screenshot')
    expect(shot.error.message).toMatch(/Automatic or Direct/)
    expect(r.dbg.attach).not.toHaveBeenCalled()
  })

  it('switching to Compatible lets go of the debugger at once; the hub can switch it too, and junk changes nothing', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    await r.call('click', { ref: 'ref_5' })
    expect(r.dbg.detach).not.toHaveBeenCalled()
    expect(await r.popup({ t: 'setMode', mode: 'compatible' })).toEqual({ ok: true })
    expect(r.dbg.detach).toHaveBeenCalledTimes(1)
    r.sock.receive({ t: 'setMode', mode: 'direct' })
    await vi.waitFor(() => expect(r.store.mode).toBe('direct'))
    expect(await r.popup({ t: 'setMode', mode: 'sneaky' })).toEqual({ ok: false })
    expect(r.store.mode).toBe('direct')
  })

  it('does not let a web page change the mode', async () => {
    const r = await load()
    const g = globalThis as Msg
    g.chrome.runtime.onMessage.fns[0]({ t: 'setMode', mode: 'compatible' }, { id: 'ext', url: 'https://shop.example/', tab: { id: 100 } }, () => {})
    await new Promise((res) => setTimeout(res, 20))
    expect(r.store.mode).toBeUndefined()
  })

  it('never does an action twice when Chrome drops the debugger after the press', async () => {
    const r = await load({
      send: async (_m, p) => {
        if (p?.type === 'mouseReleased') throw new Error('Detached while handling command.')
        return {}
      }
    })
    await r.call('navigate', { url: 'https://shop.example/' })
    const x = await r.call('click', { ref: 'ref_5' })
    expect(x).toMatchObject({ ok: true, data: { via: 'direct' } })
    expect(x.data.note).toMatch(/snapshot/)
    expect(r.sent.filter((c) => c.params?.type === 'mousePressed')).toHaveLength(1)
    expect(r.page.domClick).not.toHaveBeenCalled()
  })

  it('Stop in the middle of a Direct action ends it, without page scripts taking over', async () => {
    let r!: Rig
    r = await load({
      send: async (_m, p) => {
        if (p?.type === 'keyDown' && p.text === 't') {
          r.detached(100, 'canceled_by_user')
          throw new Error('Detached while handling command.')
        }
        return {}
      }
    })
    await r.call('navigate', { url: 'https://shop.example/' })
    expect(await r.call('type', { ref: 'ref_9', text: 'kettle' })).toMatchObject({ ok: false, error: { code: 'stopped_by_user' } })
    expect(r.page.domType).not.toHaveBeenCalled()
  })

  it('makes a minimized page draw for a picture and a wheel turn, and stops that afterwards', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    for (const [tool, what] of [['screenshot', 'Page.captureScreenshot'], ['scroll', 'Input.dispatchMouseEvent']] as const) {
      r.cdp.length = 0
      expect((await r.call(tool)).ok, tool).toBe(true)
      const at = (m: string): number => r.cdp.lastIndexOf(m)
      expect(r.cdp.indexOf('Page.startScreencast')).toBeGreaterThanOrEqual(0)
      expect(at(what)).toBeGreaterThan(at('Page.startScreencast'))
      expect(at('Page.stopScreencast')).toBeGreaterThan(at(what))
    }
  })

  it('empties a field when asked to clear it with nothing to type', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    await r.call('type', { ref: 'ref_9', text: '', clear: true })
    expect(r.sent.filter((c) => c.method === 'Input.dispatchKeyEvent').map((c) => c.params.key)).toEqual(['Delete', 'Delete'])
  })

  it('throws a visible-tab picture away when the person switched tabs while it was taken', async () => {
    const r = await load({ mode: 'compatible' })
    await r.call('navigate', { url: 'https://shop.example/' })
    const [mine] = r.tabs.values()
    mine!.active = true
    r.win.state = 'normal'
    r.capture.mockImplementationOnce(async () => {
      mine!.active = false
      return `data:image/png;base64,${PNG}`
    })
    expect(await r.call('screenshot')).toMatchObject({ ok: false, error: { code: 'debugger_blocked' } })
  })

  it('asks Chrome only for an extension’s name (and how it was installed itself), and never changes one', async () => {
    const fs = await import('node:fs')
    const dir = new URL('../resources/browser-extension/', import.meta.url)
    const code = ['background.js', 'popup.js', 'lib/blockers.js', 'lib/mode.js', 'lib/input.js'].map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join('\n')
    // getSelf: whether it was loaded from a folder, before it loads that folder again (updating itself).
    expect([...code.matchAll(/management\.(\w+)/g)].map((m) => m[1])).toEqual(['getSelf', 'get'])
  })
})

describe('the always-ask list on this side', () => {
  const gate = { allow: ['https://shop.example'], guard: { rules: ['*/login'], sites: [], pages: [] } }
  it('does nothing on a listed page until the person said yes to it, and names the rule', async () => {
    const r = await load()
    expect(r.sock.sent[0]).toMatchObject({ t: 'hello', can: ['guard', 'profiles', 'passkeys', 'forms', 'update'] })
    expect((await r.call('navigate', { url: 'https://shop.example/' }, gate)).ok).toBe(true)
    const [tab] = [...r.tabs.values()].filter((t) => t.url === 'https://shop.example/')
    tab!.url = 'https://shop.example/login'
    r.cdp.length = 0
    for (const [tool, args] of [['snapshot', {}], ['text', {}], ['click', { ref: 'ref_1' }], ['type', { ref: 'ref_1', text: 'x' }], ['screenshot', {}], ['navigate', { url: 'https://shop.example/login' }], ['tabs', { action: 'new', url: 'https://shop.example/login' }]] as const) {
      expect((await r.call(tool, args, gate)).error, tool).toMatchObject({ code: 'site_not_allowed', origin: 'https://shop.example', rule: '*/login' })
    }
    expect(r.cdp).toEqual([])
    expect((await r.call('press_key', { key: 'Tab' }, { ...gate, guard: { ...gate.guard, pages: ['https://shop.example */login'] } })).ok).toBe(true)
  })
  it('lets the popup go back to asking, never the other way, and a web page neither', async () => {
    const r = await load()
    r.sock.receive({ t: 'sites', sites: 'all' })
    await new Promise((res) => setTimeout(res, 10))
    expect(await r.popup({ t: 'status' })).toMatchObject({ sites: 'all' })
    const g = globalThis as Msg
    g.chrome.runtime.onMessage.fns[0]({ t: 'askAgain' }, { id: 'ext', url: 'https://shop.example/', tab: { id: 100 } }, () => {})
    expect(r.sock.sent.filter((m) => m.t === 'sites')).toEqual([])
    await r.popup({ t: 'askAgain' })
    expect(r.sock.sent.filter((m) => m.t === 'sites')).toEqual([{ t: 'sites', sites: 'ask' }])
  })
})

describe('pairing once (it lasts across Chrome restarts and other hubs)', () => {
  const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
  const recv = (s: Msg, m: Msg) => s.onmessage({ data: JSON.stringify(m) })

  it('opens a single connection when Chrome starts the profile, however many start events arrive at once', async () => {
    const r = await load({ startup: true })
    await tick()
    expect(r.sockets.filter((s) => s.readyState !== 3)).toHaveLength(1)
  })

  it('answers each challenge on the socket it came on, so a second socket never fails the first one’s proof', async () => {
    const r = await load({ startup: true })
    await tick()
    for (const [i, s] of r.sockets.entries()) recv(s, { t: 'challenge', nonce: `n${i}`, id: 'b1' })
    await tick()
    for (const [i, s] of r.sockets.entries()) {
      const auths = s.sent.filter((m: Msg) => m.t === 'auth')
      if (s.readyState === 3) continue
      expect(auths).toHaveLength(1)
      const { macFor } = await import('../resources/browser-extension/lib/proto.js')
      expect(auths[0].mac).toBe(await macFor('tok', `n${i}`))
    }
  })

  it('keeps its pairing when a hub that doesn’t know it answers (a test hub on the port, another Switchboard)', async () => {
    const r = await load()
    r.sock.receive({ t: 'unpaired', pairing: false })
    await tick()
    r.sockets.at(-1)!.close(4401)
    await tick()
    // The pairing of an older version moved into the list, and is still there.
    expect(r.store.pairings).toEqual([{ id: 'b1', token: 'tok' }])
    expect(r.store.token).toBeUndefined()
  })

  it('forgets only the pairing Switchboard revoked, and keeps pairings with other hubs', async () => {
    const r = await load({ store: { pairings: [{ id: 'b1', token: 'tok' }, { id: 'b2', token: 'tok2' }] } })
    const s = r.sockets.at(-1)!
    expect(s.sent[0]).toMatchObject({ t: 'hello', ids: ['b1', 'b2'] })
    recv(s, { t: 'challenge', nonce: 'n', id: 'b2' })
    await tick()
    recv(s, { t: 'revoked', id: 'b2' })
    await tick()
    expect(r.store.pairings).toEqual([{ id: 'b1', token: 'tok' }])
  })

  it('tells Switchboard which profile and account it is, from Chrome, and a stable id of its own', async () => {
    const r = await load({ account: { email: 'work@example.com', id: '1234' } })
    const hello = r.sockets.at(-1)!.sent[0]
    expect(hello).toMatchObject({ t: 'hello', account: { email: 'work@example.com', id: '1234' } })
    expect(hello.install).toMatch(/^[A-Za-z0-9_-]{16,}$/)
    expect(r.store.install).toBe(hello.install)
  })

  it('pairs with the code and keeps the new pairing next to the old ones', async () => {
    const r = await load({ store: { pairings: [{ id: 'old', token: 't0' }] } })
    r.sock.receive({ t: 'unpaired', pairing: true })
    await tick()
    expect(await r.popup({ t: 'pair', code: '123456' })).toEqual({ ok: true })
    expect(r.sockets.at(-1)!.sent.at(-1)).toMatchObject({ t: 'pair', code: '123456' })
    r.sock.receive({ t: 'paired', id: 'new', token: 't1' })
    await tick()
    expect(r.store.pairings).toEqual([{ id: 'new', token: 't1' }, { id: 'old', token: 't0' }])
  })

  it('the popup shows the profile, account and machine Switchboard knows it as, paired and connected', async () => {
    const r = await load()
    r.sock.receive({ t: 'ready', name: 'work', profile: { name: 'work', email: 'work@example.com', dir: 'Profile 16' }, machine: 'desktop' })
    await tick()
    expect(await r.popup({ t: 'status' })).toMatchObject({ state: 'ready', paired: true, connected: true, profile: { name: 'work', email: 'work@example.com', dir: 'Profile 16' }, machine: 'desktop' })
  })

  it('unpairs from the popup: Switchboard is told, and this side forgets it', async () => {
    const r = await load()
    const s = r.sockets.at(-1)!
    recv(s, { t: 'challenge', nonce: 'n', id: 'b1' })
    await tick()
    r.sock.receive({ t: 'ready', name: 'x' })
    await tick()
    expect(await r.popup({ t: 'unpair' })).toEqual({ ok: true })
    expect(s.sent.at(-1)).toEqual({ t: 'unpair' })
    expect(r.store.pairings).toEqual([])
  })

  it('moves windows of a profile Switchboard just opened onto the main screen, and leaves ones already there', async () => {
    const r = await load({
      windows: [
        { id: 1, left: -3800, top: 100, width: 1600, height: 900, state: 'maximized' },
        { id: 2, left: 100, top: 100, width: 1200, height: 800, state: 'normal' }
      ]
    })
    r.sock.receive({ t: 'ready', name: 'x', place: true })
    await tick()
    expect(r.winUpdate).toHaveBeenCalledWith(1, { left: 32, top: 32, width: 1600, height: 900 })
    expect(r.winUpdate).toHaveBeenLastCalledWith(1, { state: 'maximized' })
    expect(r.winUpdate.mock.calls.some((c) => c[0] === 2)).toBe(false)
  })

  it('does not move windows when Switchboard did not open the profile', async () => {
    const r = await load({ windows: [{ id: 1, left: -3800, top: 100, width: 1600, height: 900, state: 'normal' }] })
    r.sock.receive({ t: 'ready', name: 'x' })
    await tick()
    expect(r.winUpdate).not.toHaveBeenCalled()
  })
})

describe('diagnostics', () => {
  it('keeps the last 200 connection events in memory, with codes and timings, never a token or an account', async () => {
    const r = await load({ account: { email: 'work@example.com', id: '1234' } })
    r.sock.receive({ t: 'challenge', nonce: 'n', id: 'b1' })
    await new Promise((res) => setTimeout(res, 30))
    r.sock.receive({ t: 'ready', name: 'work', profile: { name: 'work', email: 'work@example.com', dir: 'Profile 16' } })
    for (let i = 0; i < 250; i++) r.sock.receive({ t: 'unpaired', pairing: false })
    await new Promise((res) => setTimeout(res, 30))
    const d = await r.popup({ t: 'diagnostics' })
    expect(d).toMatchObject({ state: 'unpaired', pairings: 1, port: 47317, profileKnown: true })
    expect(d.events).toHaveLength(200)
    const text = JSON.stringify(d)
    expect(text).not.toMatch(/tok|work@example\.com|1234/)
  })

  it('stays capped at 200 events through a burst of 10 000 messages', async () => {
    const r = await load()
    const t0 = performance.now()
    for (let i = 0; i < 10_000; i++) r.sock.receive({ t: 'unpaired', pairing: false })
    await new Promise((res) => setTimeout(res, 0))
    expect(performance.now() - t0).toBeLessThan(2000)
    expect((await r.popup({ t: 'diagnostics' })).events).toHaveLength(200)
  })
})

describe('passkey prompts', () => {
  const until = async (f: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5))
  }
  const lists = (r: Rig): Msg[][] => r.sock.sent.filter((m) => m.t === 'passkeys').map((m) => m.list)
  const PAGE = { tab: { id: 12, url: 'https://portal.example/login' }, frameId: 0, origin: 'https://portal.example', url: 'https://portal.example/login' }

  it('tells Switchboard it can watch for them', async () => {
    const r = await load()
    expect(r.sock.sent[0].can).toContain('passkeys')
  })

  it('watches every tab only while Switchboard asks (the screen is shared), including pages already open', async () => {
    const r = await load()
    r.tabs.set(12, { id: 12, url: 'https://portal.example/', windowId: 1, groupId: -1, hist: [], at: 0 })
    r.tabs.set(13, { id: 13, url: 'chrome://settings', windowId: 1, groupId: -1, hist: [], at: 0 })
    r.sock.receive({ t: 'ready', name: 'Chrome' })
    await new Promise((res) => setTimeout(res, 30))
    expect(r.scripts.registered.size).toBe(0)
    r.sock.receive({ t: 'watchPasskeys', on: true })
    await until(() => r.scripts.registered.size === 2)
    const [main, relay] = [r.scripts.registered.get('sb-passkey-main')!, r.scripts.registered.get('sb-passkey-relay')!]
    expect(main).toMatchObject({ js: ['passkey-main.js'], world: 'MAIN', allFrames: true, runAt: 'document_start', persistAcrossSessions: false })
    expect(relay).toMatchObject({ js: ['passkey-relay.js'], world: 'ISOLATED' })
    await until(() => r.scripts.injected.length === 2)
    expect(r.scripts.injected.map((x) => [x.target.tabId, x.files[0], x.world])).toEqual([
      [12, 'passkey-main.js', 'MAIN'],
      [12, 'passkey-relay.js', 'ISOLATED']
    ])
    r.sock.receive({ t: 'watchPasskeys', on: false })
    await until(() => r.scripts.registered.size === 0)
    expect(r.scripts.registered.size).toBe(0)
  })

  it('a new connection doesn’t keep watching unless Switchboard asks again', async () => {
    const r = await load()
    r.sock.receive({ t: 'watchPasskeys', on: true })
    await until(() => r.scripts.registered.size === 2)
    r.sock.receive({ t: 'ready', name: 'Chrome' })
    await until(() => r.scripts.registered.size === 0)
    expect(r.scripts.registered.size).toBe(0)
  })

  it('reports the pages waiting on one, with their site from Chrome, and cancels in the right frame', async () => {
    const r = await load()
    r.fromPage({ t: 'passkey', state: 'open', id: 'a1', kind: 'get' }, { ...PAGE, frameId: 3, origin: 'https://login.example' })
    await until(() => lists(r).length === 1)
    expect(lists(r)[0]).toEqual([{ id: '12-3-a1', tab: 12, site: 'https://login.example', kind: 'get', at: expect.any(Number) }])
    r.sock.receive({ t: 'cancelPasskey', id: '12-3-a1' })
    await until(() => r.tabMessages.mock.calls.length === 1)
    expect(r.tabMessages).toHaveBeenCalledWith(12, { t: 'passkeyCancel', id: 'a1' }, { frameId: 3 })
    r.fromPage({ t: 'passkey', state: 'closed', id: 'a1' }, { ...PAGE, frameId: 3 })
    await until(() => lists(r).length === 2)
    expect(lists(r)[1]).toEqual([])
  })

  it('names the line whose tab it is, and forgets a tab that closed', async () => {
    const r = await load()
    const nav = await r.call('navigate', { url: 'https://shop.example/' })
    const tab = nav.data.tabId ?? [...r.tabs.keys()].at(-1)
    r.fromPage({ t: 'passkey', state: 'open', id: 'b2', kind: 'create' }, { tab: { id: tab, url: 'https://shop.example/' }, frameId: 0, origin: 'https://shop.example' })
    await until(() => lists(r).length === 1)
    expect(lists(r)[0]![0]).toMatchObject({ tab, kind: 'create', session: 'L1' })
    await r.removeTab(tab)
    await until(() => lists(r).length === 2)
    expect(lists(r)[1]).toEqual([])
  })

  it('takes nothing from a page that isn’t a web page, or floods', async () => {
    const r = await load()
    r.fromPage({ t: 'passkey', state: 'open', id: 'x' }, { ...PAGE, origin: 'chrome-extension://other', url: 'chrome-extension://other/x.html', tab: { id: 12, url: 'chrome://x' } })
    r.fromPage({ t: 'passkey', state: 'open', id: 'BAD ID' }, PAGE)
    for (let i = 0; i < 9; i++) r.fromPage({ t: 'passkey', state: 'open', id: `f${i}` }, PAGE)
    await new Promise((res) => setTimeout(res, 80))
    expect(lists(r).at(-1)).toHaveLength(4)
  })
})

describe('form tools', () => {
  const FILE = [{ name: 'cv.pdf', type: 'application/pdf', data: 'JVBERi0=' }]

  it('takes “Control+a”, “Ctrl+A” and “Shift+Tab” as one string, as real keys with their modifiers', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    for (const [key, want] of [['Control+a', { key: 'a', modifiers: 2 }], ['Ctrl+A', { key: 'a', modifiers: 2 }], ['Shift+Tab', { key: 'Tab', modifiers: 8 }]] as const) {
      r.sent.length = 0
      const x = await r.call('press_key', { key })
      expect(x, key).toMatchObject({ ok: true, data: { via: 'direct' } })
      expect(r.sent.find((c) => c.method === 'Input.dispatchKeyEvent')?.params, key).toMatchObject(want)
    }
    expect((await r.call('press_key', { key: 'Hyper+a' })).error.message).toMatch(/isn’t a modifier key/)
  })

  it('chooses in a list, and hands back the options (for the hub to fence) when none matches', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    const x = await r.call('select', { ref: 'ref_4', label: 'Blue' })
    expect(x).toMatchObject({ ok: true, data: { done: 'Chose “Blue” in ref_4.' } })
    expect(r.page.choose).toHaveBeenCalledWith('ref_4', { label: 'Blue' })
    r.page.choose.mockReturnValueOnce({ ok: false, code: 'no_option', want: 'Teal', count: 2, options: [{ label: 'Blue', value: 'b', disabled: false }, { label: 'Red', value: 'Red', disabled: true }] })
    const miss = await r.call('select', { ref: 'ref_4', label: 'Teal' })
    expect(miss).toMatchObject({ ok: true, data: { missing: true, want: 'Teal', count: 2, options: '“Blue” (value b), “Red” (disabled)' } })
  })

  it('puts files in the input a ref stands for, and says when the page accepts other kinds', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    r.page.setFiles.mockReturnValueOnce({ ok: true, input: 'Resume', ref: 'ref_9', names: ['cv.pdf'], odd: ['cv.pdf'], accept: '.docx' })
    const x = await r.call('upload', { ref: 'ref_9', files: FILE })
    expect(x).toMatchObject({ ok: true, data: { done: 'Put cv.pdf in ref_9 (Resume); it holds cv.pdf now.' } })
    expect(x.data.note).toMatch(/accepts \.docx/)
    expect(r.page.setFiles).toHaveBeenCalledWith('ref_9', null, FILE)
  })

  it('catches the file chooser a button opens, fills the input it was for, and lets the chooser go again', async () => {
    let rig: Rig | undefined
    const r = await load({
      send: async (method, params) => {
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
          const tabId = [...rig!.tabs.keys()].at(-1)
          setTimeout(() => rig!.dbg.onEvent.fns.forEach((f) => f({ tabId }, 'Page.fileChooserOpened', { backendNodeId: 42, mode: 'selectSingle' })), 5)
        }
        if (method === 'DOM.resolveNode') return { object: { objectId: 'node-42' } }
        if (method === 'Runtime.callFunctionOn') return { result: { value: ['cv.pdf'] } }
        return {}
      }
    })
    rig = r
    await r.call('navigate', { url: 'https://shop.example/' })
    r.page.setFiles.mockReturnValueOnce({ ok: false, code: 'no_file_input', role: 'button' })
    const x = await r.call('upload', { ref: 'ref_7', files: FILE })
    expect(x).toMatchObject({ ok: true, data: { via: 'direct', done: 'Clicked ref_7, caught the file chooser it opened, and put cv.pdf in it; it holds cv.pdf now.' } })
    const order = r.sent.map((c) => `${c.method}${c.method === 'Page.setInterceptFileChooserDialog' ? `:${c.params.enabled}` : ''}`).filter((m) => /Intercept|resolveNode|callFunctionOn|mouseReleased/.test(m) || m === 'Input.dispatchMouseEvent')
    expect(order[0]).toBe('Page.setInterceptFileChooserDialog:true')
    expect(order.at(-1)).toBe('Page.setInterceptFileChooserDialog:false')
    expect(r.sent.find((c) => c.method === 'DOM.resolveNode')?.params).toEqual({ backendNodeId: 42 })
    expect(r.sent.find((c) => c.method === 'Runtime.callFunctionOn')?.params).toMatchObject({ objectId: 'node-42', arguments: [{ value: FILE }] })
  })

  it('without real input, it says the chooser can’t be caught, and clicks nothing', async () => {
    const r = await load({ mode: 'compatible' })
    await r.call('navigate', { url: 'https://shop.example/' })
    r.page.setFiles.mockReturnValueOnce({ ok: false, code: 'no_file_input', role: 'button' })
    const x = await r.call('upload', { ref: 'ref_7', files: FILE })
    expect(x).toMatchObject({ ok: false, error: { code: 'no_file_input' } })
    expect(x.error.message).toMatch(/Compatible/)
    expect(r.page.domClick).not.toHaveBeenCalled()
    expect(r.cdp).not.toContain('Page.setInterceptFileChooserDialog')
  })

  it('scrolls a ref into view when no amount is given, and scrolls the box the page says, at its middle', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    expect(await r.call('scroll', { ref: 'ref_5' })).toMatchObject({ ok: true, data: { done: 'Scrolled ref_5 (button “Add to cart”) into view.' } })
    r.page.scrollInfo.mockReturnValue({ ok: true, y: 0, height: 900, view: 400, canScroll: true, x: 300, at: 250, what: 'the dialog' })
    const x = await r.call('scroll', { amount: 2 })
    expect(x.data.done).toMatch(/^Scrolled the dialog down/)
    expect(r.sent.find((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mouseWheel')?.params).toMatchObject({ x: 300, y: 250 })
  })
})

describe('updating itself', () => {
  const reloads = (r: Rig): number => ((globalThis as Msg).chrome.runtime.reload as ReturnType<typeof vi.fn>).mock.calls.length
  const ready = (r: Rig, latest?: string): void => r.sock.receive({ t: 'ready', name: 'x', ...(latest ? { latest } : {}) })

  it('loads its folder again when Switchboard says a newer version is there, once per version', async () => {
    const r = await load()
    ready(r, '0.1.0')
    await new Promise((res) => setTimeout(res, 30))
    expect(reloads(r)).toBe(0)
    ready(r, '0.2.0')
    await new Promise((res) => setTimeout(res, 30))
    expect(reloads(r)).toBe(1)
    expect(r.store.reloadedFor).toBe('0.2.0')
    // Still old after that reload (a folder Switchboard didn't update): no second try, no loop.
    ready(r, '0.2.0')
    await new Promise((res) => setTimeout(res, 30))
    expect(reloads(r)).toBe(1)
    expect(r.sock.sent[0]).toMatchObject({ can: expect.arrayContaining(['update']) })
  })

  it('waits while an agent drives a tab, and goes in once it lets go', async () => {
    const r = await load()
    await r.call('navigate', { url: 'https://shop.example/' })
    ready(r, '0.2.0')
    await new Promise((res) => setTimeout(res, 30))
    expect(reloads(r)).toBe(0)
    r.sock.receive({ t: 'end', session: 'L1' })
    for (let i = 0; i < 40 && !reloads(r); i++) await new Promise((res) => setTimeout(res, 10))
    expect(reloads(r)).toBe(1)
  })

  it('leaves a store install to the store', async () => {
    const r = await load({ installType: 'normal' })
    ready(r, '9.0.0')
    await new Promise((res) => setTimeout(res, 30))
    expect(reloads(r)).toBe(0)
  })
})
