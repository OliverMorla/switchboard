import { useCallback, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from '../ui/motion'
import { Activity as ActivityIcon, Check, ChevronDown, ChevronRight, Eye, History as HistoryIcon, Inbox as InboxIcon, ListFilter, Plus, Search, Menu as MenuIcon } from 'lucide-react'
import { openDrops, useNewDrops } from '@/lib/drops'
import { asksYou } from '@shared/kinds'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { useHalfMinute } from '@/lib/clock'
import { kindLabel, limitLabel } from '@/lib/lines'
import { ago } from '@/lib/platform'
import { usePull } from '@/lib/pull'
import { kidsKey, needsYou, PINNED, SIDE_LABEL, type GroupTarget, type RailGroup, type RailSection, type RailSort } from '@/lib/railGroups'
import { sectionsOf, setRailView, showSession, toast, toggleRailGroup, useStore } from '@/lib/store'
import { openActivity } from '../Activity'
import { PhoneSetup } from '../PhoneSetup'
import { LineActions } from './LineActions'
import { MenuSheet } from './Menu'
import { Mark } from './Mark'
import { NewLine } from './NewLine'
import { about, QuestionOptions } from './Question'
import { Sheet, SheetRow } from './Sheet'
import { ShareSheet } from './Share'

/** Every line on the computer, under its project, with the ones that need you on top. */
export function Home({ open = null }: { open?: string | null }) {
  const sessions = useStore((s) => s.sessions)
  const view = useStore((s) => s.railView)
  const agents = useStore((s) => s.agents)
  const ready = useStore((s) => s.hub !== null)
  const [sheet, setSheet] = useState<'new' | 'view' | 'menu' | null>(null)
  const [acting, setActing] = useState<string | null>(null)
  const sections = useMemo(() => sectionsOf({ sessions, railView: view, agents }), [sessions, view, agents])
  const all = Object.values(sessions)
  // Only what can be answered or decided gets a card; a line that merely finished keeps its ringing dot.
  const asking = all.filter(asksYou)
  const hidden = view.ended ? 0 : all.filter((s) => s.state === 'exited' && !s.paused).length
  // "2m" under a line goes stale.
  useHalfMinute()
  const scroller = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const ring = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    setBusy(true)
    // Usually it's a blink; long enough to see that it happened.
    const [ok] = await Promise.all([hub.refresh(), new Promise((r) => setTimeout(r, 500))])
    setBusy(false)
    if (!ok) toast('Can’t reach your computer. Check it’s on and this phone is online.', 'error')
  }, [])
  usePull(scroller, list, ring, busy, refresh)

  return (
    <div className="h-full overflow-hidden">
      <div ref={ring} className="pull" data-busy={busy || undefined} aria-hidden>
        <svg viewBox="0 0 24 24" width="24" height="24">
          <circle cx="12" cy="12" r="9" pathLength="100" />
        </svg>
      </div>
      <main ref={scroller} className="h-full overflow-y-auto overscroll-contain pt-[env(safe-area-inset-top)] pb-[calc(112px+var(--safe-b))]">
        <div ref={list} data-mg="lists">
          <MotionGroup group="lists">
            <Header all={all} busy={busy} onView={() => setSheet('view')} onMenu={() => setSheet('menu')} />
            <div className="px-4">
              <PhoneSetup />
            </div>
            {asking.length > 0 && (
              <section aria-label="Needs you" className="flex flex-col gap-3 px-4 pb-4">
                <AnimatePresence initial={false}>
                  {asking.map((s) => (
                    <Asking key={s.id} s={s} />
                  ))}
                </AnimatePresence>
              </section>
            )}
            {!ready ? (
              <Skeleton />
            ) : all.length === 0 ? (
              <div className="px-6 pt-10">
                <h2 className="text-[length:min(1.25rem,36px)] leading-tight font-semibold tracking-[-0.015em]">No lines yet</h2>
                <p className="mt-2 max-w-[34ch] text-body leading-relaxed text-fog">Start an agent on your computer and talk to it from here.</p>
                <button className="wide-btn mt-6 !justify-center" data-main onClick={() => setSheet('new')}>
                  New line
                </button>
              </div>
            ) : (
              sections.map((g) => <Section key={g.key} g={g} plain={view.group === 'none' && g.key !== PINNED} open={!view.collapsed.includes(g.key)} collapsed={view.collapsed} here={open} onHold={setActing} />)
            )}
            {hidden > 0 && (
              <button className="mx-4 mt-2 flex min-h-11 items-center gap-2.5 rounded-[12px] px-3 text-body text-fog active:bg-raise" onClick={() => setRailView({ ended: true })}>
                <Eye size={17} aria-hidden /> Show {hidden} ended line{hidden === 1 ? '' : 's'}
              </button>
            )}
          </MotionGroup>
        </div>
      </main>

      <Dock onNew={() => setSheet('new')} />
      <NewLine open={sheet === 'new'} onClose={() => setSheet(null)} />
      <ViewSheet open={sheet === 'view'} onClose={() => setSheet(null)} />
      <MenuSheet open={sheet === 'menu'} onClose={() => setSheet(null)} onRefresh={refresh} />
      <LineActions id={acting} onClose={() => setActing(null)} />
      <ShareSheet />
    </div>
  )
}

