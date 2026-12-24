import { memo, useMemo, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Activity as ActivityIcon, Check, ChevronDown, ChevronRight, ChevronsUpDown, Eye, ListFilter, FolderGit2, History as HistoryIcon, Inbox as InboxIcon, Keyboard, LogOut, MessageCircle, Telescope, Monitor, Pin, PinOff, Plus, Radio, Settings as Cog, Undo2, UserRound } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { Machines } from './Machines'
import { activeHubId, savedHubs, setActiveHubId, resolveTarget } from '@/lib/hubs'
import { useHalfMinute } from '@/lib/clock'
import { isDesktop, isMac } from '@/lib/platform'
import { keys } from '@/lib/shortcuts'
import { lineSubtitle, openGeneral, openLine, setPinned, useCanPin, useKeepsRemoved } from '@/lib/lines'
import { openDrops, useNewDrops } from '@/lib/drops'
import { clearPick, pick } from '@/lib/pick'
import { sectionsOf, setRailView, showSession, toast, toggleRailGroup, useStore } from '@/lib/store'
import { folderName, kidsKey, PINNED, railOrder, SIDE_LABEL, type GroupTarget, type RailGroup, type RailSection, type RailSort, type RailView, type Side } from '@/lib/railGroups'
import { GroupMemory } from './GroupMemory'
import { Kbd } from './Kbd'
import { LineContextMenu } from './LineMenu'
import { SessionLamp } from './Lamp'
import { Menu, MenuDivider, MenuHeading, MenuItem } from './Menu'
import { Avatar } from './People'
import { PickBar, PickMenu } from './PickMenu'
import { LastWorked, openRemoved } from './Removed'
import { ThemeToggle } from './ui'
import { openActivity } from './Activity'
import { ResourceHud } from './Resources'
import { MotionGroup } from './ui/motion'
import { Tip } from './ui/tooltip'

