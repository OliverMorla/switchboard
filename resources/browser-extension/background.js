// Switchboard Browser Bridge: the service worker. It dials out to the Switchboard hub on this
// computer (no port of its own), proves its pairing, and runs agents' tool calls in their own tab
// groups through the Chrome DevTools Protocol, so it works with Chrome minimized or in the background.
// The hub decides which sites a line may use; this side checks the tab's site again before acting.

import { PROTOCOL, macFor, originOf, blockedReason, keyEvent, modifierBits, groupColor, debuggerBlocked } from './lib/proto.js'

const DEFAULT_PORT = 47317
/** The debugger (and Chrome's "is debugging this browser" bar) goes away after this long without a call. */
const IDLE_MS = 60_000
const CDP_MS = 15_000
const LOAD_MS = 30_000

const status = { state: 'connecting', error: '', name: '' }
let ws = null
let retry = 0
let retryTimer = null
let heartbeat = null

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function settings() {
  const s = await chrome.storage.local.get(['port', 'enabled', 'browserId', 'token'])
  return { port: Number(s.port) || DEFAULT_PORT, enabled: s.enabled !== false, browserId: s.browserId, token: s.token }
}

// ── Sessions: one per Switchboard line, each with its own tab group ──────────

/** id → { id, name, color, groupId, windowId, tabs: number[], current } — kept in session storage across worker restarts. */
let sessions = null
async function loadSessions() {
  if (!sessions) {
    const { sessions: s = {} } = await chrome.storage.session.get('sessions')
    sessions = new Map(Object.entries(s))
  }
  return sessions
}
const saveSessions = () => chrome.storage.session.set({ sessions: Object.fromEntries(sessions ?? []) })

function upsertSession(info) {
  let s = sessions.get(info.id)
  if (!s) sessions.set(info.id, (s = { id: info.id, tabs: [] }))
  s.name = String(info.name ?? 'agent').slice(0, 40)
  s.color = typeof info.color === 'string' ? info.color : ''
  return s
}

/** tabId → { session, timer, cdp } while an agent uses the tab; `cdp`: the debugger is attached to it. */
const attached = new Map()

/** Said with any result done through page scripts, so the agent knows what the site saw. */
const SCRIPT_NOTE = 'Another extension has a frame in this page, so Chrome doesn’t let Switchboard use the debugger here; this ran as a page script, which the site sees as script events rather than a person’s.'

class Refusal extends Error {
  constructor(code, message, origin) {
    super(message ?? code)
    this.code = code
    this.origin = origin
  }
}

// ── Connection to the hub ───────────────────────────────────────────────────

function send(m) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m))
}

function setStatus(state, error = '') {
  status.state = state
  status.error = error
  void badge()
}

async function badge() {
  const driving = new Set([...attached.values()].map((a) => a.session)).size
  await chrome.action.setBadgeBackgroundColor({ color: '#c2410c' })
  await chrome.action.setBadgeText({ text: driving ? String(driving) : status.state === 'ready' ? '' : '!' })
  await chrome.action.setTitle({ title: driving ? `Switchboard: ${driving} agent${driving === 1 ? '' : 's'} driving` : status.state === 'ready' ? 'Switchboard: connected' : 'Switchboard: not connected' })
}

function later() {
  clearTimeout(retryTimer)
  const wait = [1, 2, 5, 10, 20, 30][Math.min(retry++, 5)] * 1000
  retryTimer = setTimeout(() => void connect(), wait)
}