function Header({ all, busy, onView, onMenu }: { all: SessionInfo[]; busy: boolean; onView: () => void; onMenu: () => void }) {
  const conn = useStore((s) => s.conn)
  const host = useStore((s) => s.hub?.hostname ?? s.hubName)
  const live = all.filter((s) => s.state !== 'exited')
  const working = live.filter((s) => s.state === 'working').length
  const waiting = live.filter(needsYou).length
  const counts = [working && `${working} working`, waiting && `${waiting} need${waiting === 1 ? 's' : ''} you`].filter(Boolean).join(', ')
  const said = busy ? 'Refreshing…' : conn === 'connecting' ? 'Connecting…' : conn !== 'open' ? 'Offline, trying again' : counts || (live.length ? `${live.length} idle` : 'Ready')
  return (
    <header className="flex items-start gap-1 pt-5 pr-3 pb-6 pl-6 split:pt-3 split:pb-3">
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[length:min(1.75rem,40px)] leading-[1.15] font-semibold tracking-[-0.025em] split:text-[length:min(1.25rem,36px)]">{host || 'Switchboard'}</h1>
        <p className="mt-1 text-body text-fog" role="status">
          {said}
        </p>
      </div>
      <button className="tap" aria-label="Group and sort lines" onClick={onView}>
        <ListFilter size={20} />
      </button>
      <button className="tap" aria-label="Menu" aria-haspopup="dialog" onClick={onMenu}>
        <MenuIcon size={22} />
      </button>
    </header>
  )
}

