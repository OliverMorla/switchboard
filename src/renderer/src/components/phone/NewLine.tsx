import { useMemo, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, FolderGit2, History as HistoryIcon, House, MessageCircle, SquareTerminal, Telescope } from 'lucide-react'
import type { Profile } from '@shared/protocol'
import { contextName, isShell, openLine, projectScore, useProjectList } from '@/lib/lines'
import { setStartIn, useProfiles, useStore } from '@/lib/store'
import { Sheet, SheetRow } from './Sheet'

/** Where, then who: the place sticks for next time, so most new lines are two taps. */
export function NewLine({ open, onClose, onOpened }: { open: boolean; onClose: () => void; onOpened?: (id: string) => void }) {
  const [picking, setPicking] = useState(false)
  const close = (): void => {
    onClose()
    setPicking(false)
  }
  return (
    <Sheet open={open} onClose={close} title={picking ? 'Start in' : 'New line'}>
      {picking ? <Places onDone={() => setPicking(false)} /> : <Agents onClose={close} onOpened={onOpened} onPlace={() => setPicking(true)} />}
    </Sheet>
  )
}

function Agents({ onClose, onOpened, onPlace }: { onClose: () => void; onOpened?: (id: string) => void; onPlace: () => void }) {
  const profiles = useProfiles()
  useStore((s) => s.startIn)
  useStore((s) => s.projects)
  const [busy, setBusy] = useState<string | null>(null)
  // The sheet opens from the list, where no line is focused.
  const here = contextName(0)
  const start = (id: string): void => {
    setBusy(id)
    void openLine(id, { pane: 0 })
      .then((line) => line && onOpened?.(line))
      .finally(() => {
      setBusy(null)
      onClose()
    })
  }
  const row = (p: Profile): React.ReactNode => (
    <SheetRow key={p.id} onClick={() => start(p.id)} disabled={busy !== null} hint={busy === p.id ? 'Opening…' : undefined} icon={isShell(p) ? <SquareTerminal size={20} /> : <Monogram name={p.name} />}>
      {p.name}
    </SheetRow>
  )
  const shells = profiles.filter(isShell)
  return (
    <>
      <button className="mb-3 flex min-h-14 w-full items-center gap-4 rounded-[16px] bg-raise-2 px-4 text-left" onClick={onPlace}>
        <FolderGit2 size={20} className="flex-none text-fog" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          <span className="text-fog">Start in </span>
          <span className="font-medium">{here ?? 'Home'}</span>
        </span>
        <ChevronRight size={18} className="flex-none text-smoke" aria-hidden />
      </button>
      {profiles.length === 0 && <p className="px-3 py-3 text-fog">No agents found. Open Settings on your computer to install one.</p>}
      {profiles.filter((p) => !isShell(p)).map(row)}
      {shells.length > 0 && <h3 className="px-3 pt-4 pb-1 text-[0.875rem] text-smoke">Terminals</h3>}
      {shells.map(row)}
      <div className="mx-3 my-3 h-px bg-rail-2" role="separator" />
      <SheetRow
        icon={<Telescope size={20} />}
        onClick={() => {
          onClose()
          useStore.setState({ palette: 'research' })
        }}
      >
        Research a question
      </SheetRow>
      <SheetRow
        icon={<HistoryIcon size={20} />}
        onClick={() => {
          onClose()
          useStore.setState({ history: '', historyTab: 'chats' })
        }}
      >
        Continue a past chat
      </SheetRow>
    </>
  )
}

const Monogram = ({ name }: { name: string }) => (
  <span className="grid size-8 flex-none place-items-center rounded-[10px] bg-raise-2 text-[0.875rem] font-semibold text-chalk" aria-hidden>
    {name.trim().charAt(0).toUpperCase()}
  </span>
)

function Places({ onDone }: { onDone: () => void }) {
  const projects = useProjectList()
  const start = useStore((s) => s.startIn)
  const scanning = useStore((s) => !!s.projects?.scanning)
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return projects
      .filter((p) => words.every((w) => `${p.name} ${p.display} ${p.stack ?? ''}`.toLowerCase().includes(w)))
      .sort((a, b) => projectScore(b) - projectScore(a))
      .slice(0, 60)
  }, [projects, q])
  const pick = (v: Parameters<typeof setStartIn>[0]) => (): void => {
    setStartIn(v)
    onDone()
  }
  const tick = (on: boolean): React.ReactNode => on && <Check size={18} className="text-chalk" aria-hidden />
  return (
    <>
      <div className="mb-3 flex items-center gap-1">
        <button className="tap -ml-1" aria-label="Back" onClick={onDone}>
          <ChevronLeft size={22} />
        </button>
        <input className="h-12 min-w-0 flex-1 rounded-[14px] bg-raise-2 px-4 outline-offset-0 placeholder:text-smoke" type="search" enterKeyHint="search" placeholder="Find a project" aria-label="Find a project" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div role="radiogroup" aria-label="Start in">
        {!q && (
          <>
            <SheetRow checked={start.kind === 'default'} icon={<House size={20} />} hint={tick(start.kind === 'default')} onClick={pick({ kind: 'default' })}>
              Home folder
            </SheetRow>
            <SheetRow checked={start.kind === 'general'} icon={<MessageCircle size={20} />} hint={tick(start.kind === 'general') || 'Questions, no project'} onClick={pick({ kind: 'general' })}>
              General
            </SheetRow>
          </>
        )}
        {shown.map((p) => {
          const on = start.kind === 'project' && start.id === p.id
          return (
            <SheetRow key={p.id} checked={on} icon={<FolderGit2 size={20} />} hint={tick(on) || p.stack} onClick={pick({ kind: 'project', id: p.id })}>
              {p.name}
            </SheetRow>
          )
        })}
      </div>
      {!shown.length && <p className="px-3 py-4 text-fog">{q ? `No project matches “${q}”.` : scanning ? 'Looking for your projects…' : 'No projects yet. Add a folder in Settings, Projects.'}</p>}
    </>
  )
}
