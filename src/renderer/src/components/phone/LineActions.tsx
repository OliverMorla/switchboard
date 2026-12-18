import { useState } from 'react'
import { ArrowRightLeft, AtSign, Camera, CopyPlus, GitBranch, GitFork, ListX, MonitorCog, Paperclip, Pause, Pencil, Pin, PinOff, Play, Power, RotateCcw, SquareTerminal, MessageSquareText, Trash2 } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { isShell, openBranchPicker, removeLines, setPinned, targetLabel, targets, useCanDeleteChat, useCanPin } from '@/lib/lines'
import { useCanPause } from '@/lib/resources'
import { showSession, toast, useStore } from '@/lib/store'
import { ChildList } from '../Children'
import { toggleFiles } from '../Files'
import { Sheet, SheetRow } from './Sheet'

type Step = 'main' | 'rename' | 'continue' | 'message' | 'side' | 'children'
const TITLE: Record<Exclude<Step, 'main'>, string> = { rename: 'Rename', continue: 'Continue in', message: 'Message another line', side: 'Move', children: 'Lines it opened' }

/** Everything you can do with a line: held down in the list, or from the line's own ⋯ button. */
export function LineActions({ id, onClose, view, onView }: { id: string | null; onClose: () => void; view?: 'chat' | 'terminal'; onView?: (v: 'chat' | 'terminal') => void }) {
  const s = useStore((st) => (id ? st.sessions[id] : undefined))
  const [step, setStep] = useState<Step>('main')
  const close = (): void => {
    onClose()
    setStep('main')
  }
  return (
    <Sheet open={!!s} onClose={close} title={step === 'main' ? (s?.title ?? '') : step === 'side' ? `Move to ${s?.side === 'wsl' ? 'Windows' : 'WSL'}` : TITLE[step]}>
      {s && step === 'main' && <Main s={s} close={close} go={setStep} view={view} onView={onView} />}
      {s && step === 'rename' && <Rename s={s} close={close} />}
      {s && step === 'continue' && (
        <>
          <p className="px-3 pb-3 text-[0.9375rem] leading-relaxed text-fog">Another agent picks up the work, with a brief of what was done.</p>
          {targets(s).map((t) => {
            const l = targetLabel(t)
            return (
              <SheetRow
                key={t.name}
                hint={l.hint}
                onClick={() => {
                  hub.continueTo(s.id, t.name)
                  close()
                }}
              >
                {l.name}
              </SheetRow>
            )
          })}
        </>
      )}
      {s && step === 'message' && <Message s={s} close={close} />}
      {s && step === 'side' && <Move s={s} close={close} />}
      {s && step === 'children' && <ChildList id={s.id} onOpen={close} />}
    </Sheet>
  )
}

function Main({ s, close, go, view, onView }: { s: SessionInfo; close: () => void; go: (s: Step) => void; view?: 'chat' | 'terminal'; onView?: (v: 'chat' | 'terminal') => void }) {
  const canFork = useStore((st) => !!st.agents.find((a) => a.id === s.kind)?.fork)
  const canPause = useCanPause()
  const canPin = useCanPin()
  const canDelete = useCanDeleteChat(s)
  const ended = s.state === 'exited'
  const agent = !isShell(s)
  const inside = !!onView
  const run = (f: () => void) => (): void => {
    close()
    f()
  }
  return (
    <>
      {inside && view && (
        <SheetRow icon={view === 'chat' ? <SquareTerminal size={20} /> : <MessageSquareText size={20} />} onClick={run(() => onView(view === 'chat' ? 'terminal' : 'chat'))}>
          {view === 'chat' ? 'Show the terminal' : 'Show the chat'}
        </SheetRow>
      )}
      {ended && (
        <SheetRow icon={s.resumable ? <Play size={20} /> : <RotateCcw size={20} />} onClick={run(() => (s.resumable ? hub.resume(s.id) : hub.restart(s.id)))}>
          {s.resumable ? 'Resume' : s.ssh ? 'Connect again' : 'Start again'}
        </SheetRow>
      )}
      {inside && !s.ssh && (
        <SheetRow icon={<Paperclip size={20} />} onClick={run(() => toggleFiles(s.id))}>
          Files and links
        </SheetRow>
      )}
      {s.shots.length > 0 && (
        <SheetRow icon={<Camera size={20} />} hint={s.shots.length} onClick={run(() => useStore.setState({ shots: { sessionId: s.id } }))}>
          Screenshots
        </SheetRow>
      )}
      {s.git && (
        <SheetRow icon={<GitBranch size={20} />} hint={s.git.branch} onClick={run(() => openBranchPicker(s))}>
          Branch
        </SheetRow>
      )}
      {!ended && !s.ssh && targets(s).length > 0 && (
        <>
          <SheetRow icon={<ArrowRightLeft size={20} />} onClick={() => go('continue')}>
            Continue in another agent
          </SheetRow>
          <SheetRow icon={<AtSign size={20} />} onClick={() => go('message')}>
            Message another line
          </SheetRow>
        </>
      )}
      <SheetRow icon={<CopyPlus size={20} />} onClick={run(() => void hub.duplicate(s.id, false, 0))}>
        Duplicate
      </SheetRow>
      {canFork && (
        <SheetRow icon={<CopyPlus size={20} />} onClick={run(() => void hub.duplicate(s.id, true, 0))}>
          Duplicate with this chat
        </SheetRow>
      )}
      {agent && (
        <SheetRow icon={<GitFork size={20} />} onClick={() => go('children')}>
          Lines it opened
        </SheetRow>
      )}
      {s.side && (
        <SheetRow icon={<MonitorCog size={20} />} hint={`Now on ${s.side === 'wsl' ? 'WSL' : 'Windows'}`} onClick={() => go('side')}>
          Move to {s.side === 'wsl' ? 'Windows' : 'WSL'}
        </SheetRow>
      )}
      {canPin && (
        <SheetRow icon={s.pinned ? <PinOff size={20} /> : <Pin size={20} />} onClick={run(() => setPinned(s, !s.pinned))}>
          {s.pinned ? 'Unpin' : 'Pin to top'}
        </SheetRow>
      )}
      <SheetRow icon={<Pencil size={20} />} onClick={() => go('rename')}>
        Rename
      </SheetRow>
      <div className="mx-3 my-3 h-px bg-rail-2" role="separator" />
      {!ended && (
        <>
          <SheetRow icon={<RotateCcw size={20} />} onClick={run(() => hub.restart(s.id))}>
            Restart
          </SheetRow>
          {canPause && s.resumable && (
            <SheetRow icon={<Pause size={20} />} hint="frees its memory" onClick={run(() => hub.pause(s.id))}>
              Pause
            </SheetRow>
          )}
          {!(canPause && s.resumable) && (
            <SheetRow icon={<Power size={20} />} onClick={run(() => hub.kill(s.id))}>
              End
            </SheetRow>
          )}
        </>
      )}
      <SheetRow icon={<ListX size={20} />} hint={s.chatId && 'Keeps the chat'} onClick={run(() => removeLines([s]))}>
        {ended ? 'Remove from list' : 'End and remove'}
      </SheetRow>
      {canDelete && (
        <SheetRow danger icon={<Trash2 size={20} />} onClick={run(() => useStore.setState({ deleteChatOf: s }))}>
          Delete chat for good…
        </SheetRow>
      )}
    </>
  )
}

