import { useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Activity as ActivityIcon, ArrowRightLeft, AtSign, GitBranch, Camera, ChevronLeft, Paperclip, History as HistoryIcon, LogOut, Mic, MoreHorizontal, Play, Plus, Power, RotateCcw, ScreenShare, Settings as Cog, Sun, Moon, Telescope, Trash2 } from 'lucide-react'
import { toggleTheme, useTheme } from '@/lib/theme'
import { hub } from '@/lib/client'
import { deviceInfo } from '@/lib/device'
import { contextName, limitLabel, lineSubtitle, openLine, targetLabel, targets } from '@/lib/lines'
import { showSession, toast, useProfiles, useSessions, useStore } from '@/lib/store'
import { Lamp, SessionLamp, STATE_TEXT } from './Lamp'
import { StartInPicker } from './StartIn'
import { Menu, MenuDivider, MenuHeading, MenuItem } from './Menu'
import { Avatar } from './People'
import { openActivity } from './Activity'
import { openBranchPicker } from './BranchPicker'
import { canDictate, startDictation, stopDictation } from './Voice'
import { BrandMark } from './Rail'
import { TerminalView, type TerminalHandle } from './TerminalView'
import { FilesPanel, toggleFiles } from './Files'
import { PhoneSetup } from './PhoneSetup'

const ease = [0.23, 1, 0.32, 1] as const

export function Mobile() {
  const open = useStore((s) => s.panes[s.focused])
  return (
    <div className="relative h-full overflow-hidden">
      <List />
      <AnimatePresence>{open && <SessionScreen key={open} id={open} />}</AnimatePresence>
    </div>
  )
}

function List() {
  const sessions = useSessions()
  const conn = useStore((s) => s.conn)
  const host = useStore((s) => s.hub?.hostname)
  const [sheet, setSheet] = useState(false)

  return (
    <div className="flex h-full flex-col pt-[env(safe-area-inset-top)]">
      <header className="flex h-14 flex-none items-center gap-3 px-5">
        <BrandMark conn={conn} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold tracking-[-0.01em]">{host ?? 'Switchboard'}</div>
          <div className="text-[11.5px] text-smoke">{conn === 'open' ? `${sessions.filter((s) => s.state !== 'exited').length} live` : conn === 'connecting' ? 'Connecting…' : 'Offline · retrying'}</div>
        </div>
        <ListMenu />
      </header>

      <div className="flex-1 overflow-y-auto px-3 pb-28">
        <PhoneSetup />
        {sessions.length === 0 ? (
          <div className="px-3 pt-16">
            <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em]">Open a line.</h1>
            <p className="mt-2 max-w-[300px] text-[14px] text-fog">Start an agent on {host ?? 'your computer'} and drive it from here.</p>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {sessions.map((s, i) => (
              <motion.li
                key={s.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.03, duration: 0.35, ease }}
              >
                <button
                  className="flex w-full items-center gap-4 rounded-[14px] bg-raise/70 px-4 py-3.5 text-left shadow-[inset_0_0_0_1px_var(--color-rail)] active:bg-raise-2"
                  onClick={() => showSession(s.id, 0)}
                >
                  <SessionLamp id={s.id} size={11} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{s.title}</span>
                    <span className={`block truncate text-[12.5px] ${s.state === 'waiting' || s.limit ? 'text-flame' : 'text-smoke'}`}>
                      <span className="text-fog">@{s.name}</span> · {lineSubtitle(s)}
                    </span>
                  </span>
                </button>
              </motion.li>
            ))}
          </ul>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-panel via-panel/90 to-transparent px-4 pt-10 pb-[calc(16px+env(safe-area-inset-bottom))]">
        <button className="btn btn-primary pointer-events-auto !h-12 w-full !rounded-[14px] !text-[15px]" onClick={() => setSheet(true)}>
          <Plus size={18} /> New line
        </button>
      </div>

      <NewSheet open={sheet} onClose={() => setSheet(false)} />
    </div>
  )
}

