import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import {
  AppWindow,
  ArrowRightLeft,
  AtSign,
  Ban,
  Bot,
  BotOff,
  Camera,
  ChevronDown,
  Code,
  Columns2,
  CopyPlus,
  ExternalLink,
  FilePenLine,
  FolderGit2,
  GitBranch,
  Globe,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pause,
  Play,
  Power,
  RotateCcw,
  Share2,
  X,
  GitFork,
  ListX,
  MessagesSquare,
  Sparkles,
  Trash2,
} from 'lucide-react'
import type { ChatGlance, SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { openInEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { isShell, kindLabel, limitLabel, removeLines, targetLabel, targets, useCanDeleteChat } from '@/lib/lines'
import { openEditor } from '@/lib/editor'
import { useRepo } from '@/lib/repo'
import { hasPanel, openLink, otherPlace, placesOf } from '@/lib/browser'
import { ago, shortPath } from '@/lib/platform'
import { plainText, useGlance } from '@/lib/glance'
import { useCanPause } from '@/lib/resources'
import { setAgents, useCanSsh } from '@/lib/ssh'
import { closePane, focusPane, showSession, splitPane, toast, useStore } from '@/lib/store'
import { Launcher } from './Launcher'
import { SessionLamp, STATE_TEXT } from './Lamp'
import { Menu, MenuDivider, MenuHeading, MenuItem } from './Menu'
import { TerminalView } from './TerminalView'
import { QrPopover } from './Qr'
import { BranchPopover, openBranchPicker } from './BranchPicker'
import { LineHistory } from './LineHistory'
import { Kbd } from './Kbd'
import { UsageChip } from './Usage'
import { FilesPanel, toggleFiles } from './Files'
import { useFitHead } from '@/lib/fitHead'
import { Tip } from './ui/tooltip'

const ease = [0.23, 1, 0.32, 1] as const

export function Pane({ index, id }: { index: number; id: string | null }) {
  const focused = useStore((s) => s.focused === index)
  const multi = useStore((s) => s.panes.length > 1)
  const session = useStore((s) => (id ? s.sessions[id] : undefined))
  const canSplit = useStore((s) => s.panes.length < 4)
  const filesOpen = useStore((s) => !!(id && s.filesOpen[id]))

  return (
    <div
      className="pane"
      data-focused={focused}
      data-multi={multi}
      style={{ '--lamp': session?.color } as React.CSSProperties}
      onMouseDownCapture={() => focusPane(index)}
    >
      {session ? (
        <>
          <PaneHead index={index} id={session.id} canSplit={canSplit} />
          <AnimatePresence initial={false}>
            {session.limit && <LimitBar key="limit" s={session} />}
            {!session.limit && session.declined && <DeclinedBar key="declined" s={session} />}
            {!session.limit && !session.declined && session.handedTo && <HandedBar key="handed" s={session} />}
          </AnimatePresence>
          <div className="pane-body">
            <TerminalView id={session.id} focused={focused} agentKeys={session.agentKeys} onFocus={() => focusPane(index)} />
            {filesOpen && <FilesPanel sessionId={session.id} />}
          </div>
          <AnimatePresence>{session.state === 'exited' && <EndedBar s={session} />}</AnimatePresence>
        </>
      ) : (
        <>
          {multi && (
            <div className="absolute top-2 right-2 z-10">
              <Tip label="Close pane">
                <button className="icon-btn" aria-label="Close pane" onClick={() => closePane(index)}>
                  <X size={15} />
                </button>
              </Tip>
            </div>
          )}
          <Launcher pane={index} compact={multi} />
        </>
      )}
    </div>
  )
}

function FilesButton({ id }: { id: string }) {
  const open = useStore((s) => !!s.filesOpen[id])
  return (
    <Tip label="Files and links from this line">
      <button className="icon-btn pane-roomy" aria-label="Files and links" aria-pressed={open} data-on={open} onClick={() => toggleFiles(id)}>
        <Paperclip size={15} />
      </button>
    </Tip>
  )
}

/** Whether other agents may use this terminal on another computer: shown always, changed only from this one. */
function AgentsButton({ s }: { s: SessionInfo }) {
  const can = useCanSsh()
  const on = !!s.ssh?.agents
  const button = (
    <button
      className="icon-btn pane-roomy disabled:pointer-events-none"
      aria-label={`Let agents use this terminal on ${s.ssh!.host}`}
      aria-pressed={on}
      data-on={on}
      disabled={!can}
      onClick={() => setAgents(s, !on)}
    >
      {on ? <Bot size={15} /> : <BotOff size={15} />}
    </button>
  )
  // Shown always, changed only from this computer: a disabled button hears no pointer, so the tooltip
  // (which says whether agents are in) hangs on a wrapper then.
  return (
    <Tip label={on ? 'Agents can read and type in this terminal. Click to stop them.' : 'Agents can’t read or type in this terminal. Click to let them.'}>
      {can ? button : <span className="inline-flex">{button}</span>}
    </Tip>
  )
}

/** The same switch in the line's menu, for a header too narrow to show the button. */
function AgentsItem({ s }: { s: SessionInfo }) {
  const on = !!s.ssh?.agents
  return useCanSsh() ? (
    <MenuItem icon={<Bot size={14} />} kind="checkbox" checked={on} hint={on ? 'On' : 'Off'} onClick={() => setAgents(s, !on)}>
      Let agents use it
    </MenuItem>
  ) : null
}

function PaneHead({ index, id, canSplit }: { index: number; id: string; canSplit: boolean }) {
  const s = useStore((st) => st.sessions[id])!
  const home = useStore((st) => st.hub?.homeDir)
  const [editing, setEditing] = useState<'title' | 'name' | null>(null)
  const [menu, setMenu] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const head = useRef<HTMLDivElement>(null)
  useFitHead(head)
  const editors = useEditors()
  const repo = useRepo(id, menu)
  const editor = usePreferredEditor()
  const canPause = useCanPause()
  const ui = useStore((st) => st.ui)

  useEffect(() => {
    if (editing) input.current?.select()
  }, [editing])

  const commit = (): void => {
    const v = (input.current?.value ?? '').trim()
    if (editing === 'title' && v !== s.title) hub.rename(id, v)
    if (editing === 'name' && v && v.replace(/^@/, '') !== s.name) hub.setName(id, v)
    setEditing(null)
  }
  const label = kindLabel(s.kind)
  const where = s.ssh ? `ssh ${s.ssh.host}` : s.project ? s.project.display : shortPath(s.cwd, home)
  const stepNow = ui.steps && s.state === 'working' && !!s.step
  const meta = stepNow ? s.step! : `${s.title !== label && !s.ssh ? `${label} · ` : ''}${where}`
  const hand = s.state !== 'exited' && !s.ssh ? targets(s) : []
  // Agents that can copy a conversation (agents.yaml `fork`).
  const canFork = useStore((st) => !!st.agents.find((a) => a.id === s.kind)?.fork)
  const canDelete = useCanDeleteChat(s)

  return (
    <div className="pane-head" ref={head}>
      <SessionLamp id={id} size={9} />
      <div data-head-left className="flex min-w-0 flex-1 items-center gap-2.5">
        {editing ? (
          <input
            ref={input}
            defaultValue={editing === 'title' ? s.title : s.name}
            aria-label={editing === 'title' ? 'Line title' : 'Call sign'}
            className="field !h-7 max-w-[240px] !px-2"
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit()
              if (e.key === 'Escape') setEditing(null)
            }}
          />
        ) : (
          <>
            <Tip label="Double-click to rename">
              <span data-title className="truncate text-ui font-medium text-chalk" onDoubleClick={() => setEditing('title')}>
                {s.title}
              </span>
            </Tip>
            <Tip label="Call sign. Other lines reach this one with it. Click to change.">
              <button className="call-sign pane-roomy" onClick={() => setEditing('name')}>
                @{s.name}
              </button>
            </Tip>
            {s.parent && <OpenedBy parent={s.parent} />}
          </>
        )}
        {/* Only takes what's left. Shrinking with the title cost it a fraction of a pixel, and so its last letters. */}
        <span className="pane-meta hidden min-w-0 flex-[1_1_0%] items-center gap-1.5 truncate text-meta text-smoke md:flex">
          <span className={`truncate ${stepNow ? 'text-fog' : 'font-[family-name:var(--font-term)] text-meta'}`}>{meta}</span>
          {s.project?.where === 'wsl' && !stepNow && !(ui.sideToggle && s.side) && <span className="tag">WSL</span>}
        </span>
      </div>
      <AnimatePresence>
        {s.state === 'waiting' && (
          <Tip label={s.note}>
            <m.span className="text-meta font-medium text-flame" initial={{ opacity: 0, x: 4 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}>
              {STATE_TEXT.waiting}
            </m.span>
          </Tip>
        )}
      </AnimatePresence>
      <div className="flex items-center">
        {ui.sideToggle && s.side && <SideToggle s={s} pane={index} />}
        {ui.chromeButton && s.side && !(s.kind === 'claude' && s.side === 'local') && s.kind !== 'shell' && s.state !== 'exited' && (
          <Tip label={s.kind === 'claude' ? 'Continue in Chrome: moves this chat to a Windows line with Claude in Chrome' : 'Continue in Chrome: hands this work to a Windows line with Claude in Chrome'}>
            <button
              className="icon-btn"
              aria-label="Continue in Chrome"
              onClick={() => void hub.runInChrome(s.id, index).then((nid) => nid && toast(`Continuing @${s.name}'s work in Chrome`))}
            >
              <Globe size={15} />
            </button>
          </Tip>
        )}
        {s.links?.length ? <QrPopover url={s.links.at(-1)!} title="Sign-in link" hint="Scan to finish signing in on your phone, or open it here." label="Sign-in link: open or scan" /> : null}
        {ui.portChips && <PortChips s={s} />}
        <UsageChip s={s} />
        {ui.gitChip && <GitChip s={s} />}
        {s.kind !== 'shell' && s.kind !== 'custom' && <LineHistory s={s} pane={index} />}
        {ui.shots && s.shots.length > 0 && (
          <Tip label="Screenshots">
            <button className="pane-shots icon-btn !flex !w-auto items-center gap-1 px-1.5" aria-label={`${s.shots.length} screenshots`} onClick={() => useStore.setState({ shots: { sessionId: id } })}>
              <Camera size={15} />
              <span className="text-meta tabular-nums">{s.shots.length}</span>
            </button>
          </Tip>
        )}
        {s.ssh ? <AgentsButton s={s} /> : <FilesButton id={id} />}
        {editor && !s.ssh && (
          <Tip label={`Open in ${editor.name}`}>
            <button className="icon-btn pane-roomy" aria-label={`Open in ${editor.name}`} onClick={() => openInEditor({ sessionId: id }, editor.id)}>
              <Code size={15} />
            </button>
          </Tip>
        )}
        {canSplit && (
          <Tip label="Split pane">
            <button className="pane-split icon-btn" aria-label="Split pane" onClick={splitPane}>
              <Columns2 size={15} />
            </button>
          </Tip>
        )}
        <div className="relative">
          <button className="icon-btn" aria-label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
            <MoreHorizontal size={16} />
          </button>
          <Menu open={menu} onClose={() => setMenu(false)} className="w-[250px]">
            {hand.length > 0 && (
              <>
                <MenuHeading>Hand this work to</MenuHeading>
                {hand.slice(0, 6).map((t) => {
                  const l = targetLabel(t)
                  return (
                    <MenuItem key={t.name} icon={<ArrowRightLeft size={14} />} hint={l.hint} onClick={() => hub.continueTo(id, t.name)}>
                      {l.name}
                    </MenuItem>
                  )
                })}
                <MenuItem icon={<AtSign size={14} />} onClick={() => useStore.setState({ palette: 'all' })} hint="@">
                  Message another line
                </MenuItem>
                <MenuDivider />
              </>
            )}
            <MenuItem icon={<CopyPlus size={14} />} hint={<Kbd s={{ a: 'duplicate', fork: false }} />} onClick={() => void hub.duplicate(id, false, index)}>
              {s.ssh ? 'Another terminal there' : 'Duplicate line'}
            </MenuItem>
            {canFork && (
              <MenuItem icon={<CopyPlus size={14} />} hint={<Kbd s={{ a: 'duplicate', fork: true }} />} onClick={() => void hub.duplicate(id, true, index).then((nid) => nid && toast(`Opened a copy of @${s.name}'s chat`))}>
                Duplicate with this chat
              </MenuItem>
            )}
            <MenuDivider />
            <MenuItem icon={<Pencil size={14} />} onClick={() => setEditing('title')}>
              Rename
            </MenuItem>
            <MenuItem icon={<AtSign size={14} />} onClick={() => setEditing('name')}>
              Change call sign
            </MenuItem>
            {!isShell(s) && (
              <MenuItem icon={<GitFork size={14} />} onClick={() => useStore.setState({ childrenOf: id })}>
                Lines it opened
              </MenuItem>
            )}
            {!s.ssh && (
              <MenuItem icon={<FilePenLine size={14} />} hint={<Kbd s={{ a: 'files' }} />} onClick={openEditor}>
                Edit files
              </MenuItem>
            )}
            {repo && !s.ssh && (
              <MenuItem icon={<FolderGit2 size={14} />} onClick={() => openLink(repo.url)}>
                Open on {repo.name}
              </MenuItem>
            )}
            {/* Also buttons in the header, but a narrow pane hides those. */}
            {!s.ssh && (
              <MenuItem icon={<Paperclip size={14} />} onClick={() => toggleFiles(id)}>
                Files and links
              </MenuItem>
            )}
            {s.ssh && <AgentsItem s={s} />}
            {(s.ssh ? [] : editors).map((e) => (
              <MenuItem key={e.id} icon={<Code size={14} />} onClick={() => openInEditor({ sessionId: id }, e.id)}>
                Open in {e.name}
              </MenuItem>
            ))}
            <MenuItem icon={<RotateCcw size={14} />} onClick={() => hub.restart(id)}>
              {s.ssh ? 'Reconnect' : 'Restart line'}
            </MenuItem>
            {s.state !== 'exited' ? (
              <>
                {canPause && s.resumable && (
                  <MenuItem icon={<Pause size={14} />} onClick={() => hub.pause(id)}>
                    Pause line
                  </MenuItem>
                )}
                {!(canPause && s.resumable) && (
                  <MenuItem icon={<Power size={14} />} danger onClick={() => hub.kill(id)}>
                    End line
                  </MenuItem>
                )}
              </>
            ) : (
              <MenuItem icon={<ListX size={14} />} hint={s.chatId && 'keeps the chat'} onClick={() => removeLines([s])}>
                Remove from list
              </MenuItem>
            )}
            {canDelete && (
              <MenuItem icon={<Trash2 size={14} />} danger onClick={() => useStore.setState({ deleteChatOf: s })}>
                Delete chat for good…
              </MenuItem>
            )}
          </Menu>
        </div>
        <Tip label="Close pane (line keeps running)">
          <button className="icon-btn" aria-label="Close pane" onClick={() => closePane(index)}>
            <X size={15} />
          </button>
        </Tip>
      </div>
    </div>
  )
}


/**
 * Dev servers a line printed (`http://localhost:5173`). In the desktop app a click opens one beside
 * the lines, and its menu has the rest; elsewhere (and on the phone) a click shares it on the tailnet.
 */
function PortChips({ s }: { s: SessionInfo }) {
  return hasPanel() ? s.ports?.slice(-2).map((port) => <PortChip key={port} port={port} s={s} />) : <ShareChips s={s} />
}

function PortChip({ port, s }: { port: number; s: SessionInfo }) {
  const [menu, setMenu] = useState(false)
  const on = useStore((st) => st.hub?.ports.find((p) => p.port === port))
  const canShare = useStore((st) => !!st.hub?.local && !!st.me?.admin && !!st.hub?.remote.tailnet)
  const url = `http://localhost:${port}`
  const at = placesOf(url)
  const share = async (): Promise<void> => {
    const link = on?.url ?? (await hub.sharePort(port, true))?.id
    if (!link) return
    await navigator.clipboard?.writeText(link).catch(() => {})
    toast(on ? `Copied ${link}` : `Shared. ${link} copied`)
  }
  return (
    <div className="port-chip relative flex items-center" onContextMenu={(e) => (e.preventDefault(), setMenu(true))}>
      <Tip label={`Open localhost:${port} ${at.here}`}>
        <button className="git-chip !mr-0 !rounded-r-none !pr-1" aria-label={`Open localhost:${port} from @${s.name}`} onClick={(e) => openLink(url, otherPlace(e))}>
          <AppWindow size={12.5} aria-hidden />
          <span>:{port}</span>
        </button>
      </Tip>
      <button className="git-chip w-6 justify-center !rounded-l-none !px-0" data-open={menu} aria-label={`More for :${port}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
        <ChevronDown size={12} aria-hidden />
      </button>
      <Menu open={menu} onClose={() => setMenu(false)} className="w-[250px]">
        <MenuItem icon={<AppWindow size={14} />} onClick={() => openLink(url)}>
          Open {at.here}
        </MenuItem>
        {at.other && (
          <MenuItem icon={at.otherIs === 'browser' ? <ExternalLink size={14} /> : <AppWindow size={14} />} onClick={() => openLink(url, true)}>
            Open {at.other}
          </MenuItem>
        )}
        {(canShare || on) && <MenuDivider />}
        {(canShare || on) && (
          <MenuItem icon={<Share2 size={14} />} onClick={() => void share()}>
            {on ? 'Copy shared link' : 'Share on your tailnet'}
          </MenuItem>
        )}
        {on && canShare && (
          <MenuItem icon={<Ban size={14} />} onClick={() => void hub.sharePort(port, false)}>
            Stop sharing
          </MenuItem>
        )}
      </Menu>
      {on && <QrPopover url={on.url} title={`:${port} on your tailnet`} hint="Scan with your phone to open it there." label={`QR code for :${port}`} />}
    </div>
  )
}

function ShareChips({ s }: { s: SessionInfo }) {
  const shared = useStore((st) => st.hub?.ports ?? [])
  const canShare = useStore((st) => !!st.hub?.local && !!st.me?.admin && !!st.hub?.remote.tailnet)
  if (!s.ports?.length || !canShare) return null
  return (
    <>
      {s.ports.slice(-2).map((port) => {
        const on = shared.find((p) => p.port === port)
        return (
          <Tip key={port} label={on ? `Shared at ${on.url}. Click to copy, right-click to stop.` : `Share localhost:${port} so your phone and other computers on your tailnet can open it`}>
            <button
              className="git-chip port-chip"
              data-open={!!on}
              onClick={async () => {
                if (on) {
                  await navigator.clipboard?.writeText(on.url).catch(() => {})
                  return toast(`Copied ${on.url}`)
                }
                const r = await hub.sharePort(port, true)
                if (r?.id) {
                  await navigator.clipboard?.writeText(r.id).catch(() => {})
                  toast(`Shared. ${r.id} copied`)
                }
              }}
              onContextMenu={(e) => {
                if (!on) return
                e.preventDefault()
                void hub.sharePort(port, false)
              }}
            >
              <Share2 size={12} />
              <span>:{port}</span>
            </button>
          </Tip>
        )
      })}
      {s.ports.slice(-2).map((port) => {
        const on = shared.find((p) => p.port === port)
        return on ? <QrPopover key={`qr${port}`} url={on.url} title={`:${port} on your tailnet`} hint="Scan with your phone to open it there." label={`QR code for :${port}`} /> : null
      })}
    </>
  )
}

/** Branch and changes at a glance; click (or Ctrl+Shift+B) to switch branch or worktree. */
function GitChip({ s }: { s: SessionInfo }) {
  const open = useStore((st) => st.branchPicker === s.id)
  if (!s.git) return null
  const { branch, count } = s.git
  return (
    <div className="relative">
      <Tip label="Switch branch or worktree">
        <button
          data-branch-chip
          className="git-chip"
          data-open={open}
          aria-label={`Branch ${branch ?? 'unknown'}, ${count} changed file${count === 1 ? '' : 's'}. Switch branch or worktree`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => openBranchPicker(s)}
        >
          <GitBranch size={12.5} />
          <span className="git-branch max-w-[140px] truncate">{branch ?? 'detached'}</span>
          {count > 0 && <span className="git-count">{count}</span>}
          <ChevronDown size={11} className="-mr-0.5 opacity-60" />
        </button>
      </Tip>
      <BranchPopover s={s} />
    </div>
  )
}

function Bar({ tone, children }: { tone: 'flame' | 'quiet'; children: React.ReactNode }) {
  return (
    <m.div
      className={`pane-bar ${tone === 'flame' ? 'pane-bar-flame' : ''}`}
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0, transition: { duration: 0.14 } }}
      transition={{ duration: 0.22, ease }}
    >
      <div className="flex items-center gap-3 px-3.5 py-2">{children}</div>
    </m.div>
  )
}

/** The agent printed its usage-limit message (or warned it's close): offer the next model or agent. */
function LimitBar({ s }: { s: SessionInfo }) {
  const next = s.limit!.next
  const to = s.limit!.switchTo
  return (
    <Bar tone="flame">
      <span className="min-w-0 flex-1 truncate text-ui text-chalk" title={s.limit!.text}>
        @{s.name} {limitLabel(s.limit!)} <span className="text-fog">· {s.limit!.text}</span>
      </span>
      <button className="btn btn-ghost !h-7 !text-ui" onClick={() => hub.dismissLimit(s.id)}>
        Dismiss
      </button>
      {to && (
        <Tip label="Same chat, the next best model">
          <button className="btn btn-primary !h-7 !text-ui" onClick={() => hub.switchModel(s.id)}>
            <ArrowRightLeft size={13} /> Switch to {to.name.replace(/^Claude /, '')}
          </button>
        </Tip>
      )}
      {!to && next && (
        <button className="btn btn-primary !h-7 !text-ui" onClick={() => hub.continueTo(s.id, next.name)}>
          <ArrowRightLeft size={13} /> Continue in @{next.name}
        </button>
      )}
    </Bar>
  )
}

/** The agent said no: offer another model (an open-weight one by default). One tap, never automatic. */
function DeclinedBar({ s }: { s: SessionInfo }) {
  const d = s.declined!
  return (
    <Bar tone="quiet">
      <Ban size={13} className="flex-none text-smoke" />
      <span className="min-w-0 flex-1 truncate text-ui text-fog" title={d.text}>
        @{s.name} declined <span className="text-smoke">· {d.text}</span>
      </span>
      <button className="btn btn-ghost !h-7 !text-ui" onClick={() => hub.dismissLimit(s.id)}>
        Dismiss
      </button>
      {d.next ? (
        <Tip label="Hands the task over with a brief, like /continue">
          <button className="btn !h-7 !text-ui" onClick={() => hub.continueTo(s.id, d.next!.name)}>
            <ArrowRightLeft size={13} /> Continue in @{d.next.name}
          </button>
        </Tip>
      ) : (
        <button className="btn !h-7 !text-ui" onClick={() => useStore.setState({ palette: 'continue' })}>
          <ArrowRightLeft size={13} /> Continue in…
        </button>
      )}
    </Bar>
  )
}

function HandedBar({ s }: { s: SessionInfo }) {
  const target = useStore((st) => st.sessions[s.handedTo!.id])
  return (
    <Bar tone="quiet">
      <ArrowRightLeft size={13} className="flex-none text-smoke" />
      <span className="min-w-0 flex-1 truncate text-ui text-fog">Handed to @{s.handedTo!.name} with a brief</span>
      {target && (
        <button className="btn btn-ghost !h-7 !text-ui" onClick={() => showSession(target.id)}>
          Go to @{target.name}
        </button>
      )}
    </Bar>
  )
}

function EndedBar({ s }: { s: SessionInfo }) {
  // Paused with a conversation to come back to: show where it left off, so you know without resuming.
  const glance = useGlance(s, !!s.paused && !!s.resumable && !s.ssh)
  return (
    <m.div
      // Above xterm's own layers (up to z-index 11): its link canvas otherwise swallows the clicks.
      className="absolute inset-x-3 bottom-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] bg-raise-2/95 px-4 py-2.5 shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] backdrop-blur"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8, transition: { duration: 0.14 } }}
      transition={{ duration: 0.24, ease }}
    >
      {glance && <LeftOff g={glance} name={s.name} />}
      <span className="min-w-0 flex-1 text-ui text-fog">
        {s.ssh ? (
          s.exitCode === 255 || s.restored ? `Not connected to ${s.ssh.host}. It may be asleep or offline.` : `Signed out of ${s.ssh.host}`
        ) : s.paused ? (
          s.restored ? 'Paused when Switchboard restarted' : 'Paused. Its memory is free again.'
        ) : s.restored ? (
          'Stopped when Switchboard restarted'
        ) : (
          <>
            Line ended{s.exitCode !== null && <span className="font-[family-name:var(--font-term)] text-smoke"> · exit {s.exitCode}</span>}
          </>
        )}
        {/* The hub takes Enter typed into an ended line as this bar's main button. */}
        <span className="block text-meta text-fog">Press Enter in the line to {s.ssh ? 'connect again' : s.resumable ? 'resume' : 'restart'}</span>
      </span>
      <Tip label={s.chatId && 'Its chat is kept in past chats'}>
        <button className="btn btn-ghost !h-8" onClick={() => removeLines([s])}>
          Remove from list
        </button>
      </Tip>
      {s.resumable ? (
        <>
          <button className="btn !h-8" onClick={() => hub.restart(s.id)}>
            Start fresh
          </button>
          <button className="btn btn-primary !h-8" onClick={() => hub.resume(s.id)}>
            <Play size={13} /> Resume chat
          </button>
        </>
      ) : (
        <button className="btn btn-primary !h-8" onClick={() => hub.restart(s.id)}>
          <RotateCcw size={14} /> {s.ssh ? 'Reconnect' : 'Restart'}
        </button>
      )}
    </m.div>
  )
}

/** The last thing you said and the agent's last reply, a few lines of each, above a paused line's buttons. */
function LeftOff({ g, name }: { g: ChatGlance; name: string }) {
  const you = g.you && plainText(g.you.text)
  const agent = g.agent && plainText(g.agent.text)
  const at = g.answered ? (g.agent?.at ?? g.you?.at) : (g.you?.at ?? g.agent?.at)
  const did = g.tools ? ` after ${g.tools} step${g.tools === 1 ? '' : 's'}` : ''
  return (
    <section aria-label="Where it left off" className="flex w-full flex-col gap-1.5 border-b border-rail-2 pb-3">
      <h3 className="label">
        Where it left off{at ? <span className="font-normal"> · {ago(at) === 'now' ? 'just now' : `${ago(at)} ago`}</span> : null}
      </h3>
      {you && (
        <p className="line-clamp-2 text-ui leading-relaxed text-fog">
          <span className="font-medium text-chalk">You </span>
          {you}
        </p>
      )}
      {g.answered && agent ? (
        <p className="line-clamp-4 text-ui leading-relaxed text-chalk">
          <span className="font-medium text-flame">@{name} </span>
          {agent}
        </p>
      ) : (
        <p className="text-ui text-fog">
          @{name} was stopped before it replied{did}.
        </p>
      )}
    </section>
  )
}

/**
 * Windows | WSL: where this line runs. Picking the other side asks whether the conversation comes
 * along: Claude Code and Codex carry the exact chat, other agents a brief, or it starts fresh.
 */
function SideToggle({ s, pane }: { s: SessionInfo; pane: number }) {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const name = (w: 'local' | 'wsl'): string => (w === 'wsl' ? 'WSL' : 'Windows')
  const to = s.side === 'wsl' ? 'local' : 'wsl'
  const agent = !isShell(s)
  const stops = s.state === 'working' || s.state === 'waiting'
  const move = async (fresh: boolean): Promise<void> => {
    setBusy(true)
    const id = await hub.switchSide(s.id, pane, fresh)
    setBusy(false)
    if (id) toast(`Moved @${s.name} to ${name(to)}${fresh ? ' with an empty chat. The old one is in past chats.' : ''}`)
  }
  return (
    <div className="pane-side relative mr-1">
      <div className="flex h-[26px] rounded-[8px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="group" aria-label="Where this line runs">
        {(['local', 'wsl'] as const).map((w) => {
          const here = s.side === w
          return (
            <Tip key={w} label={here ? `Running on ${name(w)}. Click to move it to ${name(to)}.` : `Move to ${name(w)}, in the same folder`}>
              <button
                aria-current={here || undefined}
                data-side-other={!here || undefined}
                aria-haspopup="menu"
                aria-expanded={asking}
                disabled={busy}
                className={`rounded-[6px] px-2 text-meta transition-colors ${here ? 'bg-raise-2 text-chalk' : 'text-smoke hover:text-chalk'} ${busy ? 'opacity-60' : ''}`}
                onClick={() => setAsking((v) => !v)}
              >
                {name(w)}
              </button>
            </Tip>
          )
        })}
      </div>
      <Menu open={asking} onClose={() => setAsking(false)} className="w-[270px]">
        <MenuHeading>{stops ? `Move to ${name(to)}. This stops what it’s doing.` : `Move to ${name(to)}`}</MenuHeading>
        <MenuItem icon={<MessagesSquare size={14} />} onClick={() => void move(false)}>
          {!agent ? 'Open it there' : s.kind === 'claude' || s.kind === 'codex' ? 'Bring the chat' : 'Bring a summary'}
        </MenuItem>
        {agent && (
          <MenuItem icon={<Sparkles size={14} />} onClick={() => void move(true)}>
            Start fresh, no context
          </MenuItem>
        )}
      </Menu>
    </div>
  )
}

/** "for @claude" on a line another line opened: click to go to that line, while it's still here. */
function OpenedBy({ parent }: { parent: { id: string; name: string } }) {
  const here = useStore((st) => !!st.sessions[parent.id])
  if (!here) return <span className="pane-wide flex-none text-meta text-smoke">for @{parent.name}</span>
  return (
    <Tip label={`@${parent.name} opened this line. Click to go to it.`}>
      <button
        className="pane-wide flex-none rounded-[6px] px-1.5 py-0.5 text-meta text-smoke transition-colors hover:bg-raise hover:text-chalk"
        onClick={() => showSession(parent.id)}
      >
        for @{parent.name}
      </button>
    </Tip>
  )
}
