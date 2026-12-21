// Switchboard Browser Bridge: the service worker. It dials out to the Switchboard hub on this
// computer (no port of its own), proves its pairing, and runs agents' tool calls in their own tab
// groups: through the Chrome DevTools Protocol (real input, also with Chrome minimized or in the
// background), or through page scripts, as this browser's mode says (lib/mode.js).
// The hub decides which sites a line may use; this side checks the tab's site again before acting.

import { makeGate } from './lib/always.js'
import { findBlockers } from './lib/blockers.js'
import { createInput, Interrupted, NOTCH } from './lib/input.js'
import { MODES, modeOf, debuggerBlocked, directBlocked, scriptNote, shotRefused } from './lib/mode.js'
import { PROTOCOL, macFor, originOf, blockedReason, keyEvent, modifierBits, groupColor } from './lib/proto.js'

const DEFAULT_PORT = 47317
/** The debugger (and Chrome's "is debugging this browser" bar) goes away after this long without a call. */
const IDLE_MS = 60_000
const CDP_MS = 15_000
const LOAD_MS = 30_000
/** How long after an agent's action a tab that opens still counts as opened by it. */
const OPENS_MS = 8_000

/**
 * What the popup shows. `sites`: Switchboard's word on whether agents ask for each site here (`ask`)
 * or not (`all`). `profile`: which Chrome profile and account Switchboard knows this browser as.
 */
const status = { state: 'connecting', error: '', name: '', sites: 'ask', profile: null, machine: '' }
let ws = null
/** The connection being set up: every caller waits on the same one, so Chrome's start events open one socket. */
let opening = null
let retry = 0
let retryTimer = null
let heartbeat = null
/** When this worker started: windows Chrome opened with it count as opened by Switchboard's launch. */
const startedAt = Date.now()
/** Windows opened since, with when: a window a launch opens in a profile that was already running. */
const opened = new Map()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * What happened to the connection lately, for the popup's Copy diagnostics: the last 200 events in
 * memory (gone when Chrome stops the worker). Codes, counts and timings only: never a token, an
 * email, a page address or what was typed.
 */
const trail = []
function diag(e, more) {
  trail.push({ at: Date.now(), e, ...more })
  if (trail.length > 200) trail.shift()
}

async function settings() {
  const s = await chrome.storage.local.get(['port', 'enabled', 'mode'])
  return { port: Number(s.port) || DEFAULT_PORT, enabled: s.enabled !== false, mode: modeOf(s.mode) }
}

const MAX_PAIRINGS = 8
const validPairing = (p) => p && typeof p.id === 'string' && typeof p.token === 'string' && p.id && p.token

/**
 * This browser's pairings, newest first: one per Switchboard it paired with (yours, a test one), so
 * another Switchboard on the same port can't make it forget yours. Kept in the extension's own
 * storage, which web pages can't read. The one pairing of older versions moves in here.
 */
async function pairings() {
  const s = await chrome.storage.local.get(['pairings', 'browserId', 'token'])
  let list = Array.isArray(s.pairings) ? s.pairings.filter(validPairing).map(({ id, token }) => ({ id, token })) : []
  if (s.browserId && s.token) {
    if (!list.some((p) => p.id === s.browserId)) list = [{ id: s.browserId, token: s.token }, ...list]
    await chrome.storage.local.set({ pairings: list })
    await chrome.storage.local.remove(['browserId', 'token'])
  }
  return list
}

async function keepPairing(id, token) {
  const list = (await pairings()).filter((p) => p.id !== id)
  await chrome.storage.local.set({ pairings: [{ id, token }, ...list].slice(0, MAX_PAIRINGS) })
}

async function dropPairing(id) {
  const list = await pairings()
  if (list.some((p) => p.id === id)) await chrome.storage.local.set({ pairings: list.filter((p) => p.id !== id) })
}

/** A random id for this profile's copy of the extension: it lets Switchboard know it's the same profile when it pairs again. */
async function installId() {
  const { install } = await chrome.storage.local.get(['install'])
  if (typeof install === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(install)) return install
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  await chrome.storage.local.set({ install: id })
  return id
}

/**
 * The profile's primary Google account, as Chrome itself reports it (identity.getProfileUserInfo;
 * needs `identity.email`). Empty when nobody is signed in to Chrome. Goes only to Switchboard here.
 */
async function account() {
  try {
    const a = await chrome.identity?.getProfileUserInfo?.({ accountStatus: 'ANY' })
    return a?.email || a?.id ? { email: String(a.email ?? '').slice(0, 320), id: String(a.id ?? '').slice(0, 64) } : undefined
  } catch {
    return undefined
  }
}

// ── How input goes in (Automatic, Direct, Compatible) ───────────────────────

/** The last page where Chrome refused the debugger, and who was in the way; gone once it's allowed again. */
let blocked = null

/** Switchboard's Settings shows what the popup shows; this browser keeps the setting. */
async function tellMode() {
  send({ t: 'mode', mode: (await settings()).mode, blocked })
}

async function setMode(mode) {
  if (!MODES.includes(mode)) return false
  await chrome.storage.local.set({ mode })
  // Compatible never uses the debugger: let go of it now, with Chrome's bar.
  if (mode === 'compatible') {
    blocked = null
    for (const [tabId, a] of attached) {
      if (!a.cdp) continue
      a.cdp = false
      await chrome.debugger.detach({ tabId }).catch(() => {})
    }
  }
  await tellMode()
  return true
}

