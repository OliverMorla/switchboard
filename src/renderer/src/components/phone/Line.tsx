import { useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AudioLines, ChevronLeft, Mic, MoreHorizontal, Play, RotateCcw } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { limitLabel } from '@/lib/lines'
import { needsYou } from '@/lib/railGroups'
import { useStore } from '@/lib/store'
import { unlockVoice } from '@/lib/voice'
import { FilesPanel } from '../Files'
import type { TerminalHandle } from '../TerminalView'
import { canDictate, startDictation, stopDictation } from '../Voice'
import { Chat } from './Chat'
import { Composer } from './Composer'
import { LineActions } from './LineActions'
import { Mark } from './Mark'
import { TerminalView } from './parts'
import { VoiceCall } from './VoiceCall'

type View = 'chat' | 'terminal'
/** Agents whose conversation Switchboard can read while it happens. */
const CHATS = new Set(['claude', 'codex', 'opencode'])
const PREF = 'sb.phoneView'

/** One line, full screen: its conversation, or the terminal underneath it. */
export function Line({ id, onBack }: { id: string; onBack: () => void }) {
  const s = useStore((st) => st.sessions[id])
  const filesOpen = useStore((st) => !!st.filesOpen[id])
  const [pref, setPref] = useState<View>(() => (localStorage.getItem(PREF) === 'terminal' ? 'terminal' : 'chat'))
  const [more, setMore] = useState(false)
  const [call, setCall] = useState(false)
  if (!s) return null
  const chats = CHATS.has(s.kind)
  const view: View = chats ? pref : 'terminal'
  const setView = (v: View): void => {
    localStorage.setItem(PREF, v)
    setPref(v)
  }
  const ended = s.state === 'exited'
  return (
    <motion.main
      className="absolute inset-y-0 right-0 z-20 flex flex-col bg-panel pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)]"
      // Voice takes the whole screen, also sideways: in a car you only glance at it.
      style={{ left: call ? 0 : 'var(--list-w)' }}
      aria-label={s.title}
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={{ type: 'spring', bounce: 0, duration: 0.4 }}
    >
      <header className="flex min-h-14 flex-none items-center gap-1 px-2 split:min-h-12 split:pl-5" inert={call}>
        <button className="tap split:!hidden" aria-label="Back to your lines" onClick={onBack}>
          <ChevronLeft size={26} />
        </button>
        <div className="min-w-0 flex-1 py-1.5">
          <h1 className="truncate text-[1.0625rem] leading-[1.375rem] font-semibold tracking-[-0.012em]">{s.title}</h1>
          <p className="flex items-center gap-1.5 text-[0.875rem] leading-[1.25rem] text-smoke">
            <Mark s={s} />
            <span className="min-w-0 truncate">
              @{s.name}, {status(s)}
            </span>
          </p>
        </div>
        {chats && !ended && (
          <button
            className="tap"
            aria-label={`Talk to @${s.name}`}
            onClick={() => {
              // Phones only allow sound that starts with a tap.
              unlockVoice()
              setCall(true)
            }}
          >
            <AudioLines size={22} />
          </button>
        )}
        <button className="tap" aria-label="More" aria-haspopup="dialog" onClick={() => setMore(true)}>
          <MoreHorizontal size={22} />
        </button>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col" inert={call}>
        {view === 'chat' && <h2 className="sr-only">Conversation</h2>}
        {view === 'chat' ? <Chat key={id} s={s} onTerminal={() => setView('terminal')} /> : <Terminal s={s} />}
        <Bar s={s} />
        {view === 'chat' && !ended && <Composer key={`c-${id}`} s={s} />}
        {filesOpen && <FilesPanel sessionId={id} sheet />}
      </div>
      <AnimatePresence>{call && <VoiceCall s={s} onClose={() => setCall(false)} />}</AnimatePresence>
      <LineActions id={more ? id : null} onClose={() => setMore(false)} view={chats ? view : undefined} onView={setView} />
    </motion.main>
  )
}

const status = (s: SessionInfo): string =>
  s.state === 'exited' ? 'ended' : s.limit && !s.limit.warn ? 'out of quota' : s.menu || s.gate ? 'asks you something' : s.state === 'working' ? 'working' : s.state === 'starting' ? 'starting' : needsYou(s) ? 'your turn' : 'idle'