async function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return
  clearTimeout(retryTimer)
  const s = await settings()
  if (status.state !== 'unpaired') setStatus('connecting', status.error)
  let sock
  try {
    sock = new WebSocket(`ws://127.0.0.1:${s.port}/browser`)
  } catch {
    setStatus('offline', 'Can’t reach Switchboard on this computer.')
    return later()
  }
  ws = sock
  sock.onopen = () => {
    retry = 0
    sock.send(JSON.stringify({ t: 'hello', v: PROTOCOL, id: s.browserId, ext: chrome.runtime.getManifest().version }))
    clearInterval(heartbeat)
    heartbeat = setInterval(() => send({ t: 'ping' }), 20_000)
  }
  sock.onmessage = (e) => {
    let m
    try {
      m = JSON.parse(e.data)
    } catch {
      return
    }
    void onHub(m)
  }
  sock.onclose = (e) => {
    if (ws === sock) ws = null
    clearInterval(heartbeat)
    if (e.code === 4401) {
      // The hub forgot this browser, or the pairing didn't check out: pair again.
      void chrome.storage.local.remove(['browserId', 'token'])
      setStatus('unpaired', 'Switchboard doesn’t know this browser any more. Pair it again.')
    } else if (e.code === 4426) setStatus('offline', 'Switchboard and this extension are different versions. Update both.')
    else if (status.state !== 'unpaired') setStatus('offline', 'Switchboard isn’t running on this computer, or uses another port.')
    later()
  }
}

async function onHub(m) {
  switch (m.t) {
    case 'challenge': {
      const s = await settings()
      if (!s.token) return setStatus('unpaired')
      return send({ t: 'auth', mac: await macFor(s.token, String(m.nonce)) })
    }
    case 'ready':
      status.name = m.name ?? ''
      return setStatus('ready')
    case 'unpaired': {
      const s = await settings()
      if (s.browserId) await chrome.storage.local.remove(['browserId', 'token'])
      return setStatus('unpaired', status.state === 'unpaired' ? status.error : '')
    }
    case 'paired':
      await chrome.storage.local.set({ browserId: m.id, token: m.token })
      return
    case 'pairFailed':
      return setStatus('unpaired', String(m.message ?? 'Pairing didn’t work.'))
    case 'error':
      status.error = String(m.message ?? '')
      return
    case 'call': {
      const r = await handleCall(m)
      return send({ t: 'result', id: m.id, ...r })
    }
    case 'end':
      return endSession(String(m.session))
    case 'stopAll':
      return stopAll('hub')
  }
}

// ── Tool calls ──────────────────────────────────────────────────────────────

const ok = (data) => ({ ok: true, data })
const err = (code, message, origin) => ({ ok: false, error: { code, message, origin } })

async function handleCall(m) {
  const s = await settings()
  if (!s.enabled) return err('disabled_in_browser')
  await loadSessions()
  const sess = upsertSession(m.session ?? {})
  const a = m.args ?? {}
  const allow = new Set(Array.isArray(m.allow) ? m.allow : [])
  try {
    const r = await run(m.tool, sess, a, allow)
    // Which site it happened on, for Switchboard's audit log.
    if (!r.data.url && sess.current !== undefined) r.data.url = await chrome.tabs.get(sess.current).then((t) => t.url, () => undefined)
    return r
  } catch (e) {
    if (e instanceof Refusal) return err(e.code, e.code === e.message ? undefined : e.message, e.origin)
    return err('failed', String(e?.message ?? e).slice(0, 300))
  } finally {
    await saveSessions()
    void badge()
  }
}