/** The one loud thing on the screen: a question you can answer without opening the line. */
function Asking({ s }: { s: SessionInfo }) {
  const menu = s.menu
  const what = about(menu?.context)
  // Never a Yes next to half a command: a long one is read in the chat first.
  const long = what.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 38)), 0) > 8
  const quick = menu && !menu.multi && menu.options.length <= 4 && !long
  return (
    <m.article
      layout
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.14 } }}
      transition={{ type: 'spring', bounce: 0, duration: 0.35 }}
      className="rounded-[24px] bg-chalk p-5 text-panel"
      aria-label={`@${s.name} needs you`}
    >
      <button className="block w-full text-left" onClick={() => showSession(s.id, 0)}>
        <span className="flex items-center gap-2 text-body leading-[1.25rem] opacity-100">
          <span className="truncate font-medium">{s.title}</span>
          <span className="flex-none">@{s.name}</span>
          <ChevronRight size={16} className="ml-auto flex-none" aria-hidden />
        </span>
        <span className="mt-2 block text-h2 leading-snug font-semibold tracking-[-0.012em]">{menu?.question ?? s.gate ?? (s.limit ? `It ${limitLabel(s.limit)}` : '')}</span>
      </button>
      {what && <pre className="mt-3 line-clamp-8 font-[family-name:var(--font-term)] text-ui leading-[1.55] break-words whitespace-pre-wrap">{what}</pre>}
      {menu && !quick && (
        <button className="mt-4 min-h-12 w-full rounded-[14px] bg-panel px-4 text-body font-medium text-chalk" onClick={() => showSession(s.id, 0)}>
          Read and answer
        </button>
      )}
      {quick && <QuestionOptions s={s} menu={menu} inverted />}
      {!menu && s.limit && (s.limit.switchTo || s.limit.next) && (
        <button className="mt-4 min-h-12 w-full rounded-[14px] bg-panel px-4 text-body font-medium text-chalk" onClick={() => (s.limit!.switchTo ? hub.switchModel(s.id) : hub.continueTo(s.id, s.limit!.next!.name))}>
          {s.limit.switchTo ? `Switch to ${s.limit.switchTo.name.replace(/^Claude /, '')}` : `Continue in @${s.limit.next!.name}`}
        </button>
      )}
    </m.article>
  )
}

const openIn = (t: GroupTarget): Promise<string | null> => ('like' in t ? hub.duplicate(t.like, false, 0) : hub.create(undefined, { pane: 0, ...t }))

function Section({ g, plain, open, collapsed, here, onHold }: { g: RailSection; plain: boolean; open: boolean; collapsed: string[]; here: string | null; onHold: (id: string) => void }) {
  const id = `g-${g.key.replace(/[^a-z0-9]+/gi, '-')}`
  const off = new Set(g.hidden)
  const waiting = g.items.filter(needsYou).length
  const rows = (
    <ul>
      {g.items
        .filter((s) => !off.has(s.id))
        .map((s) => (
          <Row key={s.id} s={s} here={here === s.id} inGroup={g.key.startsWith('p:') || g.key === 'general'} depth={Math.min(2, g.depth[s.id] ?? 0)} kids={g.kids[s.id] ?? 0} folded={collapsed.includes(kidsKey(s.id))} onHold={onHold} />
        ))}
    </ul>
  )
  if (plain) return <section aria-label="Lines">{rows}</section>
  return (
    <section aria-labelledby={id} className="pb-5">
      <div className="glassy sticky top-0 z-10 flex items-center pr-3 pl-6">
        <h2 className="min-w-0 flex-1">
          <button id={id} className="flex min-h-11 w-full items-center gap-2 text-left text-title font-medium text-fog" aria-expanded={open} onClick={() => toggleRailGroup(g.key)}>
            <span className="truncate">{g.label}</span>
            {g.side && (
              <span className="flex-none rounded-[6px] bg-raise-2 px-1.5 py-0.5 text-meta leading-[1rem] text-fog">
                <span aria-hidden>{SIDE_LABEL[g.side].tag}</span>
                <span className="sr-only">{SIDE_LABEL[g.side].long}</span>
              </span>
            )}
            {!open && (
              <span className="flex-none text-smoke tabular-nums" aria-label={`${g.items.length} lines${waiting ? `, ${waiting} need you` : ''}`}>
                {g.items.length}
              </span>
            )}
            {!open && waiting > 0 && <span className="size-2 flex-none rounded-full bg-chalk" aria-hidden />}
            <ChevronDown size={16} className={`flex-none text-smoke transition-transform duration-200 ${open ? '' : '-rotate-90'}`} aria-hidden />
          </button>
        </h2>
        {g.target && (
          <button className="tap" aria-label={`New line in ${g.label}`} onClick={() => void openIn(g.target!)}>
            <Plus size={20} />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <m.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.32 }}>
            {rows}
          </m.div>
        )}
      </AnimatePresence>
    </section>
  )
}

const HOLD_MS = 420

