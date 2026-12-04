import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowRightLeft,
  AtSign,
  Ban,
  Camera,
  ChevronDown,
  Code,
  Columns2,
  CopyPlus,
  GitBranch,
  Globe,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Play,
  Power,
  RotateCcw,
  Share2,
  Trash2,
  X
} from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { openInEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { kindLabel, limitLabel, targetLabel, targets } from '@/lib/lines'
import { shortPath } from '@/lib/platform'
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
              <button className="icon-btn" aria-label="Close pane" title="Close pane" onClick={() => closePane(index)}>
                <X size={15} />
              </button>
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
    <button className="icon-btn" aria-label="Files and links" aria-pressed={open} data-on={open} title="Files and links in this line's output" onClick={() => toggleFiles(id)}>
      <Paperclip size={15} />
    </button>
  )
}

function PaneHead({ index, id, canSplit }: { index: number; id: string; canSplit: boolean }) {
  const s = useStore((st) => st.sessions[id])!
  const home = useStore((st) => st.hub?.homeDir)
  const [editing, setEditing] = useState<'title' | 'name' | null>(null)
  const [menu, setMenu] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const editors = useEditors()
  const editor = usePreferredEditor()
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
  const where = s.project ? s.project.display : shortPath(s.cwd, home)
  const stepNow = ui.steps && s.state === 'working' && !!s.step
  const meta = stepNow ? s.step! : `${s.title !== label ? `${label} · ` : ''}${where}`
  const hand = s.state !== 'exited' ? targets(s) : []
  // Agents that can copy a conversation (agents.yaml `fork`).
  const canFork = useStore((st) => !!st.agents.find((a) => a.id === s.kind)?.fork)

  return (
    <div className="pane-head">
      <SessionLamp id={id} size={9} />
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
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
            <span className="truncate text-[13px] font-medium text-chalk" onDoubleClick={() => setEditing('title')} title="Double-click to rename">
              {s.title}
            </span>
            <button className="call-sign" title="Call sign. Other lines reach this one with it. Click to change." onClick={() => setEditing('name')}>
              @{s.name}
            </button>
            {s.parent && <OpenedBy parent={s.parent} />}
          </>
        )}
        <span className="hidden min-w-0 items-center gap-1.5 truncate text-[12px] text-smoke md:flex">
          <span className={`truncate ${stepNow ? 'text-fog' : 'font-[family-name:var(--font-term)] text-[11.5px]'}`}>{meta}</span>
          {s.project?.where === 'wsl' && !stepNow && !(ui.sideToggle && s.side) && <span className="tag">WSL</span>}
        </span>
      </div>
      <AnimatePresence>
        {s.state === 'waiting' && (
          <motion.span className="text-[12px] font-medium text-flame" initial={{ opacity: 0, x: 4 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} title={s.note}>
            {STATE_TEXT.waiting}
          </motion.span>
        )}
      </AnimatePresence>
      <div className="flex items-center">
        {ui.sideToggle && s.side && <SideToggle s={s} pane={index} />}
        {ui.chromeButton && s.side && !(s.kind === 'claude' && s.side === 'local') && s.kind !== 'shell' && s.state !== 'exited' && (
          <button
            className="icon-btn"
            aria-label="Continue in Chrome"
            title={s.kind === 'claude' ? 'Continue in Chrome: moves this chat to Windows Claude Code with Claude in Chrome on' : 'Continue in Chrome: hands this work to a Windows Claude Code line with Claude in Chrome on'}
            onClick={() => void hub.runInChrome(s.id, index).then((nid) => nid && toast(`Continuing @${s.name}'s work in Chrome`))}
          >
            <Globe size={15} />
          </button>
        )}
        {s.links?.length ? <QrPopover url={s.links.at(-1)!} title="Sign-in link" hint="Scan to finish signing in on your phone, or open it here." label="Sign-in link: open or scan" /> : null}
        {ui.portChips && <PortChips s={s} />}
        <UsageChip s={s} />
        {ui.gitChip && <GitChip s={s} />}
        {s.kind !== 'shell' && s.kind !== 'custom' && <LineHistory s={s} pane={index} />}
        {ui.shots && s.shots.length > 0 && (
          <button className="icon-btn !flex !w-auto items-center gap-1 px-1.5" aria-label={`${s.shots.length} screenshots`} title="Screenshots" onClick={() => useStore.setState({ shots: { sessionId: id } })}>
            <Camera size={15} />
            <span className="text-[11.5px] tabular-nums">{s.shots.length}</span>
          </button>
        )}
        <FilesButton id={id} />
        {editor && (
          <button className="icon-btn" aria-label={`Open in ${editor.name}`} title={`Open in ${editor.name}`} onClick={() => openInEditor({ sessionId: id }, editor.id)}>
            <Code size={15} />
          </button>
        )}
        {canSplit && (
          <button className="icon-btn" aria-label="Split pane" title="Split pane" onClick={splitPane}>
            <Columns2 size={15} />
          </button>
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
              Duplicate line
            </MenuItem>
            {canFork && (
              <MenuItem icon={<CopyPlus size={14} />} hint={<Kbd s={{ a: 'duplicate', fork: true }} />} onClick={() => void hub.duplicate(id, true, index).then((nid) => nid && toast(`Opened a copy of @${s.name}'s conversation`))}>
                Duplicate with this conversation
              </MenuItem>
            )}
            <MenuDivider />
            <MenuItem icon={<Pencil size={14} />} onClick={() => setEditing('title')}>
              Rename
            </MenuItem>
            <MenuItem icon={<AtSign size={14} />} onClick={() => setEditing('name')}>
              Change call sign
            </MenuItem>
            {editors
              .filter((e) => e.id !== editor?.id)
              .map((e) => (
                <MenuItem key={e.id} icon={<Code size={14} />} onClick={() => openInEditor({ sessionId: id }, e.id)}>
                  Open in {e.name}
                </MenuItem>
              ))}
            <MenuItem icon={<RotateCcw size={14} />} onClick={() => hub.restart(id)}>
              Restart line
            </MenuItem>
            {s.state !== 'exited' ? (
              <MenuItem icon={<Power size={14} />} danger onClick={() => hub.kill(id)}>
                End line
              </MenuItem>
            ) : (
              <MenuItem icon={<Trash2 size={14} />} danger onClick={() => hub.remove(id)}>
                Remove line
              </MenuItem>
            )}
          </Menu>
        </div>
        <button className="icon-btn" aria-label="Close pane" title="Close pane (line keeps running)" onClick={() => closePane(index)}>
          <X size={15} />
        </button>
      </div>
    </div>
  )
}


/** Dev servers a line printed (`http://localhost:5173`): share one on the tailnet in one click. */
function PortChips({ s }: { s: SessionInfo }) {
  const shared = useStore((st) => st.hub?.ports ?? [])
  const canShare = useStore((st) => !!st.hub?.local && !!st.me?.admin && !!st.hub?.remote.tailnet)
  if (!s.ports?.length || !canShare) return null
  return (
    <>
      {s.ports.slice(-2).map((port) => {
        const on = shared.find((p) => p.port === port)
        return (
          <button
            key={port}
            className="git-chip"
            data-open={!!on}
            title={on ? `Shared at ${on.url}. Click to copy the link; right-click to stop sharing.` : `Open localhost:${port} from your phone and other computers on your tailnet`}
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
      <button
        data-branch-chip
        className="git-chip"
        data-open={open}
        aria-label={`Branch ${branch ?? 'unknown'}, ${count} changed file${count === 1 ? '' : 's'}. Switch branch or worktree`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Switch branch or worktree"
        onClick={() => openBranchPicker(s)}
      >
        <GitBranch size={12.5} />
        <span className="max-w-[140px] truncate">{branch ?? 'detached'}</span>
        {count > 0 && <span className="git-count">{count}</span>}
        <ChevronDown size={11} className="-mr-0.5 opacity-60" />
      </button>
      <BranchPopover s={s} />
    </div>
  )
}

function Bar({ tone, children }: { tone: 'flame' | 'quiet'; children: React.ReactNode }) {
  return (
    <motion.div
      className={`pane-bar ${tone === 'flame' ? 'pane-bar-flame' : ''}`}
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0, transition: { duration: 0.14 } }}
      transition={{ duration: 0.22, ease }}
    >
      <div className="flex items-center gap-3 px-3.5 py-2">{children}</div>
    </motion.div>
  )
}

/** The agent printed its usage-limit message (or warned it's close): offer the next model or agent. */
function LimitBar({ s }: { s: SessionInfo }) {
  const next = s.limit!.next
  const to = s.limit!.switchTo
  return (
    <Bar tone="flame">
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-chalk" title={s.limit!.text}>
        @{s.name} {limitLabel(s.limit!)} <span className="text-fog">· {s.limit!.text}</span>
      </span>
      <button className="btn btn-ghost !h-7 !text-[12.5px]" onClick={() => hub.dismissLimit(s.id)}>
        Dismiss
      </button>
      {to && (
        <button className="btn btn-primary !h-7 !text-[12.5px]" title="Same conversation, the next best model for this task" onClick={() => hub.switchModel(s.id)}>
          <ArrowRightLeft size={13} /> Switch to {to.name.replace(/^Claude /, '')}
        </button>
      )}
      {!to && next && (
        <button className="btn btn-primary !h-7 !text-[12.5px]" onClick={() => hub.continueTo(s.id, next.name)}>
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
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-fog" title={d.text}>
        @{s.name} declined <span className="text-smoke">· {d.text}</span>
      </span>
      <button className="btn btn-ghost !h-7 !text-[12.5px]" onClick={() => hub.dismissLimit(s.id)}>
        Dismiss
      </button>
      {d.next ? (
        <button className="btn !h-7 !text-[12.5px]" onClick={() => hub.continueTo(s.id, d.next!.name)} title="Hands the task over with a brief, like /continue">
          <ArrowRightLeft size={13} /> Continue in @{d.next.name}
        </button>
      ) : (
        <button className="btn !h-7 !text-[12.5px]" onClick={() => useStore.setState({ palette: 'continue' })}>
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
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-fog">Handed to @{s.handedTo!.name} with a brief</span>
      {target && (
        <button className="btn btn-ghost !h-7 !text-[12.5px]" onClick={() => showSession(target.id)}>
          Go to @{target.name}
        </button>
      )}
    </Bar>
  )
}

function EndedBar({ s }: { s: SessionInfo }) {
  return (
    <motion.div
      // Above xterm's own layers (up to z-index 11): its link canvas otherwise swallows the clicks.
      className="absolute inset-x-3 bottom-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] bg-raise-2/95 px-4 py-2.5 shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] backdrop-blur"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8, transition: { duration: 0.14 } }}
      transition={{ duration: 0.24, ease }}
    >
      <span className="min-w-0 flex-1 text-[13px] text-fog">
        {s.restored ? (
          'Stopped when Switchboard restarted'
        ) : (
          <>
            Line ended{s.exitCode !== null && <span className="font-[family-name:var(--font-term)] text-smoke"> · exit {s.exitCode}</span>}
          </>
        )}
        {/* The hub takes Enter typed into an ended line as this bar's main button. */}
        <span className="block text-[12px] text-fog">Press Enter in the line to {s.resumable ? 'resume' : 'restart'}</span>
      </span>
      <button className="btn btn-ghost !h-8" onClick={() => hub.remove(s.id)}>
        Remove
      </button>
      {s.resumable ? (
        <>
          <button className="btn !h-8" onClick={() => hub.restart(s.id)}>
            Start fresh
          </button>
          <button className="btn btn-primary !h-8" onClick={() => hub.resume(s.id)}>
            <Play size={13} /> Resume conversation
          </button>
        </>
      ) : (
        <button className="btn btn-primary !h-8" onClick={() => hub.restart(s.id)}>
          <RotateCcw size={14} /> Restart
        </button>
      )}
    </motion.div>
  )
}

/**
 * Windows | WSL: where this line runs. Picking the other side restarts the agent there in the
 * same folder; Claude Code and Codex keep the conversation, other agents get a handoff brief.
 */
let armedSide: { id: string; until: number } | null = null
function SideToggle({ s, pane }: { s: SessionInfo; pane: number }) {
  const [busy, setBusy] = useState(false)
  const name = (w: 'local' | 'wsl'): string => (w === 'wsl' ? 'WSL' : 'Windows')
  const move = async (to: 'local' | 'wsl'): Promise<void> => {
    if (to === s.side || busy) return
    const busyLine = s.state === 'working' || s.state === 'waiting'
    if (busyLine && !(armedSide?.id === s.id && Date.now() < armedSide.until)) {
      armedSide = { id: s.id, until: Date.now() + 4000 }
      toast(`@${s.name} is ${s.state === 'working' ? 'working' : 'waiting for you'}. Click ${name(to)} again to stop it and move it.`)
      return
    }
    armedSide = null
    setBusy(true)
    const id = await hub.switchSide(s.id, pane)
    setBusy(false)
    if (id) toast(`Moved @${s.name} to ${name(to)}`)
  }
  return (
    <div className="mr-1 flex h-[26px] rounded-[8px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label="Where this line runs">
      {(['local', 'wsl'] as const).map((w) => (
        <button
          key={w}
          role="radio"
          aria-checked={s.side === w}
          disabled={busy}
          title={s.side === w ? `Running on ${name(w)}` : `Move to ${name(w)}: restarts it there in the same folder and keeps the conversation (Claude Code, Codex)`}
          className={`rounded-[6px] px-2 text-[11.5px] transition-colors ${s.side === w ? 'bg-raise-2 text-chalk' : 'text-smoke hover:text-chalk'} ${busy ? 'opacity-60' : ''}`}
          onClick={() => void move(w)}
        >
          {name(w)}
        </button>
      ))}
    </div>
  )
}

/** "for @claude" on a line another line opened: click to go to that line, while it's still here. */
function OpenedBy({ parent }: { parent: { id: string; name: string } }) {
  const here = useStore((st) => !!st.sessions[parent.id])
  if (!here) return <span className="flex-none text-[12px] text-smoke">for @{parent.name}</span>
  return (
    <button
      className="flex-none rounded-[6px] px-1.5 py-0.5 text-[12px] text-smoke transition-colors hover:bg-raise hover:text-chalk"
      title={`@${parent.name} opened this line. Click to go to it.`}
      onClick={() => showSession(parent.id)}
    >
      for @{parent.name}
    </button>
  )
}