async function run(tool, sess, a, allow) {
  switch (tool) {
    case 'tabs':
      return tabsTool(sess, a, allow)
    case 'navigate':
      return navigate(sess, a, allow)
  }
  const tab = await currentTab(sess, a.tab)
  checkSite(tab, allow)
  touch(tab.id, sess)
  await showIndicator(tab.id, sess)
  const started = Date.now()
  /** The debugger way when Chrome allows it on this tab, else the page-script way. */
  const either = async (viaCdp, viaPage) => {
    if (await tryAttach(tab.id, sess)) {
      try {
        return await viaCdp()
      } catch (e) {
        if (!debuggerBlocked(e?.message)) throw e
      }
    }
    // Stopped while this call ran (the debugging bar closed counts): don't carry on another way.
    if ((sess.stoppedAt ?? 0) >= started) throw new Refusal('stopped_by_user')
    const r = await viaPage()
    r.data.note = [r.data.note, SCRIPT_NOTE].filter(Boolean).join(' ')
    return r
  }
  switch (tool) {
    case 'snapshot': {
      const r = await page(tab.id, 'snapshot', [{ all: a.all !== false, max: a.max ?? 800 }])
      return ok({ url: tab.url, title: tab.title, tree: r.tree, truncated: r.truncated, count: r.count })
    }
    case 'text': {
      const r = await page(tab.id, 'text', [a.max ?? 20_000])
      return ok({ url: tab.url, title: tab.title, text: r.text, truncated: r.truncated })
    }
    case 'click': {
      let { x, y } = a
      let label = ''
      let note = ''
      if (a.ref) {
        const r = await page(tab.id, 'locate', [a.ref, true])
        if (!r.ok) throw new Refusal(r.code)
        ;({ x, y, label } = r)
        if (r.covered) note = `Something else is on top of it (${r.covered}); the click landed there.`
      }
      if (typeof x !== 'number' || typeof y !== 'number') throw new Refusal('failed', 'Give a ref, or x and y.')
      if (!a.ref && sess.scale && sess.scale !== 1) {
        x /= sess.scale
        y /= sess.scale
      }
      const what = `Clicked ${a.ref ? `${a.ref}${label ? ` (${label})` : ''}` : `at ${Math.round(x)},${Math.round(y)}`}.`
      const before = await windowState(tab.windowId)
      return either(
        async () => {
          await ghost(tab.id)
          await page(tab.id, 'armLinks', [1500])
          await mouseClick(tab.id, x, y, a.button ?? 'left', a.double ? 2 : 1)
          await sleep(250)
          await keepInBackground(before)
          const after = await chrome.tabs.get(tab.id)
          return ok({ done: what, url: after.url, note })
        },
        async () => {
          const r = await page(tab.id, 'domClick', [a.ref ?? null, x, y, a.button ?? 'left', !!a.double])
          if (!r.ok) throw new Refusal(r.code)
          await sleep(250)
          await keepInBackground(before)
          const after = await chrome.tabs.get(tab.id)
          return ok({ done: what, url: after.url, note: r.opened ? 'It opened in a new tab in your group, now your current tab.' : '' })
        }
      )
    }
    case 'type': {
      const text = String(a.text ?? '')
      const done = `Typed ${text.length} characters${a.ref ? ` into ${a.ref}` : ''}${a.submit ? ' and pressed Enter' : ''}.`
      return either(
        async () => {
          if (a.ref) {
            const r = await page(tab.id, 'focus', [a.ref, !!a.clear])
            if (!r.ok) throw new Refusal(r.code)
          }
          if (text) await cdp(tab.id, 'Input.insertText', { text })
          if (a.submit) await pressKey(tab.id, 'Enter', [])
          return ok({ done })
        },
        async () => {
          const r = await page(tab.id, 'domType', [a.ref ?? null, text, !!a.clear])
          if (!r.ok) throw new Refusal(r.code === 'not_editable' ? 'failed' : r.code, r.code === 'not_editable' ? 'That isn’t a field you can type in. Pass the ref of a text field.' : undefined)
          if (a.submit) await page(tab.id, 'domKey', [keyEvent('Enter'), 0])
          return ok({ done })
        }
      )
    }
    case 'press_key': {
      const k = keyEvent(a.key)
      if (!k) throw new Refusal('failed', `Unknown key “${a.key}”.`)
      const before = await windowState(tab.windowId)
      const done = `Pressed ${[...(a.mods ?? []), a.key].join('+')}.`
      return either(
        async () => {
          await pressKey(tab.id, a.key, a.mods)
          await sleep(150)
          await keepInBackground(before)
          return ok({ done })
        },
        async () => {
          await page(tab.id, 'domKey', [k, modifierBits(a.mods)])
          await sleep(150)
          await keepInBackground(before)
          return ok({ done })
        }
      )
    }
    case 'scroll': {
      const amount = Number(a.amount) || 3
      const before = await page(tab.id, 'scrollInfo', [a.ref ?? null])
      const where = async () => {
        const pos = await page(tab.id, 'scrollInfo', [a.ref ?? null])
        return ok({ done: `Scrolled ${amount < 0 ? 'up' : 'down'}; now ${Math.round(pos.y)} of ${Math.round(pos.height)} pixels from the top.` })
      }
      return either(
        async () => {
          let x
          let y
          if (a.ref) {
            const r = await page(tab.id, 'locate', [a.ref, false])
            if (!r.ok) throw new Refusal(r.code)
            ;({ x, y } = r)
          } else {
            const m = await cdp(tab.id, 'Page.getLayoutMetrics')
            x = m.cssLayoutViewport.clientWidth / 2
            y = m.cssLayoutViewport.clientHeight / 2
          }
          await ghost(tab.id)
          await cdp(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: amount * 100 })
          await sleep(250)
          const pos = await page(tab.id, 'scrollInfo', [a.ref ?? null])
          // A page in a minimized window may not scroll from the wheel: move it directly then.
          if (pos.y === before.y && pos.canScroll) await page(tab.id, 'scrollBy', [a.ref ?? null, amount * 100])
          return where()
        },
        async () => {
          await page(tab.id, 'scrollBy', [a.ref ?? null, amount * 100])
          return where()
        }
      )
    }
    case 'screenshot': {
      const shot = await either(
        async () => ok(await screenshot(tab)),
        async () => ok(await visibleShot(tab))
      ).then((r) => r.data)
      // Clicks at x,y come in this image's pixels; the page works in CSS pixels.
      sess.scale = shot.scale
      return ok({ data: shot.data, width: shot.width, height: shot.height, url: tab.url, note: shot.note })
    }
  }
  throw new Refusal('failed', `Unknown tool ${tool}.`)
}