/** Remember what the last try at real input met; says so only when that changed. */
async function setBlocked(next) {
  if (JSON.stringify(next) === JSON.stringify(blocked)) return
  blocked = next
  await tellMode()
}

// ── Sessions: one per Switchboard line, each with its own tab group ──────────

/** id → { id, name, color, groupId, windowId, tabs: number[], current } — kept in session storage across worker restarts. */
let sessions = null
async function loadSessions() {
  if (!sessions) {
    const { sessions: s } = await chrome.storage.session.get('sessions')
    // Two calls can get here at once after the worker restarts: they share one map.
    const found = s ?? (await leftBefore())
    sessions ??= new Map(Object.entries(found))
  }
  return sessions
}

/**
 * Reloading the extension empties its session storage, but the lines' tabs and groups are still
 * there. Take back the tabs that are still in the group they were left in, under the same name, and
 * nothing else in it: a tab the person dropped in the group stays theirs.
 */
async function leftBefore() {
  const { left = {} } = await chrome.storage.local.get(['left'])
  const out = {}
  for (const [id, s] of Object.entries(left)) {
    const group = await chrome.tabGroups.get(s.groupId).catch(() => null)
    if (!group || group.title !== `@${s.name}`) continue
    const there = new Set((await chrome.tabs.query({ groupId: group.id })).map((t) => t.id))
    const tabs = s.tabs.filter((t) => there.has(t))
    if (tabs.length) out[id] = { ...s, windowId: group.windowId, tabs, current: tabs.includes(s.current) ? s.current : tabs.at(-1) }
  }
  return out
}

async function saveSessions() {
  const all = Object.fromEntries(sessions ?? [])
  await chrome.storage.session.set({ sessions: all })
  const left = Object.fromEntries(
    Object.entries(all)
      .filter(([, s]) => s.groupId !== undefined && s.tabs.length)
      .map(([id, { name, groupId, tabs, current, from }]) => [id, { id, name, groupId, tabs, current, from }])
  )
  await chrome.storage.local.set({ left })
}

function upsertSession(info) {
  let s = sessions.get(info.id)
  if (!s) {
    sessions.set(info.id, (s = { id: info.id, tabs: [] }))
    void syncWatch()
  }
  s.name = String(info.name ?? 'agent').slice(0, 40)
  s.color = typeof info.color === 'string' ? info.color : ''
  return s
}

/** tabId → { session, timer, cdp } while an agent uses the tab; `cdp`: the debugger is attached to it. */
const attached = new Map()

/**
 * Old tab id → the id that took its place. Chrome swaps a tab for another when it shows a page it
 * prerendered (a search result, say) or one from its back-forward cache: same tab on screen, same
 * history, new id (chrome.tabs.onReplaced).
 */
const replacedBy = new Map()
function follow(tabId) {
  for (let n = 0; replacedBy.has(tabId) && n < 50; n++) tabId = replacedBy.get(tabId)
  return tabId
}

class Refusal extends Error {
  constructor(code, message, origin, rule) {
    super(message ?? code)
    this.code = code
    this.origin = origin
    this.rule = rule
  }
}

// ── Connection to the hub ───────────────────────────────────────────────────

function send(m) {
  to(ws, m)
}

/** Answers go back on the socket the question came on, never a newer one. */
function to(sock, m) {
  if (sock && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(m))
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
  const who = status.profile?.name ? ` (${status.profile.name})` : ''
  await chrome.action.setTitle({ title: driving ? `Switchboard${who}: ${driving} agent${driving === 1 ? '' : 's'} driving` : status.state === 'ready' ? `Switchboard${who}: connected` : 'Switchboard: not connected' })
}

function later(ms) {
  clearTimeout(retryTimer)
  const wait = ms ?? [1, 2, 5, 10, 20, 30][Math.min(retry++, 5)] * 1000
  retryTimer = setTimeout(() => void connect(), wait)
}

const live = (sock) => sock && (sock.readyState === WebSocket.CONNECTING || sock.readyState === WebSocket.OPEN)

/** Connect to Switchboard, unless a connection is open or on its way. Safe to call from every event. */
function connect() {
  if (live(ws)) return Promise.resolve()
  opening ??= dial().finally(() => (opening = null))
  return opening
}

async function dial() {
  clearTimeout(retryTimer)
  const [s, list, install, acct] = await Promise.all([settings(), pairings(), installId(), account()])
  if (live(ws)) return
  diag('dial', { port: s.port, pairings: list.length, account: !!acct })
  if (status.state !== 'unpaired') setStatus('connecting', status.error)
  let sock
  try {
    sock = new WebSocket(`ws://127.0.0.1:${s.port}/browser`)
  } catch {
    setStatus('offline', 'Can’t reach Switchboard on this computer.')
    return later()
  }
  ws = sock
  sock.openedAt = Date.now()
  sock.onopen = () => {
    diag('open', { ms: Date.now() - sock.openedAt })
    retry = 0
    // `id`: what Switchboard before profiles reads; `ids`: every pairing, for it to find its own.
    to(sock, { t: 'hello', v: PROTOCOL, id: list[0]?.id, ids: list.map((p) => p.id), install, ...(acct ? { account: acct } : {}), ext: chrome.runtime.getManifest().version, can: ['guard', 'profiles', 'passkeys'] })
    clearInterval(heartbeat)
    heartbeat = setInterval(() => to(sock, { t: 'ping' }), 20_000)
  }
  sock.onmessage = (e) => {
    // A socket that was replaced has nothing more to say.
    if (ws !== sock) return
    let m
    try {
      m = JSON.parse(e.data)
    } catch {
      return
    }
    void onHub(m, sock)
  }
  sock.onclose = (e) => {
    if (ws !== sock) return
    diag('close', { code: e.code, after: Date.now() - sock.openedAt })
    ws = null
    clearInterval(heartbeat)
    if (e.code === 4401) {
      // The proof didn't check out. The pairing stays: a Switchboard that doesn't know this browser
      // (another one on this port) can't make it forget the one that does. Pairing again replaces it.
      setStatus('unpaired', 'Switchboard didn’t accept this browser’s pairing. If you removed it in Switchboard, pair it again.')
    } else if (e.code === 4403) setStatus('unpaired', 'Switchboard removed this browser. Pair it again to use it.')
    else if (e.code === 4426) setStatus('offline', 'Switchboard and this extension are different versions. Update both.')
    else if (status.state !== 'unpaired') setStatus('offline', 'Switchboard isn’t running on this computer, or uses another port.')
    later()
  }
}