function ListMenu() {
  const theme = useTheme()
  const me = useStore((s) => s.me)
  const many = useStore((s) => s.people.length > 1)
  const h = useStore((s) => s.hub)
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <button className="icon-btn !h-10 !w-10" aria-label="Menu" aria-haspopup="menu" onClick={() => setOpen((v) => !v)}>
        {me ? <Avatar p={me} size={26} /> : <Cog size={19} />}
      </button>
      <Menu open={open} onClose={() => setOpen(false)} className="w-[240px]">
        {me && <MenuHeading>{me.name}</MenuHeading>}
        {h && !h.local && h.desktop && me?.admin && (
          <MenuItem icon={<ScreenShare size={14} />} onClick={() => hub.screenStart(deviceInfo())}>
            See {h.hostname}’s screen
          </MenuItem>
        )}
        <MenuItem icon={<HistoryIcon size={14} />} onClick={() => useStore.setState({ history: '' })}>
          Search history
        </MenuItem>
        <MenuItem icon={<ActivityIcon size={14} />} onClick={openActivity}>
          Activity and stop all
        </MenuItem>
        <MenuItem icon={theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />} onClick={toggleTheme}>
          {theme === 'dark' ? 'Light' : 'Dark'} theme
        </MenuItem>
        <MenuItem icon={<Cog size={14} />} onClick={() => useStore.setState({ settings: 'terminal' })}>
          Settings
        </MenuItem>
        {many && (
          <>
            <MenuDivider />
            <MenuItem icon={<LogOut size={14} />} onClick={() => hub.signOut()}>
              Switch profile
            </MenuItem>
          </>
        )}
      </Menu>
    </div>
  )
}

function NewSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const profiles = useProfiles()
  useStore((s) => s.startIn)
  useStore((s) => s.projects)
  // The sheet always opens from the list, where no line is focused.
  const here = contextName(0)
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="fixed inset-0 z-30 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            className="fixed inset-x-0 bottom-0 z-40 rounded-t-[22px] bg-raise px-3 pt-2 pb-[calc(14px+env(safe-area-inset-bottom))] shadow-[0_-1px_0_var(--color-rail-2)]"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', stiffness: 420, damping: 40 }}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_, i) => i.offset.y > 80 && onClose()}
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-rail-2" />
            <div className="px-3 pb-3">
              <StartInPicker limit={8} scroll />
            </div>
            <button
              className="mx-0 mb-2 flex h-14 w-full items-center gap-4 rounded-[12px] px-3 text-left active:bg-raise-2"
              onClick={() => {
                onClose()
                useStore.setState({ palette: 'research' })
              }}
            >
              <Telescope size={16} className="text-flame" />
              <span className="flex-1 text-[16px]">Research a question</span>
            </button>
            <div className="label px-3 pb-2">{here ? `Open a line in ${here}` : 'Open a line'}</div>
            {profiles.map((p) => (
              <button
                key={p.id}
                className="flex h-14 w-full items-center gap-4 rounded-[12px] px-3 text-left active:bg-raise-2"
                onClick={() => {
                  onClose()
                  void openLine(p.id, { pane: 0 })
                }}
              >
                <Lamp color={p.color} size={12} state="working" level={0.3} />
                <span className="flex-1 text-[16px]">{p.name}</span>
                <span className="font-[family-name:var(--font-term)] text-[12px] text-smoke">{p.command.replace(/\.exe$/i, '')}</span>
              </button>
            ))}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}