/**
 * The tab's viewport as a PNG. A minimized window draws no frames by itself, and a capture then
 * waits for one (or returns an old one), so it is made to lay out and draw first. No clip: a clip is
 * worked out from the page's scroll now, while the picture may be the last frame drawn.
 */
/**
 * Without the debugger, Chrome only pictures the tab a person can see: the front tab of a window
 * that isn't minimized. It never brings a tab forward to take one.
 */
async function visibleShot(tab) {
  const win = await chrome.windows.get(tab.windowId).catch(() => null)
  if (!tab.active || !win || win.state === 'minimized')
    throw new Refusal(
      'debugger_blocked',
      'Another extension has a frame in this page, so Chrome only lets Switchboard picture it while it’s the tab on screen, and it’s in the background now. Read it with switchboard_browser_snapshot or switchboard_browser_text instead.'
    )
  const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
  const data = url.slice(url.indexOf(',') + 1)
  const bin = atob(data.slice(0, 32))
  const width = ((bin.charCodeAt(16) << 24) | (bin.charCodeAt(17) << 16) | (bin.charCodeAt(18) << 8) | bin.charCodeAt(19)) >>> 0
  const height = ((bin.charCodeAt(20) << 24) | (bin.charCodeAt(21) << 16) | (bin.charCodeAt(22) << 8) | bin.charCodeAt(23)) >>> 0
  const ratio = await page(tab.id, 'ratio', []).catch(() => 1)
  return { data, width, height, scale: ratio || 1 }
}

async function screenshot(tab) {
  const m = await cdp(tab.id, 'Page.getLayoutMetrics')
  const css = m.cssLayoutViewport
  const fresh = async () => {
    await cdp(tab.id, 'Emulation.setDeviceMetricsOverride', { width: Math.round(css.clientWidth), height: Math.round(css.clientHeight), deviceScaleFactor: 0, mobile: false })
    await cdp(tab.id, 'Emulation.clearDeviceMetricsOverride')
  }
  const win = await chrome.windows.get(tab.windowId).catch(() => null)
  if (win?.state === 'minimized' || !tab.active) await fresh()
  let shot
  try {
    shot = await cdp(tab.id, 'Page.captureScreenshot', { format: 'png', fromSurface: true }, 8000)
  } catch (e) {
    if (!(e instanceof Refusal) || e.code !== 'timeout') throw e
    await fresh()
    shot = await cdp(tab.id, 'Page.captureScreenshot', { format: 'png', fromSurface: true }, 8000).catch(() => {
      throw new Refusal('timeout', 'Chrome didn’t draw the page for a screenshot. Read it with switchboard_browser_snapshot instead.')
    })
  }
  const bin = atob(shot.data.slice(0, 32))
  const width = ((bin.charCodeAt(16) << 24) | (bin.charCodeAt(17) << 16) | (bin.charCodeAt(18) << 8) | bin.charCodeAt(19)) >>> 0
  const height = ((bin.charCodeAt(20) << 24) | (bin.charCodeAt(21) << 16) | (bin.charCodeAt(22) << 8) | bin.charCodeAt(23)) >>> 0
  return { data: shot.data, width, height, scale: css.clientWidth ? width / css.clientWidth : 1 }
}

