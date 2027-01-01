import {
  CLOSE_UNAUTHORIZED,
  type ActivityEntry,
  type BrowserMode,
  type BrowserSites,
  type ClientMsg,
  type GitRefs,
  type HistoryHit,
  type ChatInfo,
  type ChatRef,
  type DeleteChats,
  type DeletePlan,
  type DeleteResult,
  type ChildLine,
  type RemovedLine,
  type MemoryInfo,
  type PerfMode,
  type PerfOn,
  type PerfState,
  type SystemSpecs,
  type StorageRow,
  type PushDevice,
  type MachineInfo,
  type TailnetWarning,
  type SendJob,
  type ExitState,
  type HomeRoutesState,
  type SshHost,
  type SetupReport,
  type SetupSummary,
  type ChatGlance,
  type HistoryPage,
  type HubMsg,
  type PasskeyAssertion,
  type PasskeyOptions,
  type Profile,
  type ProjectRoot,
  type ProjectWhere,
  type RemoteMode,
  type ScreenInput,
  type StreamSignal,
  type SetupState,
  type SharedTool,
  type DropItem,
  type DropKeyInfo,
  type ServedModel
} from '@shared/protocol'
import type { HubTarget } from './hubs'
import type { Openable } from '@shared/openables'
import type { FileEntry, FileRead, FileSaved, FileText } from '@shared/files'
import type { RepoPage } from '@shared/repo'
import type { CursorShape } from '@shared/cursor'
import { resyncPush } from './push'
import { loadSettings, screenFit, viewerCaps } from './stream'
import { desktop } from './platform'
import { dropSession, restorePanes, showSession, toast, useStore } from './store'
import { canWsl, openWsl } from './wsl'
import { deviceInfo } from './device'
import { droppedHere, noticeDrop } from './drops'

export interface TermSink {
  size(): { cols: number; rows: number }
  snapshot(data: string, cols: number, rows: number): void
  data(d: string): void
  /** Another device set the line's size. */
  resized?(cols: number, rows: number): void
}

const LAST_PERSON = 'sb.person'
/** A connection still not made by now won't be: the network changed under it, or the computer sleeps. */
const CONNECT_MS = 8000
/** Nothing heard for this long: worth asking whether the hub is still there. */
const QUIET_MS = 5000

/** The screen is open and not showing, with no answer that ends it: once connected again, ask for it. */
export const waitsForScreen = (s: { open: boolean; viewing: boolean; error?: string } | null | undefined): boolean => !!s?.open && !s.viewing && !s.error
/** How long it may take to answer that, and how long a new connection may take before we say it failed. */
const ANSWER_MS = 2500
const REOPEN_MS = 8000

/** One WebSocket to the active hub. Reconnects on its own and re-attaches open terminals. */
class HubClient {
  private ws: WebSocket | null = null
  private target: HubTarget | null = null
  private sinks = new Map<string, TermSink>()
  private retry = 0
  private timer?: ReturnType<typeof setTimeout>
  private rid = 0
  private waiters = new Map<number, { pane?: number; resolve: (v: unknown) => void }>()
  private lastFocus = ''
  /** Gives up on a connection that isn't made, or that went silent. */
  private giveUp?: ReturnType<typeof setTimeout>
  /** When this connection was started, and when the hub last said something on it. */
  private began = 0
  private heard = 0
  /** Which try this is: one that was overtaken while it waited leaves no second connection behind. */
  private turn = 0
  private firstVersion?: string
  /** Remote-screen frames go here. */
  onFrame: ((jpeg: Blob) => void) | null = null
  /** Where the shared computer's pointer is (fractions of the monitor); kept out of the store, it changes 30 times a second. */
  onCursor: ((x: number, y: number) => void) | null = null
  /**
   * The shared computer's pointer shape, and whether it's blank for Direct mouse mode (an app that
   * can blank it always says, so `hidden` undefined means one that can't). For the PC viewer's own pointer.
   */
  onPointer: ((p: { shape?: CursorShape; hidden?: boolean }) => void) | null = null

  connect(target: HubTarget): void {
    this.target = target
    this.leave()
    useStore.setState({ hubId: target.id, hubName: target.name, sessions: {}, levels: {}, hub: null, me: null, people: [], projects: null, panes: [null], focused: 0 })
    void this.open()
  }

  /** This window talks to the hub on its own computer (so files can open in their own apps). */
  get isLocal(): boolean {
    return this.target?.id === 'local'
  }

  /** Links, files and folders in a line's output, most recent first. */
  openables(id: string): Promise<Openable[] | null> {
    return this.request((rid) => ({ t: 'openables', rid, id }))
  }
  /** The path or link the user clicked in a line's terminal, if it exists. */
  openPath(id: string, text: string): Promise<Openable[] | null> {
    return this.request((rid) => ({ t: 'openPath', rid, id, text }))
  }
  /** The web page of the git remote a line's folder has. */
  repo(id: string): Promise<RepoPage | null> {
    return this.request((rid) => ({ t: 'repo', rid, id }))
  }
  /** A line's folder, as this computer's programs open it. */
  folder(id: string): Promise<string | null> {
    return this.request((rid) => ({ t: 'folder', rid, id }))
  }
  // The file editor (lib/editor.ts): paths are below the line's own folder.
  files(id: string, path: string): Promise<FileEntry[] | null> {
    return this.request((rid) => ({ t: 'files', rid, id, path }))
  }
  fileIndex(id: string): Promise<string[] | null> {
    return this.request((rid) => ({ t: 'fileIndex', rid, id }))
  }
  fileRead(id: string, path: string, known?: string): Promise<FileRead | null> {
    return this.request((rid) => ({ t: 'fileRead', rid, id, path, known }))
  }
  fileSave(id: string, path: string, f: Pick<FileText, 'text' | 'eol' | 'enc'> & { base: string | null }): Promise<FileSaved | null> {
    return this.request((rid) => ({ t: 'fileSave', rid, id, path, ...f }))
  }
  /** A found file, served sandboxed to this signed-in device. */
  fileUrl(sessionId: string, item: Openable, download = false): string {
    const k = encodeURIComponent(useStore.getState().hub?.ticket ?? '')
    return `${this.httpBase}/file/${sessionId}/${item.id}/${encodeURIComponent(item.name)}?k=${k}${download ? '&dl=1' : ''}`
  }

  /** The URL images are served from (`/shot/...`), on the same host as the socket. */
  get httpBase(): string {
    return (this.target?.url ?? '').replace(/^ws/, 'http').replace(/\/ws$/, '')
  }