async function onHub(m, sock) {
  switch (m.t) {
    case 'challenge': {
      // A Switchboard that knows profiles says which pairing it found; an older one asks for the first.
      const list = await pairings()
      const p = (typeof m.id === 'string' && list.find((x) => x.id === m.id)) || (m.id === undefined ? list[0] : undefined)
      diag('challenge', { known: !!p })
      if (!p) return setStatus('unpaired')
      sock.pairing = p.id
      return to(sock, { t: 'auth', mac: await macFor(p.token, String(m.nonce)) })
    }
    case 'ready':
      // A new connection: watching every tab waits for this Switchboard to ask again (right after this).
      // Set before anything here waits, so its `watchPasskeys` (handled next) wins.
      hubWatch = false
      diag('ready', { ms: Date.now() - sock.openedAt, profile: !!m.profile?.dir, place: m.place === true })
      status.name = m.name ?? ''
      status.profile = m.profile && typeof m.profile === 'object' ? { name: String(m.profile.name ?? '').slice(0, 80), email: String(m.profile.email ?? '').slice(0, 320), dir: String(m.profile.dir ?? '').slice(0, 80) } : null
      status.machine = String(m.machine ?? '').slice(0, 80)
      setStatus('ready')
      // Switchboard opened this profile just now: its windows go on the main screen.
      if (m.place === true) void toMainScreen()
      void syncWatch().then(tellPasskeys)
      return tellMode()
    case 'setMode':
      return void (await setMode(m.mode))
    case 'sites':
      status.sites = m.sites === 'all' ? 'all' : 'ask'
      return
    case 'unpaired':
      // This Switchboard doesn't know this browser. Pairings with others stay; the popup offers the code.
      diag('unpaired', { pairing: m.pairing === true })
      return setStatus('unpaired', status.state === 'unpaired' ? status.error : '')
    case 'paired':
      if (typeof m.id === 'string' && typeof m.token === 'string') {
        sock.pairing = m.id
        await keepPairing(m.id, m.token)
        diag('paired')
      }
      return
    case 'revoked':
      // Only the Switchboard this pairing is with can end it, on the socket it proved itself on.
      diag('revoked', { this: m.id === sock.pairing })
      if (typeof m.id === 'string' && m.id === sock.pairing) await dropPairing(m.id)
      return
    case 'pairFailed':
      diag('pairFailed')
      return setStatus('unpaired', String(m.message ?? 'Pairing didn’t work.'))
    case 'error':
      status.error = String(m.message ?? '')
      return
    case 'call': {
      const t0 = Date.now()
      const r = await handleCall(m)
      diag('call', { tool: String(m.tool).slice(0, 20), ms: Date.now() - t0, ok: r.ok, ...(r.ok ? { via: r.data?.via } : { code: r.error?.code }) })
      return to(sock, { t: 'result', id: m.id, ...r })
    }
    case 'watchPasskeys':
      hubWatch = m.on === true
      return syncWatch()
    case 'cancelPasskey':
      return cancelPasskey(String(m.id ?? ''))
    case 'end':
      return endSession(String(m.session))
    case 'stopAll':
      return stopAll('hub')
  }
}

/**
 * Move windows Switchboard's launch opened onto the main screen, so a profile opened for an agent
 * never turns up on a TV or another screen. Only windows from the launch: those Chrome opened with
 * this worker (the profile wasn't running) or opened in the last half minute. The person's own
 * windows from before stay where they are.
 */
async function toMainScreen() {
  const displays = await chrome.system?.display?.getInfo?.().catch(() => null)
  const main = displays?.find((d) => d.isPrimary)
  if (!main) return
  const fresh = Date.now() - startedAt < 30_000
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => [])
  for (const w of wins) {
    if (!fresh && !(Date.now() - (opened.get(w.id) ?? 0) < 30_000)) continue
    const cx = (w.left ?? 0) + (w.width ?? 0) / 2
    const cy = (w.top ?? 0) + (w.height ?? 0) / 2
    const on = displays.find((d) => cx >= d.bounds.left && cx < d.bounds.left + d.bounds.width && cy >= d.bounds.top && cy < d.bounds.top + d.bounds.height)
    if (on?.isPrimary) continue
    const wa = main.workArea
    const big = w.state === 'maximized' || w.state === 'fullscreen'
    if (big || w.state === 'minimized') await chrome.windows.update(w.id, { state: 'normal' }).catch(() => {})
    await chrome.windows
      .update(w.id, { left: wa.left + 32, top: wa.top + 32, width: Math.min(w.width ?? 1280, wa.width - 64), height: Math.min(w.height ?? 800, wa.height - 64) })
      .catch(() => {})
    if (big) await chrome.windows.update(w.id, { state: 'maximized' }).catch(() => {})
  }
}