/** The window's state and its active tab, before an agent action that might open something. */
async function windowState(windowId) {
  const win = await chrome.windows.get(windowId).catch(() => null)
  const [active] = await chrome.tabs.query({ active: true, windowId })
  return { windowId, state: win?.state, activeId: active?.id }
}

/**
 * A page can still open a tab or window by itself (window.open): if that brought a minimized Chrome
 * back, or switched the person's visible tab, put both back.
 */
async function keepInBackground(before) {
  const [active] = await chrome.tabs.query({ active: true, windowId: before.windowId })
  if (before.activeId !== undefined && active && active.id !== before.activeId) await chrome.tabs.update(before.activeId, { active: true }).catch(() => {})
  const win = await chrome.windows.get(before.windowId).catch(() => null)
  if (before.state === 'minimized' && win && win.state !== 'minimized') await chrome.windows.update(before.windowId, { state: 'minimized' }).catch(() => {})
}

async function tabsTool(sess, a, allow) {
  if (a.action === 'new') {
    if (a.url) {
      const why = blockedReason(a.url)
      if (why) throw new Refusal('site_blocked', why)
      const site = originOf(a.url)
      if (site && !allow.has(site)) throw new Refusal('site_not_allowed', undefined, site)
    }
    const tab = await newTab(sess, a.url || 'about:blank')
    if (a.url) await waitLoad(tab.id, 'about:blank')
    return ok({ message: `Opened tab ${tab.id} in your group; it’s your current tab now.`, tabs: await listTabs(sess) })
  }
  if (a.action === 'close' || a.action === 'select') {
    if (typeof a.tab !== 'number') throw new Refusal('failed', 'Say which tab.')
    mine(sess, a.tab)
    if (a.action === 'close') {
      await detach(a.tab)
      await chrome.tabs.remove(a.tab).catch(() => {})
      sess.tabs = sess.tabs.filter((t) => t !== a.tab)
      if (sess.current === a.tab) sess.current = sess.tabs.at(-1)
    } else sess.current = a.tab
    return ok({ message: a.action === 'close' ? `Closed tab ${a.tab}.` : `Tab ${a.tab} is your current tab.`, tabs: await listTabs(sess) })
  }
  return ok({ tabs: await listTabs(sess) })
}

async function listTabs(sess) {
  const out = []
  for (const id of [...sess.tabs]) {
    try {
      const t = await chrome.tabs.get(id)
      out.push({ id, title: t.title, url: t.url || t.pendingUrl, current: id === sess.current })
    } catch {
      sess.tabs = sess.tabs.filter((x) => x !== id)
    }
  }
  return out
}

async function navigate(sess, a, allow) {
  const tab = await currentTab(sess, a.tab)
  const url = String(a.url ?? '')
  const before = tab.url
  if (url === 'back' || url === 'forward' || url === 'reload') {
    checkSite(tab, allow)
    const go = url === 'back' ? () => chrome.tabs.goBack(tab.id) : url === 'forward' ? () => chrome.tabs.goForward(tab.id) : () => chrome.tabs.reload(tab.id)
    await go().catch(() => {
      throw new Refusal('failed', `There’s nothing to go ${url} to.`)
    })
    await waitLoad(tab.id, url === 'reload' ? null : before)
  } else {
    const why = blockedReason(url)
    if (why) throw new Refusal('site_blocked', why)
    const site = originOf(url)
    if (site && !allow.has(site)) throw new Refusal('site_not_allowed', undefined, site)
    await chrome.tabs.update(tab.id, { url })
    await waitLoad(tab.id, before)
  }
  const now = await chrome.tabs.get(tab.id)
  const site = originOf(now.url ?? '')
  const allowed = !site || allow.has(site)
  if (allowed && site) {
    touch(tab.id, sess)
    await showIndicator(tab.id, sess)
  }
  return ok({
    url: now.url,
    title: allowed ? now.title : '',
    note: allowed ? '' : `It went on to ${site}, which the person hasn’t allowed for you yet; your next action there asks them.`
  })
}