/** Windows ⇄ WSL, in the same folder: with the conversation, or without it. */
function Move({ s, close }: { s: SessionInfo; close: () => void }) {
  const to = s.side === 'wsl' ? 'Windows' : 'WSL'
  const go = (fresh: boolean) => async (): Promise<void> => {
    close()
    const id = await hub.switchSide(s.id, 0, fresh)
    if (id) toast(`Moved @${s.name} to ${to}`)
  }
  const exact = s.kind === 'claude' || s.kind === 'codex'
  return (
    <div className="px-2">
      <p className="pb-5 text-[1rem] leading-relaxed text-fog">
        It starts again there, in the same folder.{s.state === 'working' ? ' This stops what it’s doing now.' : ''}
      </p>
      <button className="wide-btn !justify-center" data-main onClick={() => void go(false)()}>
        {isShell(s) ? `Open it on ${to}` : exact ? 'Bring the conversation' : 'Bring a summary'}
      </button>
      {!isShell(s) && (
        <button className="wide-btn mt-2 !justify-center" onClick={() => void go(true)()}>
          Start fresh, no context
        </button>
      )}
    </div>
  )
}

function Rename({ s, close }: { s: SessionInfo; close: () => void }) {
  const [v, setV] = useState(s.title)
  return (
    <form
      className="flex flex-col gap-3 px-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (v.trim() && v.trim() !== s.title) hub.rename(s.id, v.trim())
        close()
      }}
    >
      <input autoFocus className="h-13 rounded-[14px] bg-raise-2 px-4" aria-label="Name" value={v} maxLength={80} enterKeyHint="done" onFocus={(e) => e.currentTarget.select()} onChange={(e) => setV(e.target.value)} />
      <button className="wide-btn !justify-center" data-main>
        Save
      </button>
    </form>
  )
}

/** `@name message` from the phone: pick a line, write, send. */
function Message({ s, close }: { s: SessionInfo; close: () => void }) {
  const list = targets(s)
  const [to, setTo] = useState(list[0]?.name ?? '')
  const [text, setText] = useState('')
  const [attach, setAttach] = useState(false)
  const send = async (): Promise<void> => {
    close()
    const r = await hub.message(to, text.trim(), { from: s.id, attach })
    if (r) toast(`Sent to @${r.name}`, 'info', { label: 'Open', run: () => showSession(r.id, 0) })
  }
  return (
    <div className="px-2">
      <div className="no-scrollbar -mx-6 flex gap-2 overflow-x-auto px-6 pb-4" role="radiogroup" aria-label="Send to">
        {list.map((t) => (
          <button key={t.name} role="radio" aria-checked={to === t.name} className={`min-h-11 flex-none rounded-full px-4 text-[0.9375rem] font-medium ${to === t.name ? 'bg-flame text-on-flame' : 'bg-raise-2 text-chalk'}`} onClick={() => setTo(t.name)}>
            {targetLabel(t).name}
          </button>
        ))}
      </div>
      <textarea className="w-full rounded-[16px] bg-raise-2 px-4 py-3 leading-normal placeholder:text-smoke" rows={4} aria-label="Message" placeholder="What should it do?" value={text} onChange={(e) => setText(e.target.value)} />
      <label className="flex min-h-12 items-center gap-3 text-[0.9375rem] text-fog">
        <input type="checkbox" className="size-5 accent-[var(--color-flame)]" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
        Include @{s.name}’s last reply
      </label>
      <button className="wide-btn mt-2 !justify-center disabled:opacity-40" data-main disabled={!to || !text.trim()} onClick={() => void send()}>
        Send
      </button>
    </div>
  )
}