  private async open(): Promise<void> {
    let t = this.target
    if (!t) return
    const turn = ++this.turn
    this.began = Date.now()
    useStore.setState({ conn: 'connecting' })
    // This computer's hub may have restarted on another port: ask the app again.
    if (t.id === 'local' && desktop) {
      try {
        const c = await desktop.connection()
        if (turn !== this.turn) return
        t = this.target = { ...t, url: c.url, token: c.token }
      } catch {
        return turn === this.turn ? this.scheduleRetry() : undefined
      }
    }
    this.dropWaiting()
    const ws = new WebSocket(`${t.url}?t=${encodeURIComponent(t.token)}`)
    ws.binaryType = 'blob'
    this.ws = ws
    this.giveUpIn(CONNECT_MS, () => {
      this.leave()
      this.scheduleRetry()
    })
    ws.onopen = () => {
      if (ws !== this.ws) return
      clearTimeout(this.giveUp)
      this.retry = 0
      this.lastFocus = ''
    }
    ws.onmessage = (e) => {
      if (ws !== this.ws) return
      this.heard = Date.now()
      if (e.data instanceof Blob) return this.onFrame?.(e.data)
      try {
        this.onMessage(JSON.parse(e.data as string) as HubMsg)
      } catch (err) {
        console.error('[switchboard] bad message', err)
      }
    }
    ws.onclose = (e) => {
      // A challenge belongs to the socket it was asked on: after this one closes it's worthless.
      useStore.setState({ passkeyOffer: null })
      if (ws !== this.ws) return
      clearTimeout(this.giveUp)
      this.dropWaiting()
      if (e.code === CLOSE_UNAUTHORIZED) return useStore.setState({ conn: 'unpaired' })
      this.scheduleRetry()
    }
  }

  /** The connection is gone and its answers with it: whoever waits for one hears so, instead of never. */
  private dropWaiting(): void {
    if (!this.waiters.size) return
    const waiting = [...this.waiters.values()]
    this.waiters.clear()
    this.progress.clear()
    for (const w of waiting) w.resolve(null)
  }

  private scheduleRetry(): void {
    useStore.setState({ conn: 'offline' })
    this.screenGone()
    const delay = Math.min(8000, 400 * 2 ** this.retry++)
    this.timer = setTimeout(() => void this.open(), delay)
  }

  /**
   * Back in view, or on a network again. A phone that slept or changed networks keeps a connection
   * that looks open and never says another word: ask something, and start over without an answer.
   */
  wake(): void {
    const { conn } = useStore.getState()
    if (conn === 'offline' || (conn === 'connecting' && Date.now() - this.began > ANSWER_MS)) this.startOver()
    else if (conn === 'open' && Date.now() - this.heard > QUIET_MS) void this.refresh(false)
  }

  private refreshing?: Promise<boolean>
  /**
   * Get your lines again, over a new connection when this one doesn't answer. Resolves to whether that
   * worked. `asked`: by you, so a hub too old to send them again gets a new connection for it.
   */
  refresh(asked = true): Promise<boolean> {
    return (this.refreshing ??= this.resync(asked).finally(() => (this.refreshing = undefined)))
  }