function Row({ s, here, inGroup, depth, kids, folded, onHold }: { s: SessionInfo; here: boolean; inGroup: boolean; depth: number; kids: number; folded: boolean; onHold: (id: string) => void }) {
  const held = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const from = useRef({ x: 0, y: 0 })
  const drop = (): void => clearTimeout(timer.current)
  const hold = (): void => {
    drop()
    if (held.current) return
    held.current = true
    navigator.vibrate?.(8)
    onHold(s.id)
  }
  const doing = s.handedTo
    ? `Handed to @${s.handedTo.name}`
    : s.gate || s.menu
      ? 'Asks you something'
      : s.limit && !s.limit.warn
        ? 'Out of quota'
        : s.state === 'working'
          ? (s.step ?? 'Working')
          : s.state === 'starting'
            ? 'Starting'
            : s.state === 'exited'
              ? s.paused
                ? 'Paused'
                : s.restored
                  ? 'Stopped, ready to resume'
                  : 'Ended'
              : s.state === 'waiting'
                ? (s.note ?? 'Done, your turn')
                : 'Idle'
  return (
    <li className="relative flex items-center">
      <button
        className={`flex min-h-[68px] min-w-0 flex-1 items-center gap-4 py-2.5 pr-5 text-left select-none active:bg-raise split:min-h-[60px] split:gap-3 split:pr-3 ${here ? 'bg-raise' : ''}`}
        style={{ paddingLeft: 24 + depth * 26 }}
        aria-current={here || undefined}
        onPointerDown={(e) => {
          held.current = false
          from.current = { x: e.clientX, y: e.clientY }
          timer.current = setTimeout(hold, HOLD_MS)
        }}
        onPointerMove={(e) => Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > 10 && drop()}
        onPointerUp={drop}
        onPointerCancel={drop}
        onContextMenu={(e) => {
          e.preventDefault()
          hold()
        }}
        onClick={() => !held.current && showSession(s.id, 0)}
      >
        <Mark s={s} />
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-body leading-[1.5rem] font-medium ${s.state === 'exited' ? 'text-fog' : 'text-chalk'}`}>{s.title}</span>
          <span className="flex min-w-0 gap-2 text-body leading-[1.25rem] text-smoke">
            <span className="max-w-[45%] flex-none truncate text-fog">@{s.name}</span>
            <span className="min-w-0 truncate">{!inGroup && s.project ? `${s.project.name}, ${doing.charAt(0).toLowerCase()}${doing.slice(1)}` : doing}</span>
          </span>
        </span>
        <span className="sr-only">{kindLabel(s.kind)}</span>
        {s.state !== 'working' && !kids && <time className="flex-none text-body text-smoke tabular-nums">{ago(s.lastActiveAt)}</time>}
      </button>
      {kids > 0 && (
        <button className="mr-3 flex min-h-11 flex-none items-center gap-1 rounded-full px-3 text-body text-fog tabular-nums active:bg-raise-2" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} ${kids} line${kids === 1 ? '' : 's'} @${s.name} opened`} onClick={() => toggleRailGroup(kidsKey(s.id))}>
          {kids}
          <ChevronDown size={15} className={`transition-transform duration-200 ${folded ? '-rotate-90' : ''}`} aria-hidden />
        </button>
      )}
    </li>
  )
}

function DockInbox() {
  const on = useStore((s) => s.drops !== null)
  const fresh = useNewDrops()
  if (!on) return null
  return (
    <button className="tap relative" aria-label={fresh ? `Inbox, ${fresh} new` : 'Inbox'} onClick={openDrops}>
      <InboxIcon size={21} />
      {fresh > 0 && <span className="absolute top-2 right-2 size-2.5 rounded-full bg-flame" aria-hidden />}
    </button>
  )
}