function SessionScreen({ id }: { id: string }) {
  const s = useStore((st) => st.sessions[id])
  const filesOpen = useStore((st) => !!st.filesOpen[id])
  const term = useRef<TerminalHandle>(null)
  const [ctrl, setCtrl] = useState(false)
  const [menu, setMenu] = useState(false)
  const [compose, setCompose] = useState(false)
  const listening = useStore((st) => st.listening)
  const voiceButton = useStore((st) => st.ui.voiceButton)
  const back = (): void => useStore.setState({ panes: [null], focused: 0 })
  if (!s) return null

  const ctrlRef = { current: ctrl }
  const transform = (d: string): string => {
    if (!ctrlRef.current || d.length !== 1) return d
    setCtrl(false)
    const c = d.toUpperCase().charCodeAt(0)
    return c >= 64 && c <= 95 ? String.fromCharCode(c - 64) : d
  }
  const arrow = (k: 'A' | 'B' | 'C' | 'D'): string => (term.current?.appCursor() ? `\x1bO${k}` : `\x1b[${k}`)
  const keys: [string, () => void][] = [
    ['esc', () => term.current?.send('\x1b')],
    ['tab', () => term.current?.send('\t')],
    ['ctrl', () => setCtrl((v) => !v)],
    ['↑', () => term.current?.send(arrow('A'))],
    ['↓', () => term.current?.send(arrow('B'))],
    ['←', () => term.current?.send(arrow('D'))],
    ['→', () => term.current?.send(arrow('C'))],
    ['^C', () => term.current?.send('\x03')],
    ['/', () => term.current?.send('/')],
    ['⇧⏎', () => term.current?.send('\x1b\r')],
    ['⏎', () => term.current?.send('\r')]
  ]

  return (
    <motion.div
      className="absolute inset-0 z-20 flex flex-col bg-screen pt-[env(safe-area-inset-top)]"
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={{ type: 'spring', stiffness: 380, damping: 40 }}
    >
      <header className="flex h-12 flex-none items-center gap-2 border-b border-rail/70 bg-panel px-1.5">
        <button className="icon-btn !h-10 !w-10" aria-label="Back to lines" onClick={back}>
          <ChevronLeft size={22} />
        </button>
        <SessionLamp id={id} size={9} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-medium">{s.title}</div>
        </div>
        <span className={`pr-1 text-[12px] ${s.state === 'waiting' || s.limit ? 'text-flame' : 'text-smoke'}`}>{s.limit ? (s.limit.model ? 'Model limit' : 'Out of quota') : s.state === 'working' && s.step ? s.step : STATE_TEXT[s.state]}</span>
        <div className="relative">
          <button className="icon-btn !h-10 !w-10" aria-label="More" onClick={() => setMenu((v) => !v)}>
            <MoreHorizontal size={19} />
          </button>
          <Menu open={menu} onClose={() => setMenu(false)} className="w-[250px]">
            {s.state !== 'exited' && <MenuHeading>Continue in</MenuHeading>}
            {s.state !== 'exited' &&
              targets(s)
                .slice(0, 4)
                .map((t) => {
                  const l = targetLabel(t)
                  return (
                    <MenuItem key={t.name} icon={<ArrowRightLeft size={14} />} hint={l.hint} onClick={() => hub.continueTo(id, t.name)}>
                      {l.name}
                    </MenuItem>
                  )
                })}
            {s.state !== 'exited' && (
              <MenuItem icon={<AtSign size={14} />} onClick={() => setCompose(true)}>
                Message another line
              </MenuItem>
            )}
            {s.git && (
              <MenuItem icon={<GitBranch size={14} />} hint={s.git.branch} onClick={() => openBranchPicker(s)}>
                Branch or worktree
              </MenuItem>
            )}
            <MenuItem icon={<Paperclip size={14} />} onClick={() => toggleFiles(id)}>
              Files and links
            </MenuItem>
            {s.shots.length > 0 && (
              <MenuItem icon={<Camera size={14} />} hint={String(s.shots.length)} onClick={() => useStore.setState({ shots: { sessionId: id } })}>
                Screenshots
              </MenuItem>
            )}
            {(s.state !== 'exited' || s.shots.length > 0) && <MenuDivider />}
            {s.state === 'exited' && s.resumable && (
              <MenuItem icon={<Play size={14} />} onClick={() => hub.resume(id)}>
                Resume conversation
              </MenuItem>
            )}
            <MenuItem icon={<RotateCcw size={14} />} onClick={() => hub.restart(id)}>
              Restart line
            </MenuItem>
            {s.state !== 'exited' ? (
              <MenuItem icon={<Power size={14} />} danger onClick={() => hub.kill(id)}>
                End line
              </MenuItem>
            ) : (
              <MenuItem
                icon={<Trash2 size={14} />}
                danger
                onClick={() => {
                  hub.remove(id)
                  back()
                }}
              >
                Remove line
              </MenuItem>
            )}
          </Menu>
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col" onClick={() => term.current?.focus()}>
        <TerminalView id={id} focused compact agentKeys={s.agentKeys} transformInput={transform} handle={term} />
        {filesOpen && <FilesPanel sessionId={id} sheet />}
      </div>
      <AnimatePresence initial={false}>
        {s.limit && (s.limit.switchTo || s.limit.next) && (
          <motion.div className="pane-bar pane-bar-flame" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            <div className="flex items-center gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1 text-[13px]">@{s.name} {limitLabel(s.limit)}</span>
              {s.limit.switchTo ? (
                <button className="btn btn-primary !h-9" onClick={() => hub.switchModel(id)}>
                  Switch to {s.limit.switchTo.name.replace(/^Claude /, '')}
                </button>
              ) : (
                <button className="btn btn-primary !h-9" onClick={() => hub.continueTo(id, s.limit!.next!.name)}>
                  Continue in @{s.limit.next!.name}
                </button>
              )}
            </div>
          </motion.div>
        )}
        {!s.limit && s.declined?.next && (
          <motion.div className="pane-bar" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            <div className="flex items-center gap-2 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate text-[13px] text-fog">@{s.name} declined</span>
              <button className="btn btn-ghost !h-9" onClick={() => hub.dismissLimit(id)}>
                Dismiss
              </button>
              <button className="btn !h-9" onClick={() => hub.continueTo(id, s.declined!.next!.name)}>
                Try @{s.declined.next.name}
              </button>
            </div>
          </motion.div>
        )}
        {s.state === 'exited' && (
          <motion.div className="pane-bar" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            <div className="flex items-center gap-2 px-4 py-2.5">
              <span className="min-w-0 flex-1 text-[13px] text-fog">{s.restored ? 'Stopped when Switchboard restarted' : 'Line ended'}</span>
              <button className="btn btn-primary !h-9" onClick={() => (s.resumable ? hub.resume(id) : hub.restart(id))}>
                {s.resumable ? <Play size={14} /> : <RotateCcw size={14} />} {s.resumable ? 'Resume' : 'Restart'}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="keybar" onMouseDown={(e) => e.preventDefault()}>
        {canDictate && voiceButton && (
          <button
            aria-label="Hold to dictate"
            data-on={listening}
            onPointerDown={() => void startDictation(id)}
            onPointerUp={stopDictation}
            onPointerCancel={stopDictation}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Mic size={15} className="mx-auto" />
          </button>
        )}
        {keys.map(([label, fn]) => (
          <button key={label} data-on={label === 'ctrl' && ctrl} onClick={fn}>
            {label}
          </button>
        ))}
      </div>
      <Compose open={compose} from={id} onClose={() => setCompose(false)} />
    </motion.div>
  )
}

/** `@name message` from the phone: pick a line, write, send. */
function Compose({ open, from, onClose }: { open: boolean; from: string; onClose: () => void }) {
  const s = useStore((st) => st.sessions[from])
  const [to, setTo] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [attach, setAttach] = useState(false)
  if (!s) return null
  const list = targets(s)
  const pick = to ?? list[0]?.name ?? null
  const send = async (): Promise<void> => {
    if (!pick || !text.trim()) return
    onClose()
    const r = await hub.message(pick, text.trim(), { from, attach })
    setText('')
    if (r) toast(`Sent to @${r.name}`, 'info', { label: 'Open', run: () => showSession(r.id, 0) })
  }
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="fixed inset-0 z-30 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            className="fixed inset-x-0 bottom-0 z-40 rounded-t-[22px] bg-raise px-4 pt-2 pb-[calc(14px+env(safe-area-inset-bottom))] shadow-[0_-1px_0_var(--color-rail-2)]"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', duration: 0.4, bounce: 0 }}
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-rail-2" />
            <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-3" role="radiogroup" aria-label="Send to">
              {list.map((t) => (
                <button key={t.name} role="radio" aria-checked={pick === t.name} className="chip" onClick={() => setTo(t.name)}>
                  {targetLabel(t).name}
                </button>
              ))}
            </div>
            <textarea
              autoFocus
              className="field !text-[15px]"
              rows={3}
              placeholder={pick ? `Message ${targetLabel(list.find((t) => t.name === pick)!).name}` : 'No other lines here'}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="mt-3 flex items-center gap-3">
              <label className="flex flex-1 items-center gap-2 text-[13px] text-fog">
                <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} className="accent-[var(--color-flame)]" />
                Include @{s.name}’s last reply
              </label>
              <button className="btn btn-primary !h-10 !px-5" disabled={!pick || !text.trim()} onClick={() => void send()}>
                Send
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