/** Resolves once the tab has loaded something new (or reloaded), or after LOAD_MS anyway. */
async function waitLoad(tabId, fromUrl) {
  let saw = false
  const listen = (id, info) => {
    if (id === tabId && info.status === 'loading') saw = true
  }
  chrome.tabs.onUpdated.addListener(listen)
  const start = Date.now()
  try {
    while (Date.now() - start < LOAD_MS) {
      await sleep(120)
      let t
      try {
        t = await chrome.tabs.get(tabId)
      } catch {
        throw new Refusal('failed', 'The tab closed.')
      }
      const moved = fromUrl !== null && (t.url ?? '') !== fromUrl
      if (t.status === 'complete' && (saw || moved || Date.now() - start > 1500)) return
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(listen)
  }
}

function mine(sess, tabId) {
  if (!sess.tabs.includes(tabId)) throw new Refusal('not_your_tab')
}

async function currentTab(sess, tabId) {
  if (typeof tabId === 'number') {
    mine(sess, tabId)
    try {
      return await chrome.tabs.get(tabId)
    } catch {
      sess.tabs = sess.tabs.filter((t) => t !== tabId)
      throw new Refusal('failed', `Tab ${tabId} is closed.`)
    }
  }
  for (const id of [sess.current, ...[...sess.tabs].reverse()]) {
    if (id === undefined || !sess.tabs.includes(id)) continue
    try {
      const t = await chrome.tabs.get(id)
      sess.current = id
      return t
    } catch {
      sess.tabs = sess.tabs.filter((x) => x !== id)
    }
  }
  return newTab(sess, 'about:blank')
}

/** A tab in the line's group, opened in the background: nothing comes to the front. */
async function newTab(sess, url) {
  let windowId = sess.windowId
  if (windowId !== undefined) await chrome.windows.get(windowId).catch(() => (windowId = undefined))
  if (windowId === undefined) {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null)
    windowId = w && !w.incognito ? w.id : (await chrome.windows.create({ url: 'about:blank', focused: false, state: 'minimized' })).id
  }
  const tab = await chrome.tabs.create({ windowId, url, active: false })
  sess.windowId = windowId
  if (!sess.tabs.includes(tab.id)) sess.tabs.push(tab.id)
  sess.current = tab.id
  // Into the line's group if it still exists (without a groupId, tabs.group makes a new one).
  const group = sess.groupId === undefined ? null : await chrome.tabGroups.get(sess.groupId).catch(() => null)
  if (group) await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] })
  else sess.groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId } })
  await chrome.tabGroups.update(sess.groupId, { title: `@${sess.name}`, color: groupColor(sess.color) }).catch(() => {})
  return tab
}

/** The tab must be on a site the hub allowed this line; the address can change between asking and acting. */
function checkSite(tab, allow) {
  const url = tab.url || tab.pendingUrl || ''
  if (!url || url === 'about:blank') return
  const why = blockedReason(url)
  if (why) throw new Refusal('site_blocked', why)
  const site = originOf(url)
  if (!site || !allow.has(site)) throw new Refusal('site_not_allowed', undefined, site ?? url)
}

// ── Page scripts (isolated world: the page can't see or change them) ────────

async function page(tabId, name, args) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'] })
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: (n, a) => globalThis.__sbPage[n](...a), args: [name, args] })
  if (r?.result === undefined) throw new Refusal('failed', 'The page didn’t answer.')
  return r.result
}

async function indicatorCall(tabId, name, args) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: (n, a) => globalThis.__sbIndicator?.[n](...a), args: [name, args] })
  } catch {
    /* the page is gone or can't take scripts */
  }
}

