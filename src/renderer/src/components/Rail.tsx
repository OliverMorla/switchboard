import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Activity as ActivityIcon, ChevronDown, FolderGit2, History as HistoryIcon, Keyboard, LogOut, MessageCircle, Telescope, Monitor, Plus, Radio, Settings as Cog, UserRound } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { Machines } from './Machines'
import { activeHubId, savedHubs, setActiveHubId, resolveTarget } from '@/lib/hubs'
import { isDesktop } from '@/lib/platform'
import { keys } from '@/lib/shortcuts'
import { lineSubtitle, openGeneral, openLine } from '@/lib/lines'
import { showSession, toast, useSessions, useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { SessionLamp } from './Lamp'
import { Menu, MenuDivider, MenuItem } from './Menu'
import { Avatar } from './People'
import { ThemeToggle } from './ui'
import { openActivity } from './Activity'

export function Rail() {
  const ui = useStore((s) => s.ui)
  const sessions = useSessions()
  const live = sessions.filter((s) => s.state !== 'exited')
  const ended = sessions.filter((s) => s.state === 'exited')
  const railTools = useStore((s) => s.ui.railTools)

  return (
    <aside className="flex h-full w-[var(--rail-w)] flex-none flex-col">
      <HubHeader />

      <div className="space-y-1 px-3 pt-1 pb-3">
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-[13px] font-medium text-chalk shadow-[inset_0_0_0_1px_var(--color-rail-2)] transition-colors hover:bg-raise"
          onClick={() => void openLine()}
        >
          <Plus size={15} className="text-flame" />
          <span className="flex-1 text-left">New line</span>
          <Kbd s={{ a: 'new' }} />
        </button>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-[13px] text-fog transition-colors hover:bg-raise hover:text-chalk"
          onClick={() => useStore.setState({ palette: 'projects' })}
        >
          <FolderGit2 size={15} className="text-smoke group-hover:text-fog" />
          <span className="flex-1 text-left">Open a project</span>
          <Kbd s={{ a: 'projects' }} />
        </button>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-[13px] text-fog transition-colors hover:bg-raise hover:text-chalk"
          title="A line for questions and research that aren't about a project"
          onClick={() => void openGeneral()}
        >
          <MessageCircle size={15} className="text-smoke group-hover:text-fog" />
          <span className="flex-1 text-left">General chat</span>
          <Kbd s={{ a: 'general' }} />
        </button>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-[13px] text-fog transition-colors hover:bg-raise hover:text-chalk"
          title="An agent researches a question with extra search tools and writes a report"
          onClick={() => useStore.setState({ palette: 'research' })}
        >
          <Telescope size={15} className="text-smoke group-hover:text-fog" />
          <span className="flex-1 text-left">Research</span>
          <Kbd s={{ a: 'research' }} />
        </button>
        {railTools && (
          <>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-[13px] text-fog transition-colors hover:bg-raise hover:text-chalk"
          onClick={() => useStore.setState({ history: '' })}
        >
          <HistoryIcon size={15} className="text-smoke group-hover:text-fog" />
          <span className="flex-1 text-left">Search history</span>
          <Kbd s={{ a: 'history' }} />
        </button>
        <button
          className="group flex h-9 w-full items-center gap-2.5 rounded-[9px] px-3 text-[13px] text-fog transition-colors hover:bg-raise hover:text-chalk"
          onClick={openActivity}
        >
          <ActivityIcon size={15} className="text-smoke group-hover:text-fog" />
          <span className="flex-1 text-left">Activity</span>
        </button>
          </>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-4" aria-label="Lines">
        {sessions.length === 0 && <p className="px-3 pt-3 text-[12.5px] leading-relaxed text-smoke">No lines yet. Open one to see it here.</p>}
        {live.length > 0 && <Group label="Live" items={live} offset={0} all={sessions} />}
        {ended.length > 0 && <Group label="Ended" items={ended} offset={live.length} all={sessions} />}
        {ui.machines && <Machines />}
      </nav>

      <RailFooter />
    </aside>
  )
}

function Group({ label, items, all }: { label: string; items: SessionInfo[]; offset: number; all: SessionInfo[] }) {
  return (
    <div className="mb-3">
      <div className="label px-3 pt-2 pb-1.5">{label}</div>
      <AnimatePresence initial={false}>
        {items.map((s) => (
          <LineRow key={s.id} s={s} n={all.indexOf(s) + 1} />
        ))}
      </AnimatePresence>
    </div>
  )
}

function LineRow({ s, n }: { s: SessionInfo; n: number }) {
  const active = useStore((st) => st.panes[st.focused] === s.id)
  const visible = useStore((st) => st.panes.includes(s.id))
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30000)
    return () => clearInterval(t)
  }, [])

  const meta = lineSubtitle(s)
  const dblRemove = useStore((st) => st.ui.dblClickRemove)

  return (
    <motion.div
      layout
      initial={{ opacity: 0, x: -6 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, height: 0, marginTop: 0, paddingTop: 0, paddingBottom: 0 }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
      className="line-row"
      data-active={active}
      style={{ '--lamp': s.color } as React.CSSProperties}
      onClick={() => showSession(s.id)}
      onDoubleClick={() => quickRemove(s)}
      title={dblRemove ? 'Double-click to remove' : undefined}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && showSession(s.id)}
    >
      <span className="grid place-items-center">
        <SessionLamp id={s.id} size={9} />
      </span>
      <span className="min-w-0">
        <span className={`block truncate text-[13px] ${active || visible ? 'text-chalk' : 'text-chalk/85'} font-medium`}>{s.title}</span>
        <span className={`block truncate text-[11.5px] ${s.state === 'waiting' || s.limit ? 'text-flame' : 'text-smoke'}`}>
          <span className="text-fog/80">@{s.name}</span> · {meta}
        </span>
      </span>
      {n <= 9 && <Kbd s={{ a: 'goto', n }} className="hint" />}
    </motion.div>
  )
}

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
      <div className="no-drag relative">
        <button
          className={`flex items-center gap-2.5 rounded-[8px] py-1 pr-2 pl-1.5 ${multi ? 'hover:bg-raise' : 'cursor-default'}`}
          onClick={() => multi && setOpen((v) => !v)}
        >
          <BrandMark conn={conn} />
          <span className="text-[13.5px] font-semibold tracking-[-0.01em]">{host ?? hubName ?? 'Switchboard'}</span>
          {multi && <ChevronDown size={13} className="text-smoke" />}
        </button>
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
          <span className="block truncate text-[12.5px] text-chalk">{!local ? 'Connected remotely' : on ? 'Reachable on tailnet' : 'This device only'}</span>
          <span className="block truncate text-[11px] text-smoke">
            {local ? (on ? `${remoteClients} other device${remoteClients === 1 ? '' : 's'} connected` : 'Connect your phone or Mac') : 'Via Tailscale'}
          </span>
        </span>
      </button>
      <ProfileButton />
      <ThemeToggle />
      <button className="icon-btn" aria-label="Keyboard shortcuts" title={`Keyboard shortcuts (F1 or ${keys({ a: 'help' }).join(' ')})`} onClick={() => useStore.setState({ help: true })}>
        <Keyboard size={16} />
      </button>
      <button className="icon-btn" aria-label="Settings" title="Settings" onClick={() => useStore.setState({ settings: 'lines' })}>
        <Cog size={16} />
      </button>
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
      <button className="icon-btn" aria-label={`Signed in as ${me.name}`} title={me.name} aria-haspopup="menu" onClick={() => setOpen((v) => !v)}>
        <Avatar p={me} size={20} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} up className="w-[220px]">
        <div className="flex items-center gap-2.5 px-2.5 pt-2 pb-2">
          <Avatar p={me} size={26} />
          <div className="min-w-0">
            <div className="truncate text-[13px] text-chalk">{me.name}</div>
            <div className="text-[11.5px] text-smoke">{me.admin ? 'Manages this computer' : 'Profile'}</div>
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

/**
 * Double-click a line in the sidebar to remove it on the spot. A line that's busy (working, or
 * waiting for you) needs a second double-click within 3 s, so active work isn't lost to a stray click.
 */
let armed: { id: string; until: number } | null = null
function quickRemove(s: SessionInfo): void {
  if (!useStore.getState().ui.dblClickRemove) return
  const busy = s.state === 'working' || s.state === 'waiting'
  if (busy && !(armed?.id === s.id && Date.now() < armed.until)) {
    armed = { id: s.id, until: Date.now() + 3000 }
    toast(`@${s.name} is ${s.state === 'working' ? 'working' : 'waiting for you'}. Double-click again to end and remove it.`)
    return
  }
  armed = null
  hub.remove(s.id)
  toast(`Removed @${s.name}`)
}