// ── Tool calls ──────────────────────────────────────────────────────────────

const ok = (data) => ({ ok: true, data })
const err = (code, message, origin, rule) => ({ ok: false, error: { code, message, origin, rule } })

async function handleCall(m) {
  const s = await settings()
  if (!s.enabled) return err('disabled_in_browser')
  await loadSessions()
  const sess = upsertSession(m.session ?? {})
  const a = m.args ?? {}
  const gate = makeGate(m.allow, m.guard)
  try {
    const r = await run(m.tool, sess, a, gate)
    // Which site it happened on, for Switchboard's audit log.
    if (!r.data.url && sess.current !== undefined) r.data.url = await chrome.tabs.get(sess.current).then((t) => t.url, () => undefined)
    return r
  } catch (e) {
    if (e instanceof Refusal) return err(e.code, e.code === e.message ? undefined : e.message, e.origin, e.rule)
    return err('failed', String(e?.message ?? e).slice(0, 300))
  } finally {
    await saveSessions()
    void badge()
  }
}

/**
 * One action, the way this browser's mode says: `real` through the debugger, `script` through the
 * page. An action that may have reached the page is never done a second time another way.
 */
async function perform(o) {
  // A tab that opens while it runs, or soon after, was opened by it.
  o.sess.actedAt = Infinity
  try {
    return await attempt(o)
  } finally {
    o.sess.actedAt = Date.now()
  }
}

async function attempt({ tab, sess, mode, real, script }) {
  const started = Date.now()
  // Stopped while this ran (closing Chrome's debugging bar counts): don't carry on any way.
  const checkStop = () => {
    if ((sess.stoppedAt ?? 0) >= started) throw new Refusal('stopped_by_user')
  }
  if (mode !== 'compatible') {
    // Twice: a page that just changed can drop the debugger and take it back.
    for (let tries = 0; tries < 2; tries++) {
      if (!(await tryAttach(tab.id, sess))) break
      try {
        const r = await real()
        r.data.via = 'direct'
        await setBlocked(null)
        return r
      } catch (e) {
        checkStop()
        if (e instanceof Interrupted) {
          const typed = e.done ? ` after ${e.done} characters` : ''
          return ok({ via: 'direct', done: `Sent it, and Chrome let go of the page${typed}.`, note: 'Take a snapshot to see what happened before doing it again.' })
        }
        if (!debuggerBlocked(e?.message)) throw e
        touch(follow(tab.id), sess).cdp = false
      }
    }
    checkStop()
    const by = await findBlockers(chrome, follow(tab.id))
    await setBlocked({ site: originOf(tab.url ?? '') ?? '', by })
    if (mode === 'direct') throw new Refusal('direct_blocked', directBlocked(by))
  }
  const r = await script()
  r.data.via = 'compatible'
  r.data.note = [r.data.note, scriptNote(mode, blocked?.by ?? [])].filter(Boolean).join(' ')
  return r
}