async function showIndicator(tabId, sess) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['indicator.js'] })
    await indicatorCall(tabId, 'show', [sess.name, sess.color ?? ''])
  } catch {
    /* not a page we can draw on */
  }
}

/** The Stop pill must not catch the agent's own clicks: it lets them through for a moment. */
const ghost = (tabId) => indicatorCall(tabId, 'ghost', [700])

// ── Chrome DevTools Protocol ────────────────────────────────────────────────

/** Mark the tab as in use by this line; the indicator and the debugger go after IDLE_MS without a call. */
function touch(tabId, sess) {
  let a = attached.get(tabId)
  if (!a) attached.set(tabId, (a = { session: sess.id, cdp: false }))
  a.session = sess.id
  clearTimeout(a.timer)
  a.timer = setTimeout(() => void detach(tabId), IDLE_MS)
  return a
}

/**
 * The debugger on this tab, when Chrome allows it. False when it doesn't because another extension
 * has a frame in the page (checked again on every call: such frames come and go).
 */
async function tryAttach(tabId, sess) {
  const a = touch(tabId, sess)
  if (a.cdp) return true
  try {
    await chrome.debugger.attach({ tabId }, '1.3')
  } catch (e) {
    const msg = String(e?.message ?? e)
    if (debuggerBlocked(msg)) return false
    if (!/already attached/i.test(msg)) throw new Refusal('failed', `Chrome wouldn’t let Switchboard control this tab: ${msg}`)
  }
  a.cdp = true
  // The page behaves as if focused, so it works the same with Chrome minimized or behind other windows.
  await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  return true
}

async function detach(tabId) {
  const a = attached.get(tabId)
  if (!a) return
  clearTimeout(a.timer)
  attached.delete(tabId)
  await indicatorCall(tabId, 'hide', [])
  if (a.cdp) await chrome.debugger.detach({ tabId }).catch(() => {})
  void badge()
}

async function cdp(tabId, method, params = {}, ms = CDP_MS) {
  let timer
  try {
    return await Promise.race([
      chrome.debugger.sendCommand({ tabId }, method, params),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Refusal('timeout', `Chrome didn’t finish ${method} in time.`)), ms)))
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function mouseClick(tabId, x, y, button, count) {
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  for (let i = 1; i <= count; i++) {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'right' ? 2 : button === 'middle' ? 4 : 1, clickCount: i })
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: i })
  }
}

async function pressKey(tabId, name, mods) {
  const k = keyEvent(name)
  if (!k) throw new Refusal('failed', `Unknown key “${name}”.`)
  const modifiers = modifierBits(mods)
  // With Ctrl, Alt or Meta held, a key is a shortcut and types nothing.
  const text = modifiers & 7 ? undefined : k.text
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers }
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text })
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
}

// ── Stopping ────────────────────────────────────────────────────────────────

async function stopSession(id, by) {
  await loadSessions()
  const sess = sessions.get(id)
  if (sess) sess.stoppedAt = Date.now()
  for (const [tabId, a] of [...attached]) if (a.session === id) await detach(tabId)
  for (const tabId of sess?.tabs ?? []) await indicatorCall(tabId, 'hide', [])
  await saveSessions()
  send({ t: 'stopped', session: id, by })
  void badge()
}

async function stopAll(by) {
  await loadSessions()
  const ids = new Set([...sessions.keys(), ...[...attached.values()].map((a) => a.session)])
  for (const id of ids) await stopSession(id, by)
}

/** The line is gone: its tabs stay for the person to look at, without the indicator or the debugger. */
async function endSession(id) {
  await loadSessions()
  for (const [tabId, a] of [...attached]) if (a.session === id) await detach(tabId)
  const sess = sessions.get(id)
  for (const tabId of sess?.tabs ?? []) await indicatorCall(tabId, 'hide', [])
  sessions.delete(id)
  await saveSessions()
}

chrome.debugger.onDetach.addListener((source, reason) => {
  const a = attached.get(source.tabId)
  if (!a) return
  a.cdp = false
  // The person closed Chrome's "is debugging this browser" bar: that's a Stop too. Anything else
  // (another extension's frame loaded, the page went away) only drops the debugger.
  if (reason === 'canceled_by_user') void stopSession(a.session, 'infobar')
})

