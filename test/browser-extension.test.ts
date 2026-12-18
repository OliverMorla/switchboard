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
  dbg: { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn>; sendCommand: ReturnType<typeof vi.fn> }
  win: { state: string }
  tabs: Map<number, Msg>
  capture: ReturnType<typeof vi.fn>
  /** Chrome swaps tab `id` for a new one showing the same page, history and all (a prerender activating). */
  replace(id: number): Promise<number>
  /** Chrome's tabs.goBack and goForward refuse even though the page has history. */
  tabHistoryRefuses: { on: boolean }
}

async function load(o: { attach?: () => Promise<void>; send?: (method: string, params: Msg) => Promise<unknown>; mode?: string; frames?: string[][]; after?: Rig } = {}): Promise<Rig> {
  vi.resetModules()
  const store: Msg = { port: 47317, browserId: 'b1', token: 'tok', ...(o.mode ? { mode: o.mode } : {}), ...o.after?.store }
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
    onDetach: ev()
  }
  const capture = vi.fn(async () => `data:image/png;base64,${PNG}`)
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
  const g = globalThis as Msg
  g.chrome = {
    runtime: { id: 'ext', getManifest: () => ({ version: '0.1.0' }), getURL: (p = '') => `chrome-extension://ext/${p}`, onMessage: ev(), onStartup: ev(), onInstalled: ev(), sendMessage: vi.fn() },
    storage: {
      local: { get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])), set: async (v: Msg) => Object.assign(store, v), remove: async () => {} },
      session: { get: async () => ({ ...sessionStore }), set: async (v: Msg) => Object.assign(sessionStore, v) }
    },
    alarms: { create: () => {}, onAlarm: ev() },
    action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    commands: { onCommand: ev() },
    windows: { get: async (id: number) => ({ id, state: win.state, incognito: false }), getLastFocused: async () => ({ id: 1, incognito: false }), create: async () => ({ id: 1 }), update: async () => {} },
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
      onUpdated: ev(),
      onRemoved: ev(),
      onCreated: ev(),
      onReplaced
    },
    tabGroups: { get: async (id: number) => (id === 7 ? { id: 7, windowId: 1, title: '@codex' } : Promise.reject(new Error('No group'))), update: async () => {} },
    scripting: { executeScript: async (p: Msg) => (p.files ? [{}] : p.target.allFrames ? (o.frames ?? [[]]).map((result) => ({ result })) : [{ result: await p.func(...(p.args ?? [])) }]) },
    management: { get: async (id: string) => (id === HELPER ? { id, name: 'Coupon Helper' } : Promise.reject(new Error('No such extension'))) },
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
    scrollInfo: vi.fn(() => ({ y: 0, height: 2000, canScroll: true })),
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
  g.WebSocket = class {
    static CONNECTING = 0
    static OPEN = 1
    readyState = 0
    sent: Msg[] = []
    onopen?: () => void
    onmessage?: (e: { data: string }) => void
    onclose?: (e: { code: number }) => void
    constructor() {
      ws = this as unknown as Msg
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()
      }, 0)
    }
    send(s: string): void {
      this.sent.push(JSON.parse(s))
    }
    close(): void {}
  }
  await import('../resources/browser-extension/background.js')
  for (let i = 0; i < 100 && !ws?.sent.length; i++) await new Promise((r) => setTimeout(r, 5))
  const sock = { sent: ws!.sent as Msg[], receive: (m: Msg) => ws!.onmessage({ data: JSON.stringify(m) }) }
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
  return { sock, call, page, cdp, sent, store, popup, detached, dbg, win, tabs, capture, replace, tabHistoryRefuses }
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

  it('asks Chrome only for an extension’s name, and never changes one', async () => {
    const fs = await import('node:fs')
    const dir = new URL('../resources/browser-extension/', import.meta.url)
    const code = ['background.js', 'popup.js', 'lib/blockers.js', 'lib/mode.js', 'lib/input.js'].map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join('\n')
    expect([...code.matchAll(/management\.(\w+)/g)].map((m) => m[1])).toEqual(['get'])
  })
})

describe('the always-ask list on this side', () => {
  const gate = { allow: ['https://shop.example'], guard: { rules: ['*/login'], sites: [], pages: [] } }
  it('does nothing on a listed page until the person said yes to it, and names the rule', async () => {
    const r = await load()
    expect(r.sock.sent[0]).toMatchObject({ t: 'hello', can: ['guard'] })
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
