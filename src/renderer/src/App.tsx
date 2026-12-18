import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { hub } from '@/lib/client'
import { openInEditor } from '@/lib/editors'
import { later } from '@/lib/later'
import { lineContext, openBranchPicker, openGeneral, openLine } from '@/lib/lines'
import { usePhone } from '@/lib/phone'
import { useBadge } from '@/lib/push'
import { togglePanelFocus, useBrowser, watchPanel } from '@/lib/browser'
import { mayLeave, toggleEditor } from '@/lib/editor'
import { useView } from '@/lib/view'
import { desktop } from '@/lib/platform'
import { matchShortcut, type Shortcut } from '@/lib/shortcuts'
import { toggleLines, toggleRail } from '@/components/PanelControls'
import { closePane, cycleSession, dismissToast, railLines, showSession, splitPane, toast, useStore } from '@/lib/store'
import { Approvals } from './components/Approvals'
import { Mobile } from './components/Mobile'
import { Pairing } from './components/Pairing'
import { openActivity } from './components/Activity'
import { PeoplePicker } from './components/People'
import { SigninHint } from './components/SigninHint'
import { Listening, usePushToTalk } from './components/Voice'
import { loadPhoneParts } from './components/phone/parts'

// The first screen never waits for these: a phone has no use for the window's layout at all, and what
// opens over the lines comes right after them.
export const Desktop = later(() => import('./components/Desktop').then((m) => m.Desktop))
const Overlays = later(() => import('./components/Overlays').then((m) => m.Overlays))

export function App() {
  const conn = useStore((s) => s.conn)
  const choosing = useStore((s) => s.hub !== null && !s.me && s.people.length > 0)
  const isNarrow = usePhone()
  const { rest, asked } = useRest(isNarrow)
  const motionOn = useStore((s) => s.ui.motion)
  useShortcuts()
  useUpdates()
  useFocusReporting()
  usePushToTalk()
  useBadge()

  if (conn === 'unpaired') return <Pairing stale />

  return (
    <MotionConfig reducedMotion={motionOn ? 'user' : 'always'}>
      {choosing ? <PeoplePicker /> : isNarrow ? <Mobile /> : <Desktop />}
      {!choosing && (
        <>
          {rest && <Overlays missing={(retry) => <NoOverlays asked={asked} retry={retry} />} />}
          <Listening />
          <Approvals />
        </>
      )}
      <SigninHint />
      <Floats />
    </MotionConfig>
  )
}

/**
 * Whether to fetch the rest of the app: once the lines are on screen and there's a quiet moment, or as
 * soon as something in it is opened. Fetched whole, so nothing is missing later, when the connection
 * drops or a newer version has taken this one's files away.
 */
function useRest(phone: boolean): { rest: boolean; asked: boolean } {
  const [quiet, setQuiet] = useState(false)
  const ready = useStore((s) => s.hub !== null)
  const asked = useStore((s) => !!(s.palette || s.settings || s.guide || s.help || s.activity || s.branchPicker || s.childrenOf || s.deleteChatOf || s.removedOpen || s.shots || s.preview || s.screen) || s.history !== null)
  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => {
      setQuiet(true)
      if (phone) loadPhoneParts()
    }, 300)
    return () => clearTimeout(t)
  }, [ready, phone])
  return { rest: quiet || asked, asked }
}

/** They couldn't be fetched. Opening something tries again; if that fails too, it says so and lets go of what was opened. */
function NoOverlays({ asked, retry }: { asked: boolean; retry: () => void }) {
  const early = useRef(asked)
  useEffect(() => {
    if (!asked) return void (early.current = false)
    if (!early.current) return retry()
    useStore.setState({ palette: null, settings: null, guide: null, help: false, history: null, activity: null, branchPicker: null, childrenOf: null, deleteChatOf: null, removedOpen: false, shots: null, preview: null })
    toast('That part of Switchboard couldn’t be loaded. Check the connection, or reload.', 'error', { label: 'Reload', run: () => location.reload() })
  }, [asked, retry])
  return null
}