chrome.tabs.onRemoved.addListener(async (tabId) => {
  attached.delete(tabId)
  await loadSessions()
  for (const s of sessions.values())
    if (s.tabs.includes(tabId)) {
      s.tabs = s.tabs.filter((t) => t !== tabId)
      if (s.current === tabId) s.current = s.tabs.at(-1)
    }
  await saveSessions()
})

// A link the agent clicked opened a new tab: it belongs to that line, in its group, as its current tab.
chrome.tabs.onCreated.addListener(async (tab) => {
  await loadSessions()
  const sess = [...sessions.values()].find((s) => (tab.openerTabId !== undefined && s.tabs.includes(tab.openerTabId)) || (tab.groupId > 0 && tab.groupId === s.groupId))
  if (!sess || sess.tabs.includes(tab.id)) return
  sess.tabs.push(tab.id)
  sess.current = tab.id
  const group = sess.groupId === undefined ? null : await chrome.tabGroups.get(sess.groupId).catch(() => null)
  if (group && group.windowId === tab.windowId) await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] }).catch(() => {})
  await saveSessions()
})

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'stop-all') void stopAll('all')
})

// ── Popup and page indicator ────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return
  // The popup (also when opened as a tab) is one of the extension's own pages; anything else is the
  // indicator inside a web page, and all it may say is Stop, for the line that owns that tab.
  const ownPage = typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''))
  if (!ownPage) {
    if (!sender.tab) return
    if (m?.t === 'openTab') {
      void (async () => {
        await loadSessions()
        const sess = [...sessions.values()].find((s) => s.tabs.includes(sender.tab.id))
        const url = String(m.url ?? '')
        if (!sess || blockedReason(url)) return reply({ ok: false })
        const t = await newTab(sess, url)
        sess.current = t.id
        await saveSessions()
        reply({ ok: true })
      })()
      return true
    }
    if (m?.t !== 'stop') return
    void (async () => {
      await loadSessions()
      const owner = attached.get(sender.tab.id)?.session ?? [...sessions.values()].find((s) => s.tabs.includes(sender.tab.id))?.id
      if (owner) await stopSession(owner, 'user')
      reply({ ok: !!owner })
    })()
    return true
  }
  void (async () => {
    switch (m?.t) {
      case 'status': {
        const s = await settings()
        await loadSessions()
        const driving = [...sessions.values()].filter((x) => [...attached.values()].some((a) => a.session === x.id)).map((x) => ({ id: x.id, name: x.name, tabs: x.tabs.length }))
        return reply({ ...status, port: s.port, enabled: s.enabled, paired: !!s.browserId, driving })
      }
      case 'pair': {
        if (!ws || ws.readyState !== WebSocket.OPEN) return reply({ ok: false, error: 'Switchboard isn’t reachable yet.' })
        const platform = navigator.userAgentData?.platform
        send({ t: 'pair', code: String(m.code ?? '').replace(/\D/g, ''), name: `Chrome${platform ? ` on ${platform}` : ''}` })
        return reply({ ok: true })
      }
      case 'setPort': {
        const port = Math.round(Number(m.port))
        if (!(port >= 1024 && port <= 65535)) return reply({ ok: false, error: 'Use a port from 1024 to 65535.' })
        await chrome.storage.local.set({ port })
        ws?.close()
        ws = null
        retry = 0
        await connect()
        return reply({ ok: true })
      }
      case 'setEnabled':
        await chrome.storage.local.set({ enabled: !!m.on })
        if (!m.on) await stopAll('user')
        return reply({ ok: true })
      case 'stopAll':
        await stopAll('user')
        return reply({ ok: true })
      case 'reconnect':
        retry = 0
        await connect()
        return reply({ ok: true })
      default:
        return reply({ ok: false })
    }
  })()
  return true
})

// ── Staying connected ───────────────────────────────────────────────────────

// Chrome stops idle workers; WebSocket traffic keeps this one up, and the alarm brings it back.
chrome.alarms.create('sb-reconnect', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sb-reconnect') void connect()
})
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())
void connect()
void badge()