/** What's in the way, with the one thing to do about it. */
function Bar({ s }: { s: SessionInfo }) {
  const ended = s.state === 'exited'
  const limit = s.limit && (s.limit.switchTo || s.limit.next) ? s.limit : null
  const declined = !s.limit && !ended ? s.declined?.next : undefined
  if (!ended && !limit && !declined) return null
  return (
    <div className={`flex flex-none items-center gap-3 px-5 pt-3 ${ended ? 'pb-[calc(16px+var(--safe-b))]' : 'pb-2'}`} role="status">
      <p className="min-w-0 flex-1 text-[0.9375rem] leading-snug break-words hyphens-auto text-fog">
        {ended ? (s.paused ? (s.restored ? 'Paused when Switchboard restarted' : 'Paused. Its memory is free again.') : s.restored ? 'Stopped when Switchboard restarted' : 'This line has ended') : limit ? `@${s.name} ${limitLabel(limit)}` : `@${s.name} declined`}
      </p>
      {declined && (
        <button className="min-h-11 rounded-full px-3 text-[0.9375rem] text-fog" onClick={() => hub.dismissLimit(s.id)}>
          Dismiss
        </button>
      )}
      <button
        className="flex min-h-11 flex-none items-center gap-2 rounded-full bg-flame px-5 text-[0.9375rem] font-medium text-on-flame transition-transform active:scale-[0.97]"
        onClick={() => (ended ? (s.resumable ? hub.resume(s.id) : hub.restart(s.id)) : limit?.switchTo ? hub.switchModel(s.id) : hub.continueTo(s.id, (limit?.next ?? declined)!.name))}
      >
        {ended ? (
          <>
            {s.resumable ? <Play size={16} fill="currentColor" aria-hidden /> : <RotateCcw size={16} aria-hidden />} {s.resumable ? 'Resume' : 'Start again'}
          </>
        ) : limit?.switchTo ? (
          `Use ${limit.switchTo.name.replace(/^Claude /, '')}`
        ) : (
          `Use @${(limit?.next ?? declined)!.name}`
        )}
      </button>
    </div>
  )
}

/** The real screen, with the keys a phone's keyboard lacks. */
function Terminal({ s }: { s: SessionInfo }) {
  const term = useRef<TerminalHandle>(null)
  const [ctrl, setCtrl] = useState(false)
  const listening = useStore((st) => st.listening)
  const voiceButton = useStore((st) => st.ui.voiceButton)
  const transform = (d: string): string => {
    if (!ctrl || d.length !== 1) return d
    setCtrl(false)
    const c = d.toUpperCase().charCodeAt(0)
    return c >= 64 && c <= 95 ? String.fromCharCode(c - 64) : d
  }
  const arrow = (k: 'A' | 'B' | 'C' | 'D'): string => (term.current?.appCursor() ? `\x1bO${k}` : `\x1b[${k}`)
  const send = (f: () => string) => () => term.current?.send(f())
  const keys: [string, string, () => void][] = [
    ['esc', 'Escape', send(() => '\x1b')],
    ['tab', 'Tab', send(() => '\t')],
    ['ctrl', 'Control', () => setCtrl((v) => !v)],
    ['↑', 'Up', send(() => arrow('A'))],
    ['↓', 'Down', send(() => arrow('B'))],
    ['←', 'Left', send(() => arrow('D'))],
    ['→', 'Right', send(() => arrow('C'))],
    ['⏎', 'Enter', send(() => '\r')],
    ['^C', 'Control C', send(() => '\x03')],
    ['/', 'Slash', send(() => '/')],
    ['⇧⏎', 'New line', send(() => '\x1b\r')]
  ]
  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col bg-screen" onClick={() => term.current?.focus()}>
        <TerminalView id={s.id} focused compact agentKeys={s.agentKeys} transformInput={transform} handle={term} />
      </div>
      <div className="keybar" onMouseDown={(e) => e.preventDefault()}>
        {canDictate && voiceButton && (
          <button aria-label="Hold to dictate" data-on={listening} onPointerDown={() => void startDictation(s.id)} onPointerUp={stopDictation} onPointerCancel={stopDictation} onContextMenu={(e) => e.preventDefault()}>
            <Mic size={18} className="mx-auto" />
          </button>
        )}
        {keys.map(([label, name, fn]) => (
          <button key={label} aria-label={name} {...(label === 'ctrl' && { 'data-on': ctrl, 'aria-pressed': ctrl })} onClick={fn}>
            {label}
          </button>
        ))}
      </div>
    </>
  )
}