export function Rail() {
  const ui = useStore((s) => s.ui)
  const railTools = useStore((s) => s.ui.railTools)

  return (
    <aside className="flex h-full w-[var(--rail-w)] flex-none flex-col">
      <HubHeader />

      <div className="space-y-1 px-3 pt-1 pb-3">
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui font-medium text-chalk shadow-[inset_0_0_0_1px_var(--color-rail-2)] transition-colors hover:bg-raise"
          onClick={() => void openLine()}
        >
          <Plus size={15} className="text-flame" />
          <span className="min-w-0 flex-1 truncate text-left">New line</span>
          <Kbd s={{ a: 'new' }} />
        </button>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui text-fog transition-colors hover:bg-raise hover:text-chalk"
          onClick={() => useStore.setState({ palette: 'projects' })}
        >
          <FolderGit2 size={15} className="text-smoke group-hover:text-fog" />
          <span className="min-w-0 flex-1 truncate text-left">Open a project</span>
          <Kbd s={{ a: 'projects' }} />
        </button>
        <Tip label="A line for questions outside a project">
          <button
            className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui text-fog transition-colors hover:bg-raise hover:text-chalk"
            onClick={() => void openGeneral()}
          >
            <MessageCircle size={15} className="text-smoke group-hover:text-fog" />
            <span className="min-w-0 flex-1 truncate text-left">General chat</span>
            <Kbd s={{ a: 'general' }} />
          </button>
        </Tip>
        <Tip label="An agent researches a question and writes a report">
          <button
            className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui text-fog transition-colors hover:bg-raise hover:text-chalk"
            onClick={() => useStore.setState({ palette: 'research' })}
          >
            <Telescope size={15} className="text-smoke group-hover:text-fog" />
            <span className="min-w-0 flex-1 truncate text-left">Research</span>
            <Kbd s={{ a: 'research' }} />
          </button>
        </Tip>
        <InboxButton />
        {railTools && (
          <>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui text-fog transition-colors hover:bg-raise hover:text-chalk"
          onClick={() => useStore.setState({ history: '' })}
        >
          <HistoryIcon size={15} className="text-smoke group-hover:text-fog" />
          <span className="min-w-0 flex-1 truncate text-left">Search history</span>
          <Kbd s={{ a: 'history' }} />
        </button>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui text-fog transition-colors hover:bg-raise hover:text-chalk"
          onClick={openActivity}
        >
          <ActivityIcon size={15} className="text-smoke group-hover:text-fog" />
          <span className="min-w-0 flex-1 truncate text-left">Activity</span>
        </button>
          </>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-4" aria-label="Lines" data-mg="lists">
        <MotionGroup group="lists">
          <Lines />
          {ui.machines && <Machines />}
        </MotionGroup>
      </nav>

      <ResourceHud />
      <RailFooter />
    </aside>
  )
}

/** The Inbox, with how many arrived from your other devices since you last looked. */
function InboxButton() {
  const on = useStore((s) => s.drops !== null)
  const fresh = useNewDrops()
  if (!on) return null
  return (
    <Tip label="Text, links, photos and files sent between your devices">
      <button
        className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-ui text-fog transition-colors hover:bg-raise hover:text-chalk"
        onClick={openDrops}
      >
        <InboxIcon size={15} className="text-smoke group-hover:text-fog" />
        <span className="min-w-0 flex-1 truncate text-left">Inbox</span>
        {fresh > 0 && (
          <span className="grid h-5 min-w-5 place-items-center rounded-full bg-flame px-1.5 text-tag font-semibold text-on-flame tabular-nums">
            {fresh}
            <span className="sr-only"> new</span>
          </span>
        )}
      </button>
    </Tip>
  )
}

const GROUP_LABEL: Record<RailGroup, string> = { project: 'Project', status: 'Status', agent: 'Agent', none: 'None' }
const SORT_LABEL: Record<RailSort, string> = { recent: 'Recent activity', newest: 'Newest first', oldest: 'Oldest first', name: 'Name' }

/** The lines, grouped by project, status or agent (or not at all), with a menu to choose. */
function Lines() {
  const view = useStore((s) => s.railView)
  const sessions = useStore((s) => s.sessions)
  const agents = useStore((s) => s.agents)
  const sections = useMemo(() => sectionsOf({ sessions, railView: view, agents }), [sessions, view, agents])
  const total = Object.keys(sessions).length
  const hidden = view.ended ? 0 : Object.values(sessions).filter((s) => s.state === 'exited' && !s.paused).length
  const shut = new Set(view.collapsed)
  // Ctrl+Alt+1–9 count the rows you can see, top to bottom.
  const numbers = new Map(railOrder(sections, view.collapsed, true).map((s, i) => [s.id, i + 1]))
  const grouped = view.group !== 'none'
  const picking = useStore((s) => s.picked.length > 0)
  const keeps = useKeepsRemoved()
  const online = useStore((s) => s.conn === 'open')

  return (
    // Escape lets go of the picked lines; the rows hold the keyboard while you pick.
    <div onKeyDown={(e) => e.key === 'Escape' && clearPick()}>
      {picking ? (
        <PickBar />
      ) : (
        <div className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
          <h2 className="label">Lines</h2>
          <div className="group/h flex items-center">
            {total > 0 && <GroupMemory label="All lines" items={Object.values(sessions)} quick />}
            {total > 0 && <ViewMenu view={view} />}
          </div>
        </div>
      )}
      {total === 0 && <p className="px-3 pt-2 text-ui leading-relaxed text-smoke">No lines yet. Start one above.</p>}
      {total === 0 && keeps && online && <LastWorked />}
      {sections.map((g) =>
        grouped || g.key === PINNED ? (
          // Pinned lines come from every project, so their rows name theirs.
          <Section key={g.key} g={g} open={!shut.has(g.key)} numbers={numbers} inGroup={view.group === 'project' && g.key !== PINNED} />
        ) : (
          <div key={g.key} className="mb-3">
            <AnimatePresence initial={false}>
              <Rows g={g} numbers={numbers} inGroup={false} />
            </AnimatePresence>
          </div>
        )
      )}
      {hidden > 0 && (
        <button className="mx-1 mb-3 flex h-8 items-center gap-2 rounded-[8px] px-2 text-meta text-smoke transition-colors hover:bg-raise hover:text-fog" onClick={() => setRailView({ ended: true })}>
          <Eye size={13} aria-hidden /> Show {hidden} ended line{hidden === 1 ? '' : 's'}
        </button>
      )}
    </div>
  )
}

function ViewMenu({ view }: { view: RailView }) {
  const [open, setOpen] = useState(false)
  const keeps = useKeepsRemoved()
  return (
    <div className="relative">
      <Tip label="Group and sort lines">
        <button
          className="flex h-7 items-center gap-1 rounded-[7px] px-2 text-meta text-smoke transition-colors hover:bg-raise hover:text-chalk aria-expanded:bg-raise aria-expanded:text-chalk"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Group and sort lines. Grouped by ${GROUP_LABEL[view.group].toLowerCase()}, sorted by ${SORT_LABEL[view.sort].toLowerCase()}`}
          onClick={() => setOpen(!open)}
        >
          <ListFilter size={13} aria-hidden />
          {view.group === 'none' ? SORT_LABEL[view.sort] : `By ${GROUP_LABEL[view.group].toLowerCase()}`}
          <ChevronDown size={12} aria-hidden />
        </button>
      </Tip>
      <Menu open={open} onClose={() => setOpen(false)} className="w-[220px]">
        <MenuHeading>Group by</MenuHeading>
        {(Object.keys(GROUP_LABEL) as RailGroup[]).map((g) => (
          <MenuItem key={g} checked={view.group === g} icon={<Tick on={view.group === g} />} onClick={() => setRailView({ group: g })}>
            {GROUP_LABEL[g]}
          </MenuItem>
        ))}
        <MenuDivider />
        <MenuHeading>Sort by</MenuHeading>
        {(Object.keys(SORT_LABEL) as RailSort[]).map((k) => (
          <MenuItem key={k} checked={view.sort === k} icon={<Tick on={view.sort === k} />} onClick={() => setRailView({ sort: k })}>
            {SORT_LABEL[k]}
          </MenuItem>
        ))}
        <MenuDivider />
        <MenuItem kind="checkbox" checked={view.ended} icon={<Tick on={view.ended} />} onClick={() => setRailView({ ended: !view.ended })}>
          Show ended lines
        </MenuItem>
        {keeps && (
          <MenuItem icon={<Undo2 size={14} />} onClick={openRemoved}>
            Put back removed lines…
          </MenuItem>
        )}
        {view.collapsed.length > 0 && (
          <MenuItem icon={<ChevronsUpDown size={14} />} onClick={() => setRailView({ collapsed: [] })}>
            Unfold all groups
          </MenuItem>
        )}
      </Menu>
    </div>
  )
}

/** A new line where a group's lines are: its project, General, or beside one of its lines. */
const openIn = (t: GroupTarget): Promise<string | null> => ('like' in t ? hub.duplicate(t.like, false) : hub.create(undefined, t))

const Tick = ({ on }: { on: boolean }) => <Check size={14} className={on ? 'text-flame' : 'invisible'} aria-hidden />

/** One group: a header that folds it, the count, and + for a new line there. */
function Section({ g, open, numbers, inGroup }: { g: RailSection; open: boolean; numbers: Map<string, number>; inGroup: boolean }) {
  const attention = g.items.filter((s) => s.state !== 'exited' && (s.state === 'waiting' || !!s.limit || !!s.gate)).length
  const live = g.items.filter((s) => s.state !== 'exited').length
  const id = `rail-${g.key.replace(/[^a-z0-9]+/gi, '-')}`
  const target = g.target
  return (
    <m.section layout="position" transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }} className="mb-2" aria-labelledby={`${id}-h`}>
      <div className="group/h flex items-center rounded-[8px] pr-1 transition-colors hover:bg-raise">
        <Tip label={[g.title, g.side && SIDE_LABEL[g.side].long].filter(Boolean).join('\n')}>
          <button
            id={`${id}-h`}
            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[8px] pl-1.5 text-left text-ui font-medium text-fog hover:text-chalk"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => toggleRailGroup(g.key)}
          >
            <ChevronRight size={13} aria-hidden className={`flex-none text-smoke transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
            {g.key === PINNED && <Pin size={12} aria-hidden className="flex-none text-smoke" />}
            <span className="truncate">{g.label}</span>
            {g.side && <SideTag side={g.side} tip={false} />}
            <span className="flex-none text-meta font-normal text-smoke" aria-label={`${g.items.length} line${g.items.length === 1 ? '' : 's'}${live < g.items.length ? `, ${live} running` : ''}`}>
              {g.items.length}
            </span>
            {attention > 0 && !open && <span className="size-1.5 flex-none rounded-full bg-flame" role="img" aria-label={`${attention} need${attention === 1 ? 's' : ''} you`} />}
          </button>
        </Tip>
        <GroupMemory label={g.label} items={g.items} />
        {target && (
          <Tip label={`New line in ${g.label}`}>
            <button
              className="grid size-7 flex-none place-items-center rounded-[7px] text-smoke opacity-0 transition-[opacity,color] group-hover/h:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-raise-2 hover:text-chalk focus-visible:opacity-100"
              aria-label={`New line in ${g.label}`}
              onClick={() => void openIn(target)}
            >
              <Plus size={14} />
            </button>
          </Tip>
        )}
      </div>
      <div id={id}>
        <AnimatePresence initial={false}>
          {open && <Rows g={g} numbers={numbers} inGroup={inGroup} />}
        </AnimatePresence>
      </div>
    </m.section>
  )
}

/** A section's rows: helpers indented under the line that opened them, folded ones left out. */
function Rows({ g, numbers, inGroup }: { g: RailSection; numbers: Map<string, number>; inGroup: boolean }) {
  const off = new Set(g.hidden)
  const shown = g.items.filter((s) => !off.has(s.id))
  return (
    <>
      {shown.map((s, i) => {
        const depth = g.depth[s.id] ?? 0
        // The parent sits right above (or further up the same branch) when depth > 0.
        const under = depth > 0 ? s.parent : undefined
        const d = (j: number): number => Math.min(g.depth[shown[j]?.id] ?? 0, MAX_DEPTH)
        // Another line at `level` further down, before the branch closes: its guide passes this row.
        const more = (level: number): boolean => {
          for (let j = i + 1; j < shown.length; j++) {
            if (d(j) < level) return false
            if (d(j) === level) return true
          }
          return false
        }
        const level = Math.min(depth, MAX_DEPTH)
        const through: number[] = []
        for (let l = 1; l < level; l++) if (more(l)) through.push(l)
        return (
          <LineRow
            key={s.id}
            s={s}
            n={numbers.get(s.id) ?? 99}
            inGroup={inGroup}
            depth={depth}
            last={level > 0 && !more(level)}
            through={through.join()}
            nested={!!under}
            kids={g.kids[s.id] ?? 0}
            groupSide={g.side}
            // Pinned lines come from anywhere: say where.
            place={g.key === PINNED ? (s.ssh ? s.ssh.host : s.project?.id.startsWith('general:') ? 'General' : (s.project?.name ?? folderName(s.cwd))) : undefined}
          />
        )
      })}
    </>
  )
}

/** WSL or Win: where a line (or a project group's lines) runs, on a Windows hub. */
function SideTag({ side, tip = true }: { side: Side; /** Off inside a control with a tooltip of its own (which then says it). */ tip?: boolean }) {
  const l = SIDE_LABEL[side]
  return (
    <Tip label={tip && l.long}>
      <span className="tag flex-none !h-4 !px-1.5">
        <span aria-hidden>{l.tag}</span>
        <span className="sr-only">, {l.long.toLowerCase()}</span>
      </span>
    </Tip>
  )
}

/** Indent per level, and where a level's guide line runs (under the parent's lamp). */
const STEP = 16
const MAX_DEPTH = 3

/** Drawn again only when its own line changes: agents report several times a second, each about one line. */
const LineRow = memo(function LineRow({
  s,
  n,
  inGroup,
  depth = 0,
  last = false,
  nested = false,
  kids = 0,
  through = '',
  groupSide,
  place
}: {
  s: SessionInfo
  n: number
  inGroup: boolean
  depth?: number
  last?: boolean
  nested?: boolean
  kids?: number
  /** Shallower levels whose guide runs on past this row ("1,2"; text, so an equal one counts as the same). */
  through?: string
  /** Where the group's lines run, when its header already says so. */
  groupSide?: Side
  /** The project or folder, where the section doesn't say (Pinned). */
  place?: string
}) {
  const level = Math.min(depth, MAX_DEPTH)
  const folded = useStore((st) => st.railView.collapsed.includes(kidsKey(s.id)))
  const active = useStore((st) => st.panes[st.focused] === s.id)
  const visible = useStore((st) => st.panes.includes(s.id))
  const picked = useStore((st) => st.picked.includes(s.id))
  const canPin = useCanPin()
  useHalfMinute()

  // The place goes once: lineSubtitle names the project itself when the title doesn't.
  const meta = lineSubtitle(s, inGroup || !!place)
  // Right-click (or the context-menu key) opens the line's menu at the pointer.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  // The menu reads a lot about its line: it's made the first time it's asked for, not for every row.
  const [asked, setAsked] = useState<'one' | 'many' | null>(null)
  // Rename and Change call sign from that menu edit right here in the row.
  const [editing, setEditing] = useState<'title' | 'name' | null>(null)
  const commit = (v: string): void => {
    const t = v.trim()
    if (editing === 'title' && t !== s.title) hub.rename(s.id, t)
    if (editing === 'name' && t && t.replace(/^@/, '') !== s.name) hub.setName(s.id, t)
    setEditing(null)
  }

  return (
    // The row is one button; the helper count sits beside it (not inside), so neither hides the other.
    <m.div
      layout
      initial={{ opacity: 0, x: -6 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
      className="line-row-wrap relative"
      data-pin={(canPin && !editing) || undefined}
    >
    <div
      className="line-row"
      data-active={active}
      data-picked={picked || undefined}
      style={{ '--lamp': s.color, paddingLeft: 12 + level * STEP } as React.CSSProperties}
      data-depth={level || undefined}
      // Shift + click would also select the text in between.
      onMouseDown={(e) => e.shiftKey && !editing && e.preventDefault()}
      onClick={(e) => {
        if (editing) return
        if (isMac ? e.metaKey : e.ctrlKey) return pick(s.id, 'one')
        if (e.shiftKey) return pick(s.id, 'range')
        clearPick()
        showSession(s.id)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        // On a picked line the menu is for all of them; anywhere else the picking is over.
        const many = picked && useStore.getState().picked.length > 1
        if (!many) clearPick()
        setAsked(many ? 'many' : 'one')
        // From the keyboard there's no pointer: open it under the row instead.
        const r = e.currentTarget.getBoundingClientRect()
        setMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 12, y: r.bottom })
      }}
      role="button"
      tabIndex={0}
      aria-haspopup="menu"
      aria-expanded={!!menu}
      aria-pressed={picked || undefined}
      onKeyDown={(e) => {
        if (editing || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) return pick(s.id, 'one')
        if (e.shiftKey) return pick(s.id, 'range')
        clearPick()
        showSession(s.id)
      }}
    >
      {level > 0 && (
        <>
          {through.split(',').filter(Boolean).map(Number).map((l) => (
            <span key={l} aria-hidden className="tree-line top-0 bottom-0 w-px" style={{ left: 18 + (l - 1) * STEP }} />
          ))}
          {/* Down from the parent's lamp, then across to this one. */}
          <span aria-hidden className="tree-line top-0 w-px" style={{ left: 18 + (level - 1) * STEP, bottom: last ? '50%' : 0 }} />
          <span aria-hidden className="tree-line top-1/2 h-px" style={{ left: 18 + (level - 1) * STEP, width: STEP - 6 }} />
        </>
      )}
      {kids > 0 && !folded && <span aria-hidden className="tree-line bottom-0 w-px" style={{ left: 18 + level * STEP, top: 'calc(50% + 7px)' }} />}
      <span className="grid place-items-center">
        <SessionLamp id={s.id} size={9} />
      </span>
      <span className="min-w-0">
        {editing ? (
          <input
            autoFocus
            defaultValue={editing === 'title' ? s.title : s.name}
            aria-label={editing === 'title' ? 'Line title' : 'Call sign'}
            className="field !h-7 !px-2 !text-ui"
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => commit(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') commit(e.currentTarget.value)
              if (e.key === 'Escape') setEditing(null)
            }}
          />
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={`truncate text-ui ${active || visible ? 'text-chalk' : 'text-chalk/85'} font-medium`}>{s.title}</span>
              {s.side && s.side !== groupSide && <SideTag side={s.side} />}
            </span>
            <span className={`block truncate text-meta ${s.state === 'waiting' || s.limit ? 'text-flame' : 'text-smoke'}`}>
              <span className="text-fog">@{s.name}</span>
              {place && place !== s.title && <span> · {place}</span>}
              {s.parent && !nested && <span className="text-fog"> · for @{s.parent.name}</span>}
              {nested && s.parent && <span className="sr-only">, opened by @{s.parent.name}</span>} · {meta}
            </span>
          </>
        )}
      </span>
      <span className="flex items-center gap-1">
        {n <= 9 && !editing && <Kbd s={{ a: 'goto', n }} className="hint" />}
        {kids > 0 && !editing && <span aria-hidden className="w-[34px]" />}
      </span>
      {asked === 'one' && <LineContextMenu s={s} at={menu} onClose={() => setMenu(null)} onEdit={setEditing} />}
      {asked === 'many' && <PickMenu at={menu} onClose={() => setMenu(null)} />}
    </div>
        {canPin && !editing && (
          // Beside the row, not inside it: the row is a button itself. Shows on hover, where the shortcut hint was.
          <Tip label={s.pinned ? 'Unpin' : 'Pin to top'}>
            <button
              className="pin-btn absolute top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-[6px] text-smoke hover:text-chalk"
              style={{ right: kids > 0 ? 48 : 10 }}
              aria-label={s.pinned ? `Unpin @${s.name}` : `Pin @${s.name} to the top`}
              onClick={(e) => (e.stopPropagation(), setPinned(s, !s.pinned))}
            >
              {s.pinned ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
            </button>
          </Tip>
        )}
        {kids > 0 && !editing && (
          <Tip label={`${kids} line${kids === 1 ? '' : 's'} @${s.name} opened`}>
            <button
              className="absolute top-1/2 right-[10px] flex h-6 -translate-y-1/2 items-center gap-0.5 rounded-[6px] px-1.5 text-meta text-smoke transition-colors hover:bg-raise-2 hover:text-chalk"
              aria-expanded={!folded}
              aria-label={`${folded ? 'Show' : 'Hide'} ${kids} line${kids === 1 ? '' : 's'} @${s.name} opened`}
              onClick={(e) => (e.stopPropagation(), toggleRailGroup(kidsKey(s.id)))}
            >
              <ChevronRight size={12} aria-hidden className={`transition-transform duration-200 ${folded ? '' : 'rotate-90'}`} />
              {kids}
            </button>
          </Tip>
        )}
    </m.div>
  )
})

function HubHeader() {
  const hubName = useStore((s) => s.hubName)
  const host = useStore((s) => s.hub?.hostname)
  const conn = useStore((s) => s.conn)
  const [open, setOpen] = useState(false)
  const hubs = savedHubs()
  const multi = isDesktop && hubs.length > 0

  const switchTo = async (id: string): Promise<void> => {
    setActiveHubId(id)
    const t = await resolveTarget()
    if (t) hub.connect(t)
  }

  return (
    <div className="drag flex h-[var(--titlebar)] flex-none items-center pr-2 pl-[calc(var(--traffic,0px)+14px)]">
      <div className="no-drag relative min-w-0">
        <Tip label={host || hubName || undefined}>
          <button
            className={`flex max-w-full items-center gap-2.5 rounded-[8px] py-1 pr-2 pl-1.5 ${multi ? 'hover:bg-raise' : 'cursor-default'}`}
            onClick={() => multi && setOpen((v) => !v)}
          >
            <BrandMark conn={conn} />
            <span className="min-w-0 truncate text-body font-semibold tracking-[-0.01em]">{host || hubName || 'Switchboard'}</span>
            {multi && <ChevronDown size={13} className="flex-none text-smoke" />}
          </button>
        </Tip>
        {multi && (
          <Menu open={open} onClose={() => setOpen(false)} align="left">
            <MenuItem icon={<Monitor size={14} />} onClick={() => void switchTo('local')}>
              This computer {activeHubId() === 'local' && '·'}
            </MenuItem>
            {hubs.map((h) => (
              <MenuItem key={h.id} icon={<Radio size={14} />} onClick={() => void switchTo(h.id)}>
                {h.name} {activeHubId() === h.id && '·'}
              </MenuItem>
            ))}
          </Menu>
        )}
      </div>
    </div>
  )
}

/** The app mark doubles as the connection lamp: lit when connected, breathing while connecting, grey when offline. */
export function BrandMark({ conn }: { conn: string }) {
  return (
    <img
      src="./icon-192.png"
      alt=""
      draggable={false}
      data-conn={conn}
      className="brand-mark h-[24px] w-[24px] flex-none select-none"
    />
  )
}

function RailFooter() {
  const remote = useStore((s) => s.hub?.remote)
  const remoteClients = useStore((s) => s.hub?.remoteClients ?? 0)
  const local = useStore((s) => s.hub?.local)
  const on = !!remote?.enabled

  return (
    <div className="flex flex-none items-center gap-1 border-t border-rail/70 px-3 py-2.5">
      <button
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left hover:bg-raise"
        onClick={() => useStore.setState({ settings: 'devices' })}
      >
        <span
          className="h-[7px] w-[7px] flex-none rounded-full"
          style={{ background: on ? 'var(--color-success)' : 'var(--color-smoke)', boxShadow: on ? '0 0 6px var(--color-success)' : 'none' }}
        />
        <span className="min-w-0">
          <span className="block truncate text-ui text-chalk">{!local ? 'Connected remotely' : on ? 'On your tailnet' : 'This computer only'}</span>
          <span className="block truncate text-tag text-smoke">
            {local ? (on ? `${remoteClients} other device${remoteClients === 1 ? '' : 's'} connected` : 'Connect your phone or Mac') : 'Via Tailscale'}
          </span>
        </span>
      </button>
      <ProfileButton />
      <ThemeToggle />
      <Tip label={`Keyboard shortcuts (F1 or ${keys({ a: 'help' }).join(' ')})`}>
        <button className="icon-btn" aria-label="Keyboard shortcuts" onClick={() => useStore.setState({ help: true })}>
          <Keyboard size={16} />
        </button>
      </Tip>
      <Tip label="Settings">
        <button className="icon-btn" aria-label="Settings" onClick={() => useStore.setState({ settings: 'lines' })}>
          <Cog size={16} />
        </button>
      </Tip>
    </div>
  )
}

/** Who's signed in. With several profiles, switch from here. */
function ProfileButton() {
  const me = useStore((s) => s.me)
  const many = useStore((s) => s.people.length > 1)
  const [open, setOpen] = useState(false)
  if (!me) return null
  return (
    <div className="relative">
      <Tip label={me.name}>
        <button className="icon-btn" aria-label={`Signed in as ${me.name}`} aria-haspopup="menu" onClick={() => setOpen((v) => !v)}>
          <Avatar p={me} size={20} />
        </button>
      </Tip>
      <Menu open={open} onClose={() => setOpen(false)} up className="w-[220px]">
        <div className="flex items-center gap-2.5 px-2.5 pt-2 pb-2">
          <Avatar p={me} size={26} />
          <div className="min-w-0">
            <div className="truncate text-ui text-chalk">{me.name}</div>
            <div className="text-meta text-smoke">{me.admin ? 'Manages this computer' : 'Profile'}</div>
          </div>
        </div>
        <MenuDivider />
        <MenuItem icon={<UserRound size={14} />} onClick={() => useStore.setState({ settings: 'people' })}>
          Profile settings
        </MenuItem>
        {many && (
          <MenuItem icon={<LogOut size={14} />} onClick={() => hub.signOut()}>
            Switch profile
          </MenuItem>
        )}
      </Menu>
    </div>
  )
}