async function run(tool, sess, a, gate) {
  switch (tool) {
    case 'tabs':
      return tabsTool(sess, a, gate)
    case 'navigate':
      return navigate(sess, a, gate)
  }
  const tab = await currentTab(sess, a.tab)
  checkSite(tab, gate)
  touch(tab.id, sess)
  await showIndicator(tab.id, sess)
  const { mode } = await settings()
  const act = (real, script) => perform({ tab, sess, mode, real, script })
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
      return act(
        async () => {
          await ghost(tab.id)
          await page(tab.id, 'armLinks', [1500])
          await input.click(tab.id, x, y, a.button ?? 'left', a.double ? 2 : 1)
          await sleep(250)
          await keepInBackground(before)
          const after = await chrome.tabs.get(follow(tab.id))
          return ok({ done: what, url: after.url, note })
        },
        async () => {
          const r = await page(tab.id, 'domClick', [a.ref ?? null, x, y, a.button ?? 'left', !!a.double])
          if (!r.ok) throw new Refusal(r.code)
          await sleep(250)
          await keepInBackground(before)
          const after = await chrome.tabs.get(follow(tab.id))
          return ok({ done: what, url: after.url, note: r.opened ? 'It opened in a new tab in your group, now your current tab.' : '' })
        }
      )
    }
    case 'type': {
      const text = String(a.text ?? '')
      const done = `Typed ${text.length} characters${a.ref ? ` into ${a.ref}` : ''}${a.submit ? ' and pressed Enter' : ''}.`
      return act(
        async () => {
          if (a.ref) {
            const r = await page(tab.id, 'focus', [a.ref, !!a.clear])
            if (!r.ok) throw new Refusal(r.code)
          }
          if (text) await input.type(tab.id, text)
          // The old text is selected: with nothing to type over it, delete it.
          else if (a.ref && a.clear) await input.press(tab.id, 'Delete')
          if (a.submit) await input.press(tab.id, 'Enter', [], !!text)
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
      return act(
        async () => {
          await input.press(tab.id, a.key, a.mods)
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
      return act(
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
          await whileDrawing(tab, () => input.wheel(tab.id, x, y, amount * NOTCH))
          // Until it has moved as far as asked, or stays put (the end of the page, or a page that scrolls its own way).
          let pos = await page(tab.id, 'scrollInfo', [a.ref ?? null])
          for (let i = 0, still = 0; i < 12 && still < 3 && Math.abs(pos.y - before.y) < Math.abs(amount * NOTCH) - 1; i++) {
            await sleep(100)
            const next = await page(tab.id, 'scrollInfo', [a.ref ?? null])
            still = next.y === pos.y ? still + 1 : 0
            pos = next
          }
          // A page in a minimized window may not scroll from the wheel: move it directly then.
          if (pos.y === before.y && pos.canScroll) await page(tab.id, 'scrollBy', [a.ref ?? null, amount * NOTCH])
          return where()
        },
        async () => {
          await page(tab.id, 'scrollBy', [a.ref ?? null, amount * NOTCH])
          return where()
        }
      )
    }
    case 'screenshot': {
      const r = await act(
        async () => ok(await screenshot(tab)),
        async () => ok(await visibleShot(tab, mode))
      )
      const shot = r.data
      // Clicks at x,y come in this image's pixels; the page works in CSS pixels.
      sess.scale = shot.scale
      return ok({ data: shot.data, width: shot.width, height: shot.height, url: tab.url, via: shot.via })
    }
  }
  throw new Refusal('failed', `Unknown tool ${tool}.`)
}

/** Width and height from a PNG's header (base64). */
function pngSize(data) {
  const bin = atob(data.slice(0, 32))
  const at = (i) => ((bin.charCodeAt(i) << 24) | (bin.charCodeAt(i + 1) << 16) | (bin.charCodeAt(i + 2) << 8) | bin.charCodeAt(i + 3)) >>> 0
  return { width: at(16), height: at(20) }
}

/**
 * Without the debugger, Chrome only pictures the tab a person can see: the front tab of a window
 * that isn't minimized. It never brings a tab forward to take one, and it throws the picture away if
 * the person switched tabs meanwhile, since it would then show a tab of theirs.
 */
async function visibleShot(tab, mode) {
  const onScreen = async () => {
    const now = await chrome.tabs.get(follow(tab.id)).catch(() => null)
    const win = now && (await chrome.windows.get(now.windowId).catch(() => null))
    return now?.active && win && win.state !== 'minimized' ? now : null
  }
  const refuse = () => {
    throw new Refusal('debugger_blocked', shotRefused(mode, blocked?.by ?? []))
  }
  const before = (await onScreen()) ?? refuse()
  const take = () => chrome.tabs.captureVisibleTab(before.windowId, { format: 'png' })
  const url = await take().catch(async (e) => {
    // Chrome allows two of these a second.
    if (!/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(String(e?.message))) throw e
    await sleep(1100)
    return take()
  })
  const after = (await onScreen()) ?? refuse()
  if (after.id !== before.id || after.windowId !== before.windowId || after.url !== before.url) refuse()
  const data = url.slice(url.indexOf(',') + 1)
  const ratio = await page(after.id, 'ratio', []).catch(() => 1)
  return { data, ...pngSize(data), scale: ratio || 1 }
}

/**
 * The tab's viewport as a PNG. A minimized window draws no frames by itself, and a capture then
 * waits for one (or returns an old one), so it is made to lay out and draw first. No clip: a clip is
 * worked out from the page's scroll now, while the picture may be the last frame drawn.
 */
async function screenshot(tab) {
  return whileDrawing(tab, (hidden) => capture(tab, hidden))
}

/**
 * Runs `fn` with the page drawing frames. Chrome draws none for a minimized window or a tab behind
 * another, and a wheel turn or a picture then waits a second or more for one. A screencast makes it
 * draw; its pictures (16 pixels wide) are thrown away.
 */
async function whileDrawing(tab, fn) {
  const win = await chrome.windows.get(tab.windowId).catch(() => null)
  const hidden = win?.state === 'minimized' || !tab.active
  if (!hidden) return fn(false)
  await cdp(tab.id, 'Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 1 })
  try {
    return await fn(true)
  } finally {
    await cdp(tab.id, 'Page.stopScreencast').catch(() => {})
  }
}

async function capture(tab, hidden) {
  const m = await cdp(tab.id, 'Page.getLayoutMetrics')
  const css = m.cssLayoutViewport
  const fresh = async () => {
    await cdp(tab.id, 'Emulation.setDeviceMetricsOverride', { width: Math.round(css.clientWidth), height: Math.round(css.clientHeight), deviceScaleFactor: 0, mobile: false })
    await cdp(tab.id, 'Emulation.clearDeviceMetricsOverride')
  }
  if (hidden) await fresh()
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
  const size = pngSize(shot.data)
  return { data: shot.data, ...size, scale: css.clientWidth ? size.width / css.clientWidth : 1 }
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

async function tabsTool(sess, a, gate) {
  if (a.action === 'new') {
    if (a.url) {
      const why = blockedReason(a.url)
      if (why) throw new Refusal('site_blocked', why)
      mayUse(a.url, gate)
    }
    const tab = await newTab(sess, a.url || 'about:blank')
    if (a.url) await waitLoad(tab.id, 'about:blank')
    return ok({ message: `Opened tab ${tab.id} in your group; it’s your current tab now.`, tabs: await listTabs(sess) })
  }
  if (a.action === 'close' || a.action === 'select') {
    if (typeof a.tab !== 'number') throw new Refusal('failed', 'Say which tab.')
    a.tab = follow(a.tab)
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

/**
 * One page back or forward in the tab's history; false when there's none. The page's own history goes
 * first: Chrome's Back (chrome.tabs.goBack) leaves out every page left without a person's click or key
 * (its guard against sites that trap Back), so after page-script clicks it skips pages or refuses.
 */
async function step(tab, dir) {
  const where = () => page(tab.id, 'entry', []).catch(() => null)
  const before = await where()
  if (before && (await page(tab.id, 'go', [dir]).catch(() => null))?.ok) {
    if (await waitLoad(tab.id, tab.url)) return true
    // An entry with the same address (pushState) moved without loading anything.
    const now = await where()
    if (now && now !== before) return true
  }
  // A page that takes no scripts (an error page, say), or one that was the first or the last.
  const went = await (dir === 'back' ? chrome.tabs.goBack(tab.id) : chrome.tabs.goForward(tab.id)).then(
    () => true,
    () => false
  )
  if (went) await waitLoad(tab.id, tab.url)
  return went
}

async function navigate(sess, a, gate) {
  let tab = await currentTab(sess, a.tab)
  let note = ''
  const url = String(a.url ?? '')
  const before = tab.url
  if (url === 'reload') {
    checkSite(tab, gate)
    await chrome.tabs.reload(tab.id)
    await waitLoad(tab.id, null)
  } else if (url === 'back' || url === 'forward') {
    checkSite(tab, gate)
    if (!(await step(tab, url))) {
      // A link that opened its own tab left the page it was on in the tab before: that's "back" here.
      const from = url === 'back' ? await openerOf(sess, tab.id) : null
      if (!from) throw new Refusal('failed', `There’s nothing to go ${url} to.`)
      note = `That page had opened in its own tab (${tab.id}, still open), so this is the tab it came from; it’s your current tab now.`
      sess.current = from.id
      tab = from
    }
  } else {
    const why = blockedReason(url)
    if (why) throw new Refusal('site_blocked', why)
    mayUse(url, gate)
    await chrome.tabs.update(tab.id, { url })
    await waitLoad(tab.id, before)
  }
  const now = await chrome.tabs.get(follow(tab.id))
  const site = originOf(now.url ?? '')
  const no = site ? gate.refuses(now.url) : null
  if (!no && site) {
    touch(now.id, sess)
    await showIndicator(now.id, sess)
  }
  return ok({
    tab: now.id,
    url: now.url,
    title: no ? '' : now.title,
    note: no ? `It went on to ${site}, ${no.rule ? 'a page that always asks' : 'which the person hasn’t allowed for you yet'}; your next action there asks them.` : note
  })
}

/** Waits until the tab has loaded something new (or reloaded), LOAD_MS at most. False when nothing happened. */
async function waitLoad(tabId, fromUrl) {
  let saw = false
  const listen = (id, info) => {
    if (id === follow(tabId) && info.status === 'loading') saw = true
  }
  chrome.tabs.onUpdated.addListener(listen)
  const start = Date.now()
  try {
    while (Date.now() - start < LOAD_MS) {
      await sleep(120)
      let t
      try {
        t = await chrome.tabs.get(follow(tabId))
      } catch {
        throw new Refusal('failed', 'The tab closed.')
      }
      const moved = fromUrl !== null && (t.url ?? '') !== fromUrl
      if (t.status === 'complete' && (saw || moved || Date.now() - start > 1500)) return saw || moved
    }
    return true
  } finally {
    chrome.tabs.onUpdated.removeListener(listen)
  }
}

/** The tab a link was clicked in, for a tab that link opened; null when it's closed or isn't this line's. */
async function openerOf(sess, tabId) {
  const id = follow(sess.from?.[tabId])
  return sess.tabs.includes(id) ? await chrome.tabs.get(id).catch(() => null) : null
}

/** A tab that Chrome put to sleep to save memory has no page to read or click: load it again. */
async function awake(tab) {
  if (!tab.discarded && tab.status !== 'unloaded') return tab
  await chrome.tabs.reload(tab.id)
  await waitLoad(tab.id, null)
  return chrome.tabs.get(follow(tab.id))
}

function mine(sess, tabId) {
  if (!sess.tabs.includes(tabId)) throw new Refusal('not_your_tab')
}

async function currentTab(sess, tabId) {
  if (typeof tabId === 'number') {
    tabId = follow(tabId)
    mine(sess, tabId)
    try {
      return await awake(await chrome.tabs.get(tabId))
    } catch (e) {
      if (e instanceof Refusal) throw e
      sess.tabs = sess.tabs.filter((t) => t !== tabId)
      throw new Refusal('failed', `Tab ${tabId} is closed.`)
    }
  }
  for (const id of [sess.current, ...[...sess.tabs].reverse()]) {
    if (id === undefined || !sess.tabs.includes(id)) continue
    try {
      const t = await awake(await chrome.tabs.get(id))
      sess.current = t.id
      return t
    } catch (e) {
      if (e instanceof Refusal) throw e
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
function checkSite(tab, gate) {
  const url = tab.url || tab.pendingUrl || ''
  if (!url || url === 'about:blank') return
  const why = blockedReason(url)
  if (why) throw new Refusal('site_blocked', why)
  mayUse(url, gate)
}

/** Also asked about with all sites allowed: pages on the person's always-ask list (lib/always.js). */
function mayUse(url, gate) {
  if (url === 'about:blank') return
  const no = gate.refuses(url)
  if (no) throw new Refusal('site_not_allowed', undefined, no.origin, no.rule)
}

// ── Page scripts (isolated world: the page can't see or change them) ────────

async function page(id, name, args) {
  const tabId = follow(id)
  await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'] })
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: (n, a) => globalThis.__sbPage[n](...a), args: [name, args] })
  if (r?.result === undefined) throw new Refusal('failed', 'The page didn’t answer.')
  return r.result
}

async function indicatorCall(id, name, args) {
  const tabId = follow(id)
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
async function tryAttach(id, sess) {
  const tabId = follow(id)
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

async function cdp(id, method, params = {}, ms = CDP_MS) {
  const tabId = follow(id)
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

const input = createInput({ cdp, sleep })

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
  await syncWatch()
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
  void dropPrompts(tabId)
  await loadSessions()
  for (const s of sessions.values())
    if (s.tabs.includes(tabId)) {
      s.tabs = s.tabs.filter((t) => t !== tabId)
      if (s.from) delete s.from[tabId]
      if (s.current === tabId) s.current = s.tabs.at(-1)
    }
  await saveSessions()
})

// Chrome swapped one of a line's tabs for a prerendered or cached page: the new id takes the old one's
// place everywhere (its line, current tab, group, indicator); the history comes along with the page.
chrome.tabs.onReplaced.addListener(async (added, removed) => {
  replacedBy.set(removed, added)
  const a = attached.get(removed)
  if (a) {
    clearTimeout(a.timer)
    attached.delete(removed)
  }
  await loadSessions()
  const sess = [...sessions.values()].find((s) => s.tabs.includes(removed))
  if (!sess) return
  sess.tabs = [...new Set(sess.tabs.map((t) => (t === removed ? added : t)))]
  if (sess.current === removed) sess.current = added
  await saveSessions()
  const tab = await chrome.tabs.get(added).catch(() => null)
  const group = sess.groupId === undefined ? null : await chrome.tabGroups.get(sess.groupId).catch(() => null)
  if (tab && group && tab.groupId !== group.id && group.windowId === tab.windowId) await chrome.tabs.group({ groupId: group.id, tabIds: [added] }).catch(() => {})
  // The debugger was on the old page; the next call attaches again if Chrome lets it.
  if (a) {
    touch(added, sess)
    await showIndicator(added, sess)
  }
})

// A link the agent clicked opened a new tab: it belongs to that line, in its group, as its current tab.
chrome.tabs.onCreated.addListener(async (tab) => {
  await loadSessions()
  const sess = [...sessions.values()].find((s) => (tab.openerTabId !== undefined && s.tabs.includes(tab.openerTabId)) || (tab.groupId > 0 && tab.groupId === s.groupId))
  if (!sess || sess.tabs.includes(tab.id)) return
  // Only a tab the agent's own action opened: one the person opens beside it (Ctrl+T) is theirs.
  if (Date.now() - (sess.actedAt ?? 0) > OPENS_MS || blockedReason(tab.pendingUrl || tab.url || 'about:blank')) return
  sess.tabs.push(tab.id)
  if (tab.openerTabId !== undefined) sess.from = { ...sess.from, [tab.id]: tab.openerTabId }
  sess.current = tab.id
  const group = sess.groupId === undefined ? null : await chrome.tabGroups.get(sess.groupId).catch(() => null)
  if (group && group.windowId === tab.windowId) await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] }).catch(() => {})
  await saveSessions()
})

chrome.windows.onCreated.addListener((w) => {
  opened.set(w.id, Date.now())
  for (const [id, at] of opened) if (Date.now() - at > 60_000) opened.delete(id)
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
        sess.from = { ...sess.from, [t.id]: sender.tab.id }
        await saveSessions()
        reply({ ok: true })
      })()
      return true
    }
    if (m?.t === 'passkey') return void onPasskey(m, sender)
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
        return reply({ ...status, port: s.port, enabled: s.enabled, paired: (await pairings()).length > 0, connected: status.state === 'ready', driving, mode: s.mode, blocked })
      }
      case 'pair': {
        if (!ws || ws.readyState !== WebSocket.OPEN) return reply({ ok: false, error: 'Switchboard isn’t reachable yet.' })
        const platform = navigator.userAgentData?.platform
        send({ t: 'pair', code: String(m.code ?? '').replace(/\D/g, ''), name: `Chrome${platform ? ` on ${platform}` : ''}` })
        return reply({ ok: true })
      }
      case 'unpair': {
        // The person ends this browser's pairing from here: Switchboard forgets it, and so does this side.
        const id = ws?.pairing
        if (status.state === 'ready' && id) send({ t: 'unpair' })
        if (id) await dropPairing(id)
        return reply({ ok: !!id })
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
      case 'setMode':
        return reply({ ok: await setMode(m.mode) })
      case 'askAgain':
        // Only back to asking: allowing every site takes the PIN, in Switchboard.
        send({ t: 'sites', sites: 'ask' })
        return reply({ ok: true })
      case 'openDetails':
        // The person pressed it in the popup: show Chrome's page for that extension; what changes there is theirs to do.
        if (!/^[a-p]{32}$/.test(String(m.id))) return reply({ ok: false })
        await chrome.tabs.create({ url: `chrome://extensions/?id=${m.id}`, active: true })
        return reply({ ok: true })
      case 'stopAll':
        await stopAll('user')
        return reply({ ok: true })
      case 'diagnostics': {
        const s = await settings()
        return reply({
          extension: chrome.runtime.getManifest().version,
          chrome: navigator.userAgentData?.brands?.find((b) => /Chrom/.test(b.brand))?.version ?? '',
          state: status.state,
          error: status.error,
          port: s.port,
          pairings: (await pairings()).length,
          profileKnown: !!status.profile?.dir,
          workerUp: Date.now() - startedAt,
          events: trail.map((x) => ({ ...x, at: new Date(x.at).toISOString() }))
        })
      }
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

// ── Passkey prompts ─────────────────────────────────────────────────────────
//
// On Windows a page's passkey request opens Windows' own dialog ("Windows Security"), which runs above
// normal apps: remote screen input can't reach it, and neither can an agent's page input. While the
// screen is shared (Switchboard says so) or a line uses this Chrome, passkey-main.js watches every
// tab's requests, and Switchboard hears which pages wait on one, so it can say so and cancel them.

const PASSKEY_SCRIPTS = [
  { id: 'sb-passkey-main', js: ['passkey-main.js'], world: 'MAIN' },
  { id: 'sb-passkey-relay', js: ['passkey-relay.js'], world: 'ISOLATED' }
].map((x) => ({ ...x, matches: ['<all_urls>'], allFrames: true, matchOriginAsFallback: true, runAt: 'document_start', persistAcrossSessions: false }))
/** Chrome caps a passkey request at 10 minutes; one reported open for longer was missed closing. */
const PROMPT_MS = 10 * 60_000

/** `tab-frame-id` → { id, tab, frame, req, site, kind, at }: the pages waiting on a prompt now (kept across worker restarts). */
let prompts = null
async function loadPrompts() {
  if (!prompts) {
    const { passkeys } = await chrome.storage.session.get('passkeys')
    prompts ??= new Map(Object.entries(passkeys ?? {}))
  }
  return prompts
}
const savePrompts = () => chrome.storage.session.set({ passkeys: Object.fromEntries(prompts ?? []) })

async function tellPasskeys() {
  await loadPrompts()
  await loadSessions()
  const now = Date.now()
  for (const [k, p] of prompts) if (now - p.at > PROMPT_MS) prompts.delete(k)
  const owner = (tab) => [...sessions.values()].find((s) => s.tabs.includes(tab))?.id
  send({ t: 'passkeys', list: [...prompts.values()].map((p) => ({ id: p.id, tab: p.tab, site: p.site, kind: p.kind, at: p.at, ...(owner(p.tab) ? { session: owner(p.tab) } : {}) })) })
}

async function onPasskey(m, sender) {
  const tab = sender.tab?.id
  if (typeof tab !== 'number' || !/^[a-z0-9]{1,24}$/.test(String(m.id))) return
  await loadPrompts()
  const frame = sender.frameId ?? 0
  const id = `${tab}-${frame}-${m.id}`
  if (m.state === 'open') {
    const site = originOf(sender.origin || sender.url || sender.tab?.url || '')
    if (!site) return
    // A page can't flood Switchboard: a few open at once per tab is all a real one makes.
    if ([...prompts.values()].filter((p) => p.tab === tab).length >= 4) return
    prompts.set(id, { id, tab, frame, req: String(m.id), site, kind: m.kind === 'create' ? 'create' : 'get', at: Date.now() })
  } else if (!prompts.delete(id)) return
  await savePrompts()
  await tellPasskeys()
}

/** The tab closed or went to another page: its requests went with it. */
async function dropPrompts(tab) {
  await loadPrompts()
  let gone = false
  for (const [k, p] of prompts) if (p.tab === tab) gone = prompts.delete(k) || gone
  if (!gone) return
  await savePrompts()
  await tellPasskeys()
}

async function cancelPasskey(id) {
  await loadPrompts()
  const p = prompts.get(id)
  if (!p) return
  diag('passkey cancel')
  await chrome.tabs.sendMessage(p.tab, { t: 'passkeyCancel', id: p.req }, { frameId: p.frame }).catch(() => {})
}

/** Switchboard wants every tab watched (the screen is shared); null until known since the worker started. */
let hubWatch = null
let watchChain = Promise.resolve()

/** Watch for prompts while the screen is shared or a line has tabs here; otherwise leave pages alone. One at a time. */
function syncWatch() {
  watchChain = watchChain.then(watchNow, watchNow)
  return watchChain
}

async function watchNow() {
  const reg = chrome.scripting.getRegisteredContentScripts
  if (!reg) return
  if (hubWatch === null) hubWatch = (await chrome.storage.session.get('hubWatch')).hubWatch === true
  else await chrome.storage.session.set({ hubWatch })
  await loadSessions()
  const want = hubWatch || sessions.size > 0
  const have = (await reg({ ids: PASSKEY_SCRIPTS.map((x) => x.id) }).catch(() => [])).length > 0
  if (want === have) return
  diag('passkey watch', { on: want })
  if (!want) return void (await chrome.scripting.unregisterContentScripts({ ids: PASSKEY_SCRIPTS.map((x) => x.id) }).catch(() => {}))
  await chrome.scripting.registerContentScripts(PASSKEY_SCRIPTS).catch(() => {})
  // Pages already open get them now (a request they made before this isn't seen; a reload is).
  for (const t of await chrome.tabs.query({}).catch(() => []))
    if (/^https?:/.test(t.url ?? '') && !t.discarded)
      for (const x of PASSKEY_SCRIPTS) await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: x.js, world: x.world, injectImmediately: true }).catch(() => {})
}

// The page is loading again (a reload, another page): a request it made is gone with it.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') void dropPrompts(tabId)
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
void syncWatch()