/** The desktop app downloaded an update: remember it for the banner. */
function useUpdates(): void {
  useEffect(() => {
    document.documentElement.dataset.motion = useStore.getState().ui.motion ? 'on' : 'off'
    if (!desktop) return
    const apply = (u: { status: string; version?: string; rollback?: boolean }): void => {
      if (u.status === 'ready' && !u.rollback) useStore.setState({ update: { kind: 'restart', version: u.version } })
    }
    void desktop.updates.state().then(apply)
    return desktop.updates.onChange(apply)
  }, [])
}

/**
 * A quiet bar when a new version is ready. Never forces anything: lines keep running in the
 * hub either way, and a downloaded update installs on its own the next time you quit.
 */
function UpdateBar() {
  const update = useStore((s) => s.update)
  const show = useStore((s) => s.ui.updateBanner)
  const busy = useStore((s) => Object.values(s.sessions).filter((x) => x.state === 'working').length)
  if (!update || !show) return null
  const later = (): void => useStore.setState({ update: null })
  return (
    <motion.div className="update-bar pointer-events-auto" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }} role="status">
      <span className="h-1.5 w-1.5 flex-none rounded-full bg-flame shadow-[0_0_8px_var(--color-flame)] phone:hidden" />
      {update.kind === 'reload' ? (
        <span className="phone:basis-full phone:pr-2">Switchboard {update.version} is running on the computer. Reload to use it.</span>
      ) : (
        <span className="phone:basis-full phone:pr-2">
          Switchboard {update.version} is ready.{' '}
          <span className="text-fog">{busy ? `${busy} line${busy === 1 ? ' is' : 's are'} working; they keep running.` : 'Your lines keep running.'}</span>
        </span>
      )}
      <button className="btn btn-ghost !h-7 !text-[0.78125rem] phone:ml-auto phone:!h-11 phone:!text-[0.9375rem]" onClick={later}>
        Later
      </button>
      <button className="btn btn-primary !h-7 !text-[0.78125rem] phone:!h-11 phone:!text-[0.9375rem]" onClick={() => mayLeave() && (update.kind === 'reload' ? location.reload() : void desktop?.updates.install())}>
        {update.kind === 'reload' ? 'Reload' : 'Restart now'}
      </button>
    </motion.div>
  )
}

function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = matchShortcut(e)
      if (!s || !useStore.getState().me) return
      e.preventDefault()
      e.stopPropagation()
      run(s)
    }
    /** `inPage`: pressed while the browser panel's page had the keyboard. */
    const run = (s: Shortcut, inPage = false): void => {
      if (!useStore.getState().me) return
      const st = useStore.getState()
      const profiles = st.profiles.filter((p) => p.enabled)
      switch (s.a) {
        case 'new':
          void openLine()
          break
        case 'general':
          void openGeneral(undefined, st.focused)
          break
        case 'research':
          useStore.setState({ palette: st.palette === 'research' ? null : 'research' })
          break
        case 'profile': {
          const p = profiles[s.n - 1]
          if (p) void openLine(p.id)
          break
        }
        case 'goto': {
          const target = railLines(true)[s.n - 1]
          if (target) showSession(target.id)
          break
        }
        case 'palette':
          useStore.setState({ palette: st.palette === 'all' ? null : 'all' })
          break
        case 'projects':
          useStore.setState({ palette: st.palette === 'projects' ? null : 'projects' })
          break
        case 'editor': {
          // The focused line's project, else the launcher's Start in project.
          const id = st.panes[st.focused]
          const ctx = lineContext()
          if (id) openInEditor({ sessionId: id })
          else if (ctx.projectId) openInEditor({ projectId: ctx.projectId })
          else useStore.setState({ palette: 'projects' })
          break
        }
        case 'settings':
          useStore.setState({ settings: st.settings ? null : st.hub?.local ? 'setup' : 'terminal' })
          break
        case 'history':
          useStore.setState({ history: st.history === null ? '' : null })
          break
        case 'branch': {
          const id = st.panes[st.focused]
          openBranchPicker(id ? st.sessions[id] : undefined)
          break
        }
        case 'handoff':
          useStore.setState({ palette: 'continue' })
          break
        case 'duplicate': {
          // Same agent, same project; with Alt, it starts with a copy of this line's conversation.
          const id = st.panes[st.focused]
          const line = id ? st.sessions[id] : undefined
          if (!line) break
          void hub.duplicate(line.id, s.fork, st.focused).then((nid) => nid && toast(s.fork ? `Opened a copy of @${line.name}'s conversation` : `Opened another ${line.title} line`))
          break
        }
        case 'mention':
          useStore.setState({ palette: 'mention' })
          break
        case 'activity':
          openActivity()
          break
        case 'window':
          void desktop?.newWindow()
          break
        case 'browser':
          togglePanelFocus(inPage)
          break
        case 'files':
          toggleEditor()
          break
        case 'rail':
          toggleRail()
          break
        case 'wide':
          toggleLines()
          break
        case 'split':
          splitPane()
          break
        case 'closePane':
          closePane()
          break
        case 'next':
          cycleSession(1)
          break
        case 'prev':
          cycleSession(-1)
          break
        case 'help':
          useStore.setState({ help: !st.help })
          break
      }
    }
    // Capture phase: app shortcuts win over the focused terminal.
    window.addEventListener('keydown', onKey, true)
    const offFocus = desktop?.onFocusSession((id) => showSession(id))
    const offPanel = watchPanel(run)
    return () => {
      offPanel?.()
      window.removeEventListener('keydown', onKey, true)
      offFocus?.()
    }
  }, [])
}