/** The everyday places, under your thumb. */
function Dock({ onNew }: { onNew: () => void }) {
  return (
    <nav aria-label="Main" className="dock-bar pointer-events-none absolute right-0 bottom-0 left-[env(safe-area-inset-left)] z-20 flex items-center justify-center gap-3 bg-gradient-to-t from-panel from-35% to-transparent px-4 pt-14 pb-[calc(16px+var(--safe-b))]">
      <div className="dock glassy pointer-events-auto flex h-14 items-center gap-1 rounded-full px-1.5">
        <button className="tap" aria-label="Search" onClick={() => useStore.setState({ palette: 'all' })}>
          <Search size={21} />
        </button>
        <button className="tap" aria-label="Past chats" onClick={() => useStore.setState({ history: '' })}>
          <HistoryIcon size={21} />
        </button>
        <button className="tap" aria-label="Activity" onClick={openActivity}>
          <ActivityIcon size={21} />
        </button>
        <DockInbox />
      </div>
      <button className="dock dock-new pointer-events-auto flex h-14 items-center gap-2 rounded-full bg-flame pr-5 pl-4 text-body font-medium whitespace-nowrap text-on-flame min-[360px]:pr-6 min-[360px]:pl-5 transition-transform duration-150 active:scale-[0.97] split:w-14 split:justify-center split:!p-0" onClick={onNew}>
        <Plus size={20} aria-hidden /> <span className="dock-new-label split:sr-only">New line</span>
      </button>
    </nav>
  )
}

const GROUPS: [RailGroup, string][] = [['project', 'Project'], ['status', 'Status'], ['agent', 'Agent'], ['none', 'None']]
const SORTS: [RailSort, string][] = [['recent', 'Recently used'], ['newest', 'Newest first'], ['oldest', 'Oldest first'], ['name', 'Name']]

function ViewSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const view = useStore((s) => s.railView)
  const tick = (on: boolean): React.ReactNode => <Check size={18} className={on ? 'text-chalk' : 'invisible'} aria-hidden />
  return (
    <Sheet open={open} onClose={onClose} title="Group and sort">
      <h3 className="px-3 pb-1 text-body text-smoke">Group by</h3>
      <div role="radiogroup" aria-label="Group by">
        {GROUPS.map(([k, label]) => (
          <SheetRow key={k} checked={view.group === k} icon={tick(view.group === k)} onClick={() => setRailView({ group: k })}>
            {label}
          </SheetRow>
        ))}
      </div>
      <h3 className="px-3 pt-5 pb-1 text-body text-smoke">Sort by</h3>
      <div role="radiogroup" aria-label="Sort by">
        {SORTS.map(([k, label]) => (
          <SheetRow key={k} checked={view.sort === k} icon={tick(view.sort === k)} onClick={() => setRailView({ sort: k })}>
            {label}
          </SheetRow>
        ))}
      </div>
      <button role="switch" aria-checked={view.ended} className="mt-5 flex min-h-[52px] w-full items-center gap-4 rounded-[14px] px-3 text-left active:bg-raise-2" onClick={() => setRailView({ ended: !view.ended })}>
        <span className="flex-1">Show ended lines</span>
        <span className={`relative h-[30px] w-[50px] rounded-full transition-colors ${view.ended ? 'bg-flame' : 'bg-rail-2'}`} aria-hidden>
          <span className={`absolute top-[3px] left-[3px] size-6 rounded-full transition-transform duration-200 ${view.ended ? 'translate-x-5 bg-on-flame' : 'bg-white'}`} />
        </span>
      </button>
    </Sheet>
  )
}

const Skeleton = () => (
  <div className="px-6" aria-busy="true" aria-label="Loading your lines">
    {[60, 44, 52, 38].map((w, i) => (
      <div key={i} className="flex min-h-[68px] items-center gap-4">
        <span className="size-[18px] animate-pulse rounded-full bg-raise-2" />
        <span className="flex flex-1 flex-col gap-2.5">
          <span className="h-3.5 animate-pulse rounded bg-raise-2" style={{ width: `${w}%` }} />
          <span className="h-3 w-1/4 animate-pulse rounded bg-raise" />
        </span>
      </div>
    ))}
  </div>
)