  private async resync(asked: boolean): Promise<boolean> {
    const s = useStore.getState()
    const sends = (s.hub?.api ?? 1) >= 8
    const ws = this.ws
    if (s.conn === 'open' && s.me && (sends || !asked)) {
      const since = Date.now()
      const after = (ms: number): Promise<null> => new Promise((r) => setTimeout(() => r(null), ms))
      const answer = sends ? this.ask((rid) => ({ t: 'refresh', rid })) : null
      if (!answer) this.send({ t: 'pushDevices', rid: ++this.rid })
      if (await Promise.race([...(answer ? [answer] : []), after(ANSWER_MS)])) return true
      // Something came, only not all of it yet: slow, and not gone.
      if (ws === this.ws && this.heard > since && (!answer || (await Promise.race([answer, after(REOPEN_MS)])))) return true
    }
    // Unless another one took its place while this waited.
    if (ws === this.ws) this.startOver()
    if (useStore.getState().conn === 'open') return true
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(end)
        off()
        resolve(ok)
      }
      const end = setTimeout(() => done(false), REOPEN_MS)
      const off = useStore.subscribe((st) => st.conn === 'open' && done(true))
    })
  }

  /** The connection to the hub went: the hub ends the screen with it, so it's asked for again once back (`resumeScreen`). */
  private screenGone(): void {
    const s = useStore.getState().screen
    if (s) useStore.setState({ screen: { ...s, viewing: false, resuming: s.open && !s.error } })
  }

  private startOver(): void {
    this.leave()
    this.screenGone()
    this.retry = 0
    void this.open()
  }

  /** Let go of the connection; whatever it still says goes unheard. */
  private leave(): void {
    clearTimeout(this.timer)
    clearTimeout(this.giveUp)
    const old = this.ws
    this.ws = null
    old?.close()
    this.dropWaiting()
  }

  private giveUpIn(ms: number, then: () => void): void {
    clearTimeout(this.giveUp)
    this.giveUp = setTimeout(then, ms)
  }

  /** Progress callbacks for long requests (sending your setup to another machine). */
  private progress = new Map<number, (text: string) => void>()

  private settle(rid: number | undefined, v: unknown): void {
    if (rid === undefined) return
    this.waiters.get(rid)?.resolve(v)
    this.waiters.delete(rid)
  }

  /** Where a paused line's conversation left off (hub API 12); null when there's nothing, or no connection. */
  chatGlance(id: string): Promise<ChatGlance | null> {
    if (useStore.getState().conn !== 'open') return Promise.resolve(null)
    return this.request<ChatGlance | null>((rid) => ({ t: 'chatGlance', rid, id }))
  }

  /** A request the hub answers with `done` (message, optional line id) or an `error` with the same rid. */
  ask = (build: (rid: number) => ClientMsg): Promise<{ message?: string; id?: string; needsPin?: boolean } | null> => this.request(build)

  private request<T>(build: (rid: number) => ClientMsg): Promise<T | null> {
    if (useStore.getState().conn !== 'open') {
      toast("The hub is offline. Try again in a moment.", 'error')
      return Promise.resolve(null)
    }
    const rid = ++this.rid
    return new Promise((resolve) => {
      this.waiters.set(rid, { resolve: resolve as (v: unknown) => void })
      this.send(build(rid))
    })
  }

  private onMessage(m: HubMsg): void {
    switch (m.t) {
      case 'welcome': {
        // The hub came back on a newer version than the one that served this page: offer a reload.
        this.firstVersion ??= m.hub.version
        if (m.hub.version !== this.firstVersion && !desktop) useStore.setState({ update: { kind: 'reload', version: m.hub.version } })
        const sessions = Object.fromEntries(m.sessions.map((s) => [s.id, s]))
        const st = useStore.getState()
        const samePerson = st.me?.id === m.me?.id && st.hub !== null
        useStore.setState({
          conn: 'open',
          hub: m.hub,
          people: m.people,
          me: m.me,
          agents: m.agents,
          profiles: m.profiles,
          defaultProfileId: m.defaultProfileId,
          sessions,
          pinError: null,
          // A new connection (or a new sign-in) needs a challenge of its own.
          passkeyOffer: null
        })
        if (m.me) localStorage.setItem(LAST_PERSON, m.me.id)
        // First run on the hub computer: the setup guide, then Setup, so a new person installs and signs in.
        if (m.me?.admin && m.hub.local && !localStorage.getItem('sb.setupSeen')) {
          localStorage.setItem('sb.setupSeen', '1')
          useStore.setState({ guide: { first: true } })
        }
        if (m.me && m.hub.ticket) sessionStorage.setItem('sb.ticket', m.hub.ticket)
        if (!samePerson) restorePanes()
        else useStore.setState({ panes: st.panes.map((p) => (p && sessions[p] ? p : null)) })
        openLineFromHash()
        if (m.me) void resyncPush()
        if (m.me && (m.hub.api ?? 1) >= 14) this.send({ t: 'drops' })
        else useStore.setState({ drops: null })
        if (m.me?.admin && (m.hub.api ?? 1) >= 17) this.send({ t: 'sends', rid: 0 })
        else useStore.setState({ sends: [] })
        // Watching the screen, or waiting for it, when the connection went (a phone that slept, or
        // Try again pressed while offline): ask for it again. Not after an answer like "not allowed".
        if (m.me?.admin && samePerson && waitsForScreen(useStore.getState().screen)) this.resumeScreen()
        if (m.me) for (const [id, sink] of this.sinks) if (sessions[id]) this.send({ t: 'attach', id, ...sink.size() })
        // Several people: come back as the last one, unless they use a PIN.
        if (!m.me && m.people.length > 1) {
          const last = m.people.find((p) => p.id === localStorage.getItem(LAST_PERSON))
          if (last && sessionStorage.getItem('sb.chose') === last.id) this.send({ t: 'signIn', personId: last.id, ticket: sessionStorage.getItem('sb.ticket') ?? undefined })
        }
        return
      }
      case 'hub':
        useStore.setState({ hub: m.hub })
        return
      case 'people':
        useStore.setState({ people: m.people, me: m.me })
        return
      case 'profiles':
        useStore.setState({ profiles: m.profiles, defaultProfileId: m.defaultProfileId, agents: m.agents })
        return
      case 'projects':
        useStore.setState({ projects: m.projects })
        return
      case 'discovery':
        useStore.setState({ discovery: m.state })
        return
      case 'sessions':
        useStore.setState({ sessions: Object.fromEntries(m.sessions.map((s) => [s.id, s])) })
        return
      case 'session':
        useStore.setState((st) => ({ sessions: { ...st.sessions, [m.session.id]: m.session } }))
        return
      case 'approvals':
        useStore.setState({ approvals: m.list })
        return
      case 'usage':
        useStore.setState({ usage: m.list })
        return
      case 'gone':
        this.sinks.delete(m.id)
        dropSession(m.id)
        return
      case 'pulse':
        useStore.setState((st) => ({ levels: { ...st.levels, ...m.levels } }))
        return
      case 'snapshot':
        this.sinks.get(m.id)?.snapshot(m.data, m.cols, m.rows)
        return
      case 'size':
        this.sinks.get(m.id)?.resized?.(m.cols, m.rows)
        return
      case 'out':
        this.sinks.get(m.id)?.data(m.data)
        return
      case 'created': {
        const w = this.waiters.get(m.rid)
        this.waiters.delete(m.rid)
        showSession(m.id, w?.pane)
        w?.resolve(m.id)
        return
      }
      case 'sent':
        return this.settle(m.rid, { id: m.id, name: m.name })
      case 'chatGlance':
        return this.settle(m.rid, m.glance)
      case 'history':
        return this.settle(m.rid, { hits: m.hits, more: m.more })
      case 'historyPage':
        return this.settle(m.rid, m.page)
      case 'chatFeed':
        return this.onFeed?.(m)
      case 'chats':
        return this.settle(m.rid, { chats: m.chats, partial: !!m.partial })
      case 'deletePlan':
        return this.settle(m.rid, m.plan)
      case 'chatsDeleted':
        return this.settle(m.rid, m.result)
      case 'linesForgotten':
        return this.settle(m.rid, { count: m.count, lines: m.lines })
      case 'children':
        return this.settle(m.rid, m.children)
      case 'removed':
        return this.settle(m.rid, m.lines)
      case 'drops':
        useStore.setState({ drops: m.items })
        if (m.added && !droppedHere(m.added)) noticeDrop(m.added)
        if (m.rid) this.settle(m.rid, m.items)
        return
      case 'sends': {
        // Said once, as each one ends; the list under Machines keeps only what's still going.
        const before = new Map(useStore.getState().sends.map((j) => [j.id, j.state]))
        for (const j of m.jobs) {
          const was = before.get(j.id)
          if (!was || was === j.state) continue
          if (j.state === 'sent') toast(j.via === 'taildrop' ? `Sent ${j.name} to ${j.to} with Taildrop` : `${j.name} is in ${j.to}’s Inbox`, 'info')
          else if (j.state === 'failed') toast(`${j.name} didn’t reach ${j.to}: ${j.error ?? 'it stopped'}`, 'error')
        }
        useStore.setState({ sends: m.jobs })
        if (m.rid) this.settle(m.rid, m.jobs)
        return
      }
      case 'dropKeys':
        return this.settle(m.rid, { keys: m.keys, created: m.created })
      case 'broughtBack':
        return this.settle(m.rid, { ids: m.ids, missed: m.missed })
      case 'sshHosts':
        return this.settle(m.rid, m.hosts)
      case 'wslStatus':
        return this.settle(m.rid, m.status)
      case 'storage':
        return this.settle(m.rid, { rows: m.rows, message: m.message })
      case 'memory':
        return this.settle(m.rid, m.info)
      case 'resources':
        useStore.setState({ resources: m.info })
        return this.settle(m.rid, m.info)
      case 'openables':
        return this.settle(m.rid, m.items)
      case 'repo':
        return this.settle(m.rid, m.page)
      case 'folder':
        return this.settle(m.rid, m.path)
      case 'specs':
        return this.settle(m.rid, m.specs)
      case 'logs':
        return this.settle(m.rid, m.lines)
      case 'perf':
        return this.settle(m.rid, { state: m.state, message: m.message })
      case 'files':
        return this.settle(m.rid, m.entries)
      case 'fileIndex':
        return this.settle(m.rid, m.paths)
      case 'fileRead':
        return this.settle(m.rid, m.file)
      case 'fileSaved':
        return this.settle(m.rid, m.result)
      case 'pushDevices':
        if (m.rid) this.settle(m.rid, m.list)
        useStore.setState({ pushDevices: m.list })
        return
      case 'machines':
        return this.settle(m.rid, { machines: m.machines, error: m.error, warnings: m.warnings, exit: m.exit, homeRoutes: m.homeRoutes })
      case 'pairRemote':
        return this.settle(m.rid, { token: m.token, error: m.error, needsPin: m.needsPin })
      case 'setupPreview':
        return this.settle(m.rid, { summary: m.summary, error: m.error })
      case 'setupProgress':
        return this.progress.get(m.rid)?.(m.text)
      case 'sendSetup':
        this.progress.delete(m.rid)
        return this.settle(m.rid, { report: m.report, error: m.error, needsPin: m.needsPin })
      case 'remoteModels':
        return this.settle(m.rid, { url: m.url, label: m.label, models: m.models })
      case 'gitRefs':
        return this.settle(m.rid, m.refs)
      case 'gitDone':
        return this.settle(m.rid, { message: m.message, id: m.id })
      case 'setup':
        return this.settle(m.rid, m.setup)
      case 'done':
        if (m.id && /^[0-9a-f]{10}$/.test(m.id)) showSession(m.id)
        return this.settle(m.rid, { message: m.message, id: m.id, held: m.held, needsPin: m.needsPin })
      case 'activity': {
        if (m.rid !== undefined) return this.settle(m.rid, m.entries)
        // Live entries: prepend while the timeline is open.
        const open = useStore.getState().activity
        if (open) useStore.setState({ activity: m.all ? m.entries : [...m.entries, ...open].slice(0, 300) })
        return
      }
      case 'shot':
        toast(`@${m.name} attached a screenshot`, 'info', { label: 'View', run: () => useStore.setState({ shots: { sessionId: m.id, shotId: m.shot.id } }) })
        return
      case 'attention':
        if (useStore.getState().ui.notifications && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          const n = new Notification(`${m.title} needs you`, { body: m.note || 'Finished. Waiting for you.', tag: m.id })
          n.onclick = () => {
            void desktop?.show()
            window.focus()
            showSession(m.id)
          }
        }
        return
      case 'notice':
        // WSL stopped answering: the admin at the computer can restart it from the notice.
        if (m.action === 'wsl' && canWsl()) toast(m.message.replace(/ Settings → Projects says how to fix it\.$/, ''), 'info', { label: 'Restart WSL…', run: () => openWsl('restart') })
        else toast(m.message)
        return
      case 'signInFailed':
        // A refused passkey used its challenge up: the page asks for a fresh one before the next try.
        useStore.setState({ pinError: m.message, ...(m.passkey ? { passkeyOffer: null } : {}) })
        return
      case 'passkeyChallenge':
        useStore.setState({ passkeyOffer: { personId: m.personId, options: m.options, error: m.error, at: Date.now() } })
        return
      case 'passkeyCreate':
        return this.settle(m.rid, { options: m.options, error: m.error })
      case 'screenCursor':
        this.onPointer?.({ shape: m.shape, hidden: m.hidden })
        return this.onCursor?.(m.x, m.y)
      case 'screenSignal':
        return this.onSignal?.(m.s)
      case 'screen': {
        const cur = useStore.getState().screen
        useStore.setState({
          screen: {
            open: cur?.open ?? m.viewing,
            viewing: m.viewing,
            control: m.control,
            error: m.error,
            displays: m.displays ?? cur?.displays,
            display: m.display ?? cur?.display,
            rtc: m.rtc,
            audio: m.audio,
            pads: m.pads,
            secure: m.secure,
            guarded: m.guarded,
            passkeys: m.passkeys,
            dismiss: m.dismiss,
            clip: m.viewing ? cur?.clip : undefined,
            // Still coming back: the hub's "stopped" for the old connection isn't the end.
            resuming: !m.viewing && !m.error && cur?.resuming ? true : undefined
          }
        })
        return
      }
      case 'screenDismissed':
        // Closed: the notice goes by itself when the computer says nothing protected is in front.
        if (m.error) toast(m.error, 'error')
        else if (!m.closed) toast('Windows’ dialog was already gone, or didn’t close. Try again, or answer it at the computer.')
        return
      case 'screenClip': {
        const cur = useStore.getState().screen
        if (cur) useStore.setState({ screen: { ...cur, clip: { text: m.text, files: m.files, at: Date.now() } } })
        return
      }
      case 'error':
        toast(m.message, 'error')
        if (m.rid !== undefined) this.settle(m.rid, null)
        return
    }
  }

  send(m: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m))
  }

  // ── Profiles ───────────────────────────────────────────────────────────────

  signIn(personId: string, pin?: string): void {
    sessionStorage.setItem('sb.chose', personId)
    useStore.setState({ pinError: null })
    this.send({ t: 'signIn', personId, pin })
  }
  signOut(): void {
    sessionStorage.removeItem('sb.chose')
    sessionStorage.removeItem('sb.ticket')
    for (const id of this.sinks.keys()) this.send({ t: 'detach', id })
    this.sinks.clear()
    this.send({ t: 'signOut' })
  }
  savePerson = (person: { id?: string; name: string; color: string; shareHistory?: boolean }): void => this.send({ t: 'savePerson', person })
  removePerson = (personId: string): void => this.send({ t: 'removePerson', personId })
  setPin = (pin: string | null, current?: string): void => this.send({ t: 'setPin', pin, current })

  // ── Passkeys (Face ID) ─────────────────────────────────────────────────────

  /** Asks the hub for a sign-in challenge now, so a tap can open Face ID right away. */
  passkeyChallenge = (personId: string): void => this.send({ t: 'passkeyChallenge', personId })
  signInPasskey(personId: string, passkey: PasskeyAssertion): void {
    sessionStorage.setItem('sb.chose', personId)
    useStore.setState({ pinError: null })
    this.send({ t: 'signIn', personId, passkey })
  }
  passkeyStart = (pin: string): Promise<{ options?: PasskeyOptions; error?: string } | null> => this.request((rid) => ({ t: 'passkeyStart', rid, pin }))
  passkeyAdd = (credential: { id: string; attestationObject: string; clientDataJSON: string }): Promise<{ options?: PasskeyOptions; error?: string } | null> =>
    this.request((rid) => ({ t: 'passkeyAdd', rid, credential }))
  passkeyRemove = (id: string, pin: string): void => this.send({ t: 'passkeyRemove', id, pin })

  // ── Terminals ──────────────────────────────────────────────────────────────

  attach(id: string, sink: TermSink): () => void {
    this.sinks.set(id, sink)
    this.send({ t: 'attach', id, ...sink.size() })
    return () => {
      if (this.sinks.get(id) === sink) {
        this.sinks.delete(id)
        this.send({ t: 'detach', id })
      }
    }
  }

  input(id: string, data: string): void {
    this.send({ t: 'input', id, data })
  }

  resize(id: string, cols: number, rows: number): void {
    this.send({ t: 'resize', id, cols, rows })
  }

  // ── Lines ──────────────────────────────────────────────────────────────────

  create(profileId?: string, opts: { pane?: number; cwd?: string; projectId?: string; general?: boolean; research?: boolean; prompt?: string; side?: 'local' } = {}): Promise<string | null> {
    if (useStore.getState().conn !== 'open') {
      toast("Can't open a line while the hub is offline.", 'error')
      return Promise.resolve(null)
    }
    const rid = ++this.rid
    return new Promise((resolve) => {
      this.waiters.set(rid, { pane: opts.pane, resolve: resolve as (v: unknown) => void })
      this.send({ t: 'create', rid, profileId, cwd: opts.cwd, projectId: opts.projectId, general: opts.general || undefined, research: opts.research || undefined, prompt: opts.prompt || undefined, side: opts.side, cols: 120, rows: 32 })
    })
  }

  /** A terminal on another computer, over ssh. */
  openSsh(h: SshHost, pane?: number): Promise<string | null> {
    const rid = ++this.rid
    return new Promise((resolve) => {
      this.waiters.set(rid, { pane, resolve: resolve as (v: unknown) => void })
      this.send({ t: 'openSsh', rid, host: h.host, where: h.where, cols: 120, rows: 32 })
    })
  }
  /** The computers this one's ssh config names. */
  sshHosts(): Promise<SshHost[] | null> {
    return this.request((rid) => ({ t: 'sshHosts', rid }))
  }
  sshAgents = (id: string, on: boolean): void => this.send({ t: 'sshAgents', id, on })

  /** Continue this line's work in Windows Claude Code with Claude in Chrome on. */
  runInChrome(id: string, pane?: number): Promise<string | null> {
    const rid = ++this.rid
    return new Promise((resolve) => {
      this.waiters.set(rid, { pane, resolve: resolve as (v: unknown) => void })
      this.send({ t: 'runInChrome', rid, id })
    })
  }

  /** Restart a line on the other side (Windows ⇄ WSL), opening the new one in the same pane. */
  switchSide(id: string, pane?: number, fresh = false): Promise<string | null> {
    const rid = ++this.rid
    return new Promise((resolve) => {
      this.waiters.set(rid, { pane, resolve: resolve as (v: unknown) => void })
      this.send({ t: 'switchSide', rid, id, fresh })
    })
  }

  /** Lines this one opened, also the ones that left the sidebar. */
  children(id: string): Promise<ChildLine[] | null> {
    return this.request((rid) => ({ t: 'children', rid, id }))
  }

  /** Lines that were taken off the list, newest first. */
  removed(): Promise<RemovedLine[] | null> {
    return this.request((rid) => ({ t: 'removed', rid }))
  }
  /** Put removed lines back in the list, ended. */
  bringBack(ids: string[]): Promise<{ ids: string[]; missed: number } | null> {
    return this.request((rid) => ({ t: 'bringBack', rid, ids }))
  }
  forgetRemoved(): Promise<RemovedLine[] | null> {
    return this.request((rid) => ({ t: 'forgetRemoved', rid }))
  }

  /** Forget these removed lines for good, with their last screens and what they printed (hub API 18). */
  forgetLines(ids: string[]): Promise<{ count: number; lines: RemovedLine[] } | null> {
    return this.request((rid) => ({ t: 'forgetLines', rid, ids }))
  }
  /** What deleting a chat, or a project's chats, would take (hub API 18); then delete exactly that. */
  deletePlan(what: DeleteChats): Promise<DeletePlan | null> {
    return this.request((rid) => ({ t: 'deletePlan', rid, what }))
  }
  deleteChats(plan: string, also: ChatRef[]): Promise<DeleteResult | null> {
    return this.request((rid) => ({ t: 'deleteChats', rid, plan, also }))
  }

  /** PowerShell as administrator, in its own window on the computer. Windows asks there first. */
  async adminShell(id?: string): Promise<void> {
    toast(this.isLocal ? 'Windows will ask for permission.' : 'Windows asks on the computer’s screen. To approve it from here, open that screen with Sign-in screen access on.')
    if (await this.request((rid) => ({ t: 'adminShell', rid, id }))) toast('PowerShell is open as administrator, in its own window.')
  }

  kill = (id: string): void => this.send({ t: 'kill', id })
  /** End a line to free its memory, keeping it to resume later. */
  pause = (id: string): void => this.send({ t: 'pause', id })
  pauseIdle(): Promise<Done | null> {
    return this.request((rid) => ({ t: 'pauseIdle', rid }))
  }
  restart = (id: string): void => this.send({ t: 'restart', id })
  resume = (id: string): void => this.send({ t: 'resume', id })
  /** Start several again one at a time; an older hub gets them one by one from here. */
  resumeMany = (ids: string[]): void => {
    if (!ids.length) return
    if ((useStore.getState().hub?.api ?? 1) >= 9) return this.send({ t: 'resumeMany', ids })
    ids.forEach((id, i) => setTimeout(() => this.resume(id), i * 1500))
  }
  remove = (id: string): void => this.send({ t: 'remove', id })
  rename = (id: string, title: string): void => this.send({ t: 'rename', id, title })
  /** Keep a line in the sidebar's Pinned section (hub API 13). */
  pin = (id: string, pinned: boolean): void => this.send({ t: 'pin', id, pinned })
  setName = (id: string, name: string): void => this.send({ t: 'setName', id, name })
  continueTo = (id: string, to: string): void => this.send({ t: 'continue', id, to })
  dismissLimit = (id: string): void => this.send({ t: 'dismissLimit', id })
  switchModel = (id: string): void => this.send({ t: 'switchModel', id })
  /** Your answer to a risky step. */
  approve = (id: string, allow: boolean, scope?: 'line'): void => this.send({ t: 'approve', id, allow, scope })
  /** Switchboard's Chrome extension: show or take back the pairing code, or forget a paired browser. */
  browserPair = (action: 'start' | 'cancel'): void => this.send({ t: 'browserPair', action })
  browserForget = (id: string): void => this.send({ t: 'browserForget', id })
  browserMode = (id: string, mode: BrowserMode): void => this.send({ t: 'browserMode', id, mode })
  browserSites = (id: string, sites: BrowserSites): void => this.send({ t: 'browserSites', id, sites })
  /** `id: 'ok'` in the answer: saved; else the message says what's wrong. */
  browserAlwaysAsk = (list: string[] | null): Promise<{ message?: string; id?: string } | null> => this.request((rid) => ({ t: 'browserAlwaysAsk', rid, list }))
  removeShot = (id: string, shotId: string): void => this.send({ t: 'removeShot', id, shotId })

  /** A line's live conversation arrives here (lib/feed.ts). */
  onFeed: ((m: Extract<HubMsg, { t: 'chatFeed' }>) => void) | null = null

  /** Type a message into a line's agent, with files already uploaded to it. Null when it was turned down. */
  say(id: string, text: string, files: string[], o: { voice?: boolean; brief?: boolean } = {}): Promise<{ held?: string } | null> {
    return this.request((rid) => ({ t: 'say', rid, id, text, files, ...o }))
  }
  /** Pick option `n` (1-based) of the question on a line's screen. */
  answer(id: string, n: number, label: string): Promise<{ id?: string } | null> {
    return this.request((rid) => ({ t: 'answer', rid, id, n, label }))
  }
  /** Stop what the agent is doing, like Esc at its terminal. */
  interrupt(id: string): void {
    this.input(id, '\x1b')
    // OpenCode asks for it twice.
    if (useStore.getState().sessions[id]?.kind === 'opencode') setTimeout(() => this.input(id, '\x1b'), 200)
  }

  /** Send a file to go with a message to a line. */
  upload(sessionId: string, file: File, onProgress?: (done: number) => void): Promise<{ id: string; name: string }> {
    return this.post(`/upload/${sessionId}?name=${encodeURIComponent(file.name || 'photo.jpg')}`, file, onProgress) as Promise<{ id: string; name: string }>
  }
  /** A file you sent with a message. */
  uploadUrl = (sessionId: string, id: string): string => `${this.httpBase}/upload/${sessionId}/${id}?k=${encodeURIComponent(useStore.getState().hub?.ticket ?? '')}`
  /** What was said in a recording, through the hub's speech server. */
  async transcribe(audio: Blob): Promise<string> {
    const r = await this.post(`/voice/transcribe?type=${encodeURIComponent(audio.type)}`, audio)
    return String((r as { text?: string }).text ?? '')
  }

  /** `@name message`. Resolves with the line that got it. */
  message(to: string, text: string, o: { from?: string; projectId?: string; attach?: boolean } = {}): Promise<{ id: string; name: string } | null> {
    return this.request((rid) => ({ t: 'send', rid, to, text, ...o }))
  }

  gitRefs(id: string): Promise<GitRefs | null> {
    return this.request((rid) => ({ t: 'gitRefs', rid, id }))
  }

  gitSwitch(id: string, branch: string, o: { create?: boolean; remote?: string } = {}): Promise<{ message: string } | null> {
    return this.request((rid) => ({ t: 'gitSwitch', rid, id, branch, ...o }))
  }

  /** Open a worktree for a line's work; `move` carries the chat there. */
  gitWorktree(id: string, o: { path?: string; branch?: string; mode: 'move' | 'new' }): Promise<{ message: string; id?: string } | null> {
    return this.request((rid) => ({ t: 'gitWorktree', rid, id, ...o }))
  }

  activity(): Promise<ActivityEntry[] | null> {
    return this.request((rid) => ({ t: 'activity', rid }))
  }

  /** The kill switch. */
  stopAll(everyone = false): void {
    this.send({ t: 'stopAll', everyone })
  }

  historySearch(q: string, everyone = false): Promise<{ hits: HistoryHit[]; more: boolean } | null> {
    return this.request((rid) => ({ t: 'historySearch', rid, q, everyone }))
  }

  /** Past conversations (Claude Code, Codex, OpenCode); `deep` also searches inside them; `where` narrows to a project or a line's. */
  chats(q = '', deep = false, where: { projectId?: string; sessionId?: string } = {}): Promise<{ chats: ChatInfo[]; partial: boolean } | null> {
    return this.request((rid) => ({ t: 'chats', rid, q, deep, ...where }))
  }

  /** Phone notifications (Web Push): this device's subscription, your devices, a test. */
  pushSubscribe(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, device: string): void {
    this.send({ t: 'pushSubscribe', rid: 0, sub, device })
  }
  pushRemove(idOrEndpoint: string): void {
    this.send({ t: 'pushRemove', rid: 0, id: idOrEndpoint })
  }
  pushDevices(): Promise<PushDevice[] | null> {
    return this.request((rid) => ({ t: 'pushDevices', rid }))
  }
  pushTest(): void {
    this.send({ t: 'pushTest' })
  }

  /** Your agents' chats and caches on this computer; deleting answers with the new totals and a summary. */
  storage(): Promise<{ rows: StorageRow[]; message?: string } | null> {
    return this.request((rid) => ({ t: 'storage', rid }))
  }
  /** The memory caps on agents (Settings → Limits), and setting one (GB, 0 = none). */
  memory(): Promise<MemoryInfo | null> {
    return this.request((rid) => ({ t: 'memory', rid }))
  }
  setMemory(caps: { windowsGb?: number; wslGb?: number; sharedGb?: number }): Promise<MemoryInfo | null> {
    return this.request((rid) => ({ t: 'setMemory', rid, ...caps }))
  }
  /** What the hub's computer is made of. */
  specs(): Promise<SystemSpecs | null> {
    return this.request((rid) => ({ t: 'specs', rid }))
  }
  /** The newest entries of Switchboard's own logs. */
  logs(lines: number, problems = false): Promise<string[] | null> {
    return this.request((rid) => ({ t: 'logs', rid, lines, problems }))
  }
  /** Put something that went wrong in this window into the hub's log, when it's there to hear it. */
  report(text: string, level?: 'warn'): boolean {
    const s = useStore.getState()
    if (!(s.conn === 'open' && s.me && (s.hub?.api ?? 1) >= 7)) return false
    this.send({ t: 'clientLog', text, ...(level && { level }) })
    return true
  }
  perf(): Promise<{ state: PerfState; message?: string } | null> {
    return this.request((rid) => ({ t: 'perf', rid }))
  }
  /** Switch modes, or change what one does. Can take a while: the computer may ask for permission. */
  setPerf(o: { mode?: PerfMode; which?: PerfOn; items?: Record<string, boolean>; apps?: string[] }): Promise<{ state: PerfState; message?: string } | null> {
    return this.request((rid) => ({ t: 'setPerf', rid, ...o }))
  }
  watchResources(on: boolean): void {
    this.send({ t: 'watchResources', on })
  }
  purgeChats(key: string, days: number): Promise<{ rows: StorageRow[]; message?: string } | null> {
    return this.request((rid) => ({ t: 'purgeChats', rid, key, days }))
  }
  clearCaches(): Promise<{ rows: StorageRow[]; message?: string } | null> {
    return this.request((rid) => ({ t: 'clearCaches', rid }))
  }

  /** Open a past conversation in a new line, in its own folder; `into` switches that line to it when it can. */
  chatResume(c: Pick<ChatInfo, 'agent' | 'where' | 'id'>, into?: string): Promise<string | null> {
    return this.request((rid) => ({ t: 'chatResume', rid, agent: c.agent, where: c.where, id: c.id, into }))
  }

  /** Another line like this one, opened in `pane`; `fork` gives it a copy of this line's conversation. */
  duplicate(id: string, fork: boolean, pane?: number): Promise<string | null> {
    const rid = ++this.rid
    return new Promise((resolve) => {
      this.waiters.set(rid, { pane, resolve: resolve as (v: unknown) => void })
      this.send({ t: 'duplicate', rid, id, fork })
    })
  }

  /** Other computers on the tailnet, and which run Switchboard. */
  machines(fresh = false): Promise<{ machines: MachineInfo[]; error?: string; warnings?: TailnetWarning[]; exit?: ExitState; homeRoutes?: HomeRoutesState } | null> {
    return this.request((rid) => ({ t: 'machines', rid, fresh }))
  }

  /**
   * Pair another of your machines (this hub asks it over the tailnet). Without a PIN, as one of your
   * own devices on Tailscale; `needsPin` comes back when that machine wants its PIN instead.
   */
  pairRemote(url: string, pin?: string): Promise<{ token?: string; error?: string; needsPin?: boolean } | null> {
    return this.request((rid) => ({ t: 'pairRemote', rid, url, ...(pin ? { pin } : {}) }))
  }

  /** What "Send my setup to…" would send from this machine. */
  setupPreview(keys: boolean): Promise<{ summary?: SetupSummary; error?: string } | null> {
    return this.request((rid) => ({ t: 'setupPreview', rid, keys }))
  }

  /** Send this machine's skills, plugins and MCP servers to another paired Switchboard. */
  sendSetup(url: string, token: string, keys: boolean, onProgress: (text: string) => void, pin?: string): Promise<{ report?: SetupReport; error?: string; needsPin?: boolean } | null> {
    return this.request((rid) => {
      this.progress.set(rid, onProgress)
      return { t: 'sendSetup', rid, url, token, keys, ...(pin ? { pin } : {}) }
    })
  }

  /** Ask a model server (LM Studio, Ollama, any OpenAI-compatible one) which models it serves. */
  remoteProbe(url: string): Promise<{ url: string; label?: string; models: ServedModel[] } | null> {
    return this.request((rid) => ({ t: 'remoteProbe', rid, url }))
  }

  /** Load a model on an LM Studio server, in place of the one that's loaded there. */
  remoteLoad(url: string, model: string): Promise<Done | null> {
    return this.request((rid) => ({ t: 'remoteLoad', rid, url, model }))
  }

  /** Add a line that runs OpenCode on one of those models (`@qwen`). */
  remoteAdd(o: { url: string; model: string; name: string; context?: number; label?: string }): Promise<Done | null> {
    return this.request((rid) => ({ t: 'remoteAdd', rid, ...o }))
  }

  historyRead(sessionId: string, line: number): Promise<HistoryPage | null> {
    return this.request((rid) => ({ t: 'historyRead', rid, sessionId, line }))
  }

  /** `visible`: this window has the keyboard. `hidden`: nobody can see it (minimised, behind a game). */
  focus(id: string | null, visible: boolean, hidden = false): void {
    const key = `${id}|${visible}|${hidden}`
    if (key === this.lastFocus) return
    this.lastFocus = key
    this.send({ t: 'focus', id, visible, ...(hidden && { hidden }) })
  }

  // ── Remote screen ──────────────────────────────────────────────────────────

  /** Peer-to-peer stream setup from the computer being viewed. */
  onSignal: ((s: StreamSignal) => void) | null = null

  /**
   * Ask to see the computer's screen. A device that can take a peer-to-peer stream says so, with
   * its settings and codecs; `basic` asks for pictures over the hub (after a direct connection failed).
   */
  screenStart(device: { id: string; name: string }, basic = false): void {
    this.screenAsked = { device, basic }
    useStore.setState({ screen: { open: true, viewing: false, control: false } })
    this.askScreen(device, basic)
  }
  private screenAsked?: { device: { id: string; name: string }; basic: boolean }
  /**
   * The same screen again, as it was asked for: after the connection came back, or when the direct
   * stream died while the phone slept. The computer lets the same device back in without asking
   * again for a few minutes, on the monitor it was showing.
   */
  resumeScreen(): void {
    const s = useStore.getState().screen
    const asked = this.screenAsked
    if (!s?.open || !asked) return
    useStore.setState({ screen: { ...s, viewing: false, error: undefined, resuming: true } })
    this.askScreen(asked.device, asked.basic, true)
  }
  /** The direct stream didn't work, so pictures come over the hub: coming back asks for those too. */
  screenFellBack(): void {
    if (this.screenAsked) this.screenAsked.basic = true
  }
  /**
   * Reconnect, asked for by you (the pointer stuck, the picture froze): let go of every button and
   * key the computer may still hold for you, try the direct stream again, and ask for the screen
   * anew; over a new connection to the hub if this one has gone quiet.
   */
  reconnectScreen(): void {
    const s = useStore.getState().screen
    if (!s?.open || !this.screenAsked) return
    if (useStore.getState().conn === 'open') this.screenInput({ k: 'release' })
    this.screenAsked.basic = false
    if (useStore.getState().conn === 'open') {
      this.resumeScreen()
      // Gone quiet: make sure the connection is really there. If not, a new one's welcome asks again (waitsForScreen).
      if (Date.now() - this.heard > QUIET_MS) void this.refresh(false)
      return
    }
    useStore.setState({ screen: { ...s, viewing: false, error: undefined, resuming: true } })
    this.startOver()
  }
  private askScreen(device: { id: string; name: string }, basic: boolean, resume = false): void {
    void (basic ? Promise.resolve(null) : viewerCaps().catch(() => null)).then((caps) => {
      const stream = caps ? { settings: { ...loadSettings(), fit: screenFit() }, ...caps } : undefined
      this.send({ t: 'screen', action: 'start', device, stream, ...(resume ? { resume: true } : {}) })
    })
  }
  screenSignal = (s: StreamSignal): void => this.send({ t: 'screenSignal', s })
  screenStop(): void {
    this.send({ t: 'screen', action: 'stop' })
    useStore.setState({ screen: null })
  }
  screenAck = (): void => this.send({ t: 'screenAck' })
  screenPick = (display: string): void => this.send({ t: 'screenPick', display })
  /** Cancel a page's passkey request on the computer (Windows' dialog for it closes). */
  screenPasskeyCancel = (id: string): void => this.send({ t: 'screenPasskeyCancel', id })
  /** Close Windows' passkey or sign-in dialog on the computer, through Switchboard Host. */
  screenDismiss = (): void => this.send({ t: 'screenDismiss' })
  /** Tell the computer (for Activity) that input now goes through, or no longer through, Switchboard Host. */
  screenHost = (on: boolean, why?: 'guarded' | 'secure'): void => this.send({ t: 'screenHost', on, ...(why ? { why } : {}) })
  screenInput = (e: ScreenInput): void => this.send({ t: 'screenInput', e })
  /** Text from this device's clipboard onto the computer's; `paste` presses Ctrl+V there too. */
  screenClip = (text: string, paste = false): void => this.send({ t: 'screenClip', text, paste })
  /** A link that downloads a file copied on the computer (only while you're watching it). */
  clipUrl = (path: string): string => `${this.httpBase}${path}?k=${encodeURIComponent(useStore.getState().hub?.ticket ?? '')}`

  /** Sends a file to the computer being viewed (it lands in Downloads\Switchboard). Resolves to the saved name. */
  // ── The Inbox ──────────────────────────────────────────────────────────────

  /** Text for your other devices. */
  dropText = (text: string): Promise<DropItem[] | null> => this.request((rid) => ({ t: 'dropAdd', rid, text, from: deviceInfo().name, device: deviceInfo().id }))
  dropRemove = (ids: string[]): void => this.send({ t: 'dropRemove', ids })
  /** Files on their way to your other devices (hub API 17); updates come by themselves after. */
  sends = (): Promise<SendJob[] | null> => this.request((rid) => ({ t: 'sends', rid }))
  /** Inbox files to another of your devices, by its name in Machines. */
  sendDrops = (to: string, ids: string[]): Promise<{ message?: string } | null> => this.request((rid) => ({ t: 'sendDrops', rid, to, ids }))
  sendCancel = (id: string): void => this.send({ t: 'sendCancel', id })
  sendResume = (id: string): void => this.send({ t: 'sendResume', id })
  sendDismiss = (id: string): void => this.send({ t: 'sendDismiss', id })
  /** Route this computer's internet through home (an exit node), or stop. */
  /** Switch "Use Tailscale subnets" with where this computer is (off at home, on away), or stop. */
  homeRoutes = (on: boolean): Promise<{ message?: string } | null> => this.request((rid) => ({ t: 'homeRoutes', rid, on }))
  routeHome = (on: boolean, prefer?: string): Promise<{ message?: string } | null> => this.request((rid) => ({ t: 'routeHome', rid, on, prefer }))
  /** A file from this device to another of yours: uploaded to this hub, which sends it on. */
  async sendFile(to: string, file: File, onProgress?: (done: number) => void): Promise<{ id: string; via: 'switchboard' | 'taildrop' }> {
    return (await this.post(`/send-out?to=${encodeURIComponent(to)}&name=${encodeURIComponent(file.name || 'file')}`, file, onProgress)) as { id: string; via: 'switchboard' | 'taildrop' }
  }
  /** A file for your other devices, with this device's name on it. */
  async dropFile(file: File, onProgress?: (done: number) => void): Promise<{ id: string; name: string }> {
    const q = `name=${encodeURIComponent(file.name || '')}&type=${encodeURIComponent(file.type || 'application/octet-stream')}&from=${encodeURIComponent(deviceInfo().name)}&device=${encodeURIComponent(deviceInfo().id)}`
    return (await this.post(`/drops?${q}`, file, onProgress)) as { id: string; name: string }
  }
  /** Where a file in the Inbox is: shown in place, or (`download`) saved. */
  dropUrl = (it: DropItem, download = false): string =>
    `${this.httpBase}/drops/${it.id}/${encodeURIComponent(it.name ?? 'file')}?k=${encodeURIComponent(useStore.getState().hub?.ticket ?? '')}${download ? '&dl' : ''}`
  /** The address an iPhone Shortcut posts to: this hub as the phone reaches it. */
  dropEndpoint = (): string => `${this.httpBase}/drop`
  dropKeys = (): Promise<{ keys: DropKeyInfo[]; created?: { id: string; key: string } } | null> => this.request((rid) => ({ t: 'dropKeys', rid }))
  dropKeyCreate = (label: string): Promise<{ keys: DropKeyInfo[]; created?: { id: string; key: string } } | null> => this.request((rid) => ({ t: 'dropKeyCreate', rid, label }))
  dropKeyRemove = (id: string): Promise<{ keys: DropKeyInfo[] } | null> => this.request((rid) => ({ t: 'dropKeyRemove', rid, id }))

  async screenUpload(file: File, onProgress?: (done: number) => void): Promise<string> {
    return ((await this.post(`/screen/upload?name=${encodeURIComponent(file.name)}`, file, onProgress)) as { name: string }).name
  }

  /** Posts a file to the hub with this device's sign-in ticket, and resolves to its JSON answer. */
  private post(path: string, file: Blob, onProgress?: (done: number) => void): Promise<object> {
    const k = encodeURIComponent(useStore.getState().hub?.ticket ?? '')
    const url = `${this.httpBase}${path}&k=${k}`
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest()
      x.open('POST', url)
      x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
      x.onload = () => {
        let body: { error?: string } | null = null
        try {
          body = JSON.parse(x.responseText)
        } catch {
          /* not JSON */
        }
        if (x.status === 200 && body) resolve(body)
        else reject(new Error(body?.error ?? `Couldn’t send (${x.status}). Try again.`))
      }
      x.onerror = () => reject(new Error('The connection dropped while sending. Try again.'))
      // As plain text so another computer's hub needs no CORS preflight (the hub ignores the type).
      x.send(new Blob([file], { type: 'text/plain' }))
    })
  }

  // ── Settings (hub machine only) ────────────────────────────────────────────

  saveProfiles(profiles: Profile[], defaultProfileId: string): void {
    this.send({ t: 'saveProfiles', profiles, defaultProfileId })
  }
  rescan = (): void => this.send({ t: 'rescan' })
  setRemote = (enabled: boolean, mode?: RemoteMode): void => this.send({ t: 'setRemote', enabled, mode })
  resetPairing = (): void => this.send({ t: 'resetPairing' })
  setPairPin = (pin: string | null): void => this.send({ t: 'setPairPin', pin })
  saveProjectRoots = (roots: ProjectRoot[]): void => this.send({ t: 'saveProjectRoots', roots })
  /** Search the hub computer for projects; progress arrives as `discovery`. */
  discoverProjects = (): void => this.send({ t: 'discoverProjects' })
  stopDiscovery = (): void => this.send({ t: 'stopDiscovery' })
  addFoundProjects(items: { where: ProjectWhere; path: string }[]): Promise<Done | null> {
    return this.request((rid) => ({ t: 'addFoundProjects', rid, items }))
  }
  openEditor = (target: { projectId?: string; sessionId?: string }, editorId?: string): void => this.send({ t: 'openEditor', ...target, editorId })
  setAutoContinue = (on: boolean): void => this.send({ t: 'setAutoContinue', on })
  installSkills = (): void => this.send({ t: 'installSkills' })
  setOptions = (options: Extract<ClientMsg, { t: 'setOptions' }>['options']): void => this.send({ t: 'setOptions', options })

  // ── Setup ──────────────────────────────────────────────────────────────────

  setup(): Promise<SetupState | null> {
    return this.request((rid) => ({ t: 'setup', rid }))
  }
  setupRun(action: 'install' | 'login' | 'basic' | 'update', id: string, o: { where?: 'local' | 'wsl'; profileId?: string; ids?: string[] } = {}): Promise<Done | null> {
    return this.request((rid) => ({ t: 'setupRun', rid, action, id, ...o, cols: 120, rows: 32 }))
  }
  addAccount(agent: string, label?: string): Promise<Done | null> {
    return this.request((rid) => ({ t: 'addAccount', rid, agent, label }))
  }
  saveTools = (tools: SharedTool[]): void => this.send({ t: 'saveTools', tools })
  adoptTool = (id: string, agents: string[]): void => this.send({ t: 'adoptTool', id, agents })
  telegramLink(token: string): Promise<Done | null> {
    return this.request((rid) => ({ t: 'telegramLink', rid, token }))
  }
  telegramUnlink = (): void => this.send({ t: 'telegramUnlink' })
  telegramTest(): Promise<Done | null> {
    return this.request((rid) => ({ t: 'telegramTest', rid }))
  }
  /** Sign in to Tailscale or turn it on; `id` of the answer is the sign-in page, when there is one. */
  tailscaleFix(step: 'login' | 'up'): Promise<Done | null> {
    return this.request((rid) => ({ t: 'tailscaleFix', rid, step }))
  }
  /** Send a one-time pairing link to the linked Telegram chat. */
  pairInviteTelegram(): Promise<Done | null> {
    return this.request((rid) => ({ t: 'pairInviteTelegram', rid }))
  }
  localServer(action: 'start' | 'stop'): Promise<Done | null> {
    return this.request((rid) => ({ t: 'localServer', rid, action }))
  }
  sharePort(port: number, on: boolean): Promise<Done | null> {
    return this.request((rid) => ({ t: 'sharePort', rid, port, on }))
  }

  /** Rescan project folders; with `ifOlderThan`, only when the last scan is older than that (ms). */
  scanProjects = (ifOlderThan?: number): void => this.send({ t: 'scanProjects', ifOlderThan })
}

export type Done = { message?: string; id?: string }

/**
 * `…/#line=<id>` (the link in a Telegram alert) opens that line once you're signed in.
 * The hash is cleared afterwards so a reload doesn't jump back to it.
 */
export function openLineFromHash(): void {
  const id = new URLSearchParams(location.hash.slice(1)).get('line')
  if (!id) return
  const st = useStore.getState()
  if (!st.me) return // after the profile picker, the next welcome tries again
  history.replaceState(null, '', location.pathname + location.search)
  if (st.sessions[id]) showSession(id)
  else toast('That line has ended or belongs to another profile.')
}
if (typeof window !== 'undefined') window.addEventListener('hashchange', openLineFromHash)

export const hub = new HubClient()