/** Tell the hub which line this device is looking at, so it doesn't ring for a line you're watching. */
function useFocusReporting(): void {
  // Hidden behind a panel, a line isn't being looked at: it may ring.
  const away = useView((s) => s.lines)
  const inPane = useStore((s) => s.panes[s.focused] ?? null)
  const focusedId = away ? null : inPane
  // With the keyboard in the browser panel's page you're still looking at the lines beside it.
  const inPanel = useBrowser((s) => !!s.page?.focused)
  const windowFocused = useStore((s) => s.windowFocused) || inPanel
  const hidden = useStore((s) => s.windowHidden)
  const conn = useStore((s) => s.conn)

  useEffect(() => {
    const update = (): void => useStore.setState({ windowFocused: document.hasFocus() && !document.hidden, windowHidden: document.hidden })
    const wake = (): void => {
      update()
      if (!document.hidden) hub.wake()
    }
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    const off = desktop?.onWindowFocus(update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      off?.()
    }
  }, [])

  useEffect(() => {
    if (conn === 'open') hub.focus(focusedId, windowFocused, hidden)
  }, [focusedId, windowFocused, hidden, conn])
}

/** What floats over the bottom of the window, one above the other: short notes, and a new version waiting. */
function Floats() {
  return (
    <div className="floats pointer-events-none fixed right-[var(--panel-w)] bottom-5 left-0 z-[60] flex flex-col items-center gap-2 px-4 pb-[env(safe-area-inset-bottom)]">
      <Toasts />
      <UpdateBar />
    </div>
  )
}

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div role="status" aria-live="polite" className="flex w-full flex-col items-center gap-2">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, transition: { duration: 0.15 } }}
            transition={{ duration: 0.26, ease: [0.23, 1, 0.32, 1] }}
            className={`toast pointer-events-auto flex max-w-[460px] items-center gap-3 rounded-[11px] px-4 py-2.5 text-[0.8125rem] shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)] ${t.tone === 'error' ? 'bg-raise-2 text-danger' : 'bg-raise-2 text-chalk'}`}
          >
            <span>{t.text}</span>
            {t.action && (
              <button
                className="-my-1 -mr-1.5 rounded-[7px] px-2 py-1 text-[0.78125rem] font-medium text-flame hover:bg-raise"
                onClick={() => {
                  t.action!.run()
                  dismissToast(t.id)
                }}
              >
                {t.action.label}
              </button>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
