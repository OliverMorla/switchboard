import type { ReactNode } from 'react'
import { FolderOpen, House, MessageCircle } from 'lucide-react'
import { useProjectList } from '@/lib/lines'
import { desktop } from '@/lib/platform'
import { setStartIn, useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { Tip } from './ui/tooltip'

/**
 * "Start in" row: home, General (questions and research, no project), the most recent projects, or a folder. The chosen chip lights up
 * like a patched jack; new lines from an empty pane open there.
 */
export function StartInPicker({ limit = 5, scroll = false }: { limit?: number; scroll?: boolean }) {
  const start = useStore((s) => s.startIn)
  const projects = useProjectList()
  const local = useStore((s) => !!s.hub?.local)
  const home = useStore((s) => s.hub?.homeDir)

  const selected = start.kind === 'project' ? projects.find((p) => p.id === start.id) : undefined
  const recent = projects.slice(0, limit)
  const chips = selected && !recent.includes(selected) ? [selected, ...recent.slice(0, limit - 1)] : recent
  const folder = start.kind === 'folder' && local ? start.path : null
  const general = start.kind === 'general'
  const atHome = !selected && !folder && !general

  const pickFolder = async (): Promise<void> => {
    const dir = await desktop?.pickFolder(folder ?? home)
    if (dir) setStartIn({ kind: 'folder', path: dir })
  }

  return (
    <div
      role="radiogroup"
      aria-label="Start in"
      className={`flex items-center gap-1.5 ${scroll ? 'no-scrollbar -mx-4 overflow-x-auto px-4' : 'flex-wrap'}`}
    >
      <span className="label mr-1.5 flex-none">Start in</span>
      <Chip on={atHome} onClick={() => setStartIn({ kind: 'default' })} title="Each line's own folder (usually home)">
        <House size={12} />
        Home
      </Chip>
      <Chip on={general} onClick={() => setStartIn({ kind: 'general' })} title="Questions outside a project">
        <MessageCircle size={12} />
        General
      </Chip>
      {chips.map((p) => (
        <Chip key={p.id} on={selected?.id === p.id} title={`${p.display}${p.branch ? ` · ${p.branch}` : ''}`} onClick={() => setStartIn({ kind: 'project', id: p.id })}>
          {p.name}
        </Chip>
      ))}
      {folder && (
        <Chip on title={folder}>
          <FolderOpen size={12} />
          {folder.replace(/\\/g, '/').split('/').filter(Boolean).pop()}
        </Chip>
      )}
      {projects.length > chips.length && (
        <button className="chip-link" onClick={() => useStore.setState({ palette: 'projects' })}>
          All {projects.length}
          <Kbd s={{ a: 'projects' }} />
        </button>
      )}
      {local && desktop && (
        <button className="chip-link" onClick={pickFolder}>
          <FolderOpen size={12} />
          Folder…
        </button>
      )}
    </div>
  )
}

function Chip({ on, onClick, title, children }: { on: boolean; onClick?: () => void; title?: string; children: ReactNode }) {
  return (
    <Tip label={title}>
      <button role="radio" aria-checked={on} className="chip" onClick={onClick}>
        {children}
      </button>
    </Tip>
  )
}
