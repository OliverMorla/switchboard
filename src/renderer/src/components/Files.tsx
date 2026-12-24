import { useCallback, useEffect, useMemo, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { AppWindow, Copy, Download, ExternalLink, File, FileText, Film, Folder, FolderOpen, Image, Link2, RefreshCw, X } from 'lucide-react'
import type { Openable, OpenableKind } from '@shared/openables'
import { hub } from '@/lib/client'
import { copyItem, openItem, opensHere } from '@/lib/open'
import { otherPlace, placesOf } from '@/lib/browser'
import { ago } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { Tip } from './ui/tooltip'

const GROUPS: { kind: OpenableKind; label: string }[] = [
  { kind: 'image', label: 'Images' },
  { kind: 'doc', label: 'Documents' },
  { kind: 'video', label: 'Video and audio' },
  { kind: 'link', label: 'Links' },
  { kind: 'folder', label: 'Folders' },
  { kind: 'file', label: 'Other files' }
]

const ICON: Record<OpenableKind, typeof File> = { image: Image, doc: FileText, video: Film, link: Link2, folder: Folder, file: File }

export const bytes = (b: number): string =>
  b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b >= 1e3 ? `${Math.round(b / 1e3)} KB` : `${b} B`

export function toggleFiles(sessionId: string): void {
  const open = useStore.getState().filesOpen
  useStore.setState({ filesOpen: { ...open, [sessionId]: !open[sessionId] } })
}

/** The links, images, documents and folders a line has printed, each one click from open. */
export function FilesPanel({ sessionId, sheet = false }: { sessionId: string; sheet?: boolean }) {
  const state = useStore((s) => s.sessions[sessionId]?.state)
  const [items, setItems] = useState<Openable[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const load = useCallback(() => {
    setBusy(true)
    void hub.openables(sessionId).then((r) => {
      setBusy(false)
      if (r) setItems(r)
    })
  }, [sessionId])
  useEffect(load, [load])
  // While the agent works, new files and links keep turning up.
  useEffect(() => {
    if (state !== 'working') return
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [state, load])

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase()
    return words ? (items ?? []).filter((x) => `${x.name} ${x.shown}`.toLowerCase().includes(words)) : (items ?? [])
  }, [items, q])

  return (
    // On a phone it covers the terminal; taps inside mustn't reach it (they'd raise the keyboard).
    <aside className={`files-panel ${sheet ? 'files-sheet' : ''}`} aria-label="Files and links" onClick={(e) => e.stopPropagation()}>
      <div className="flex h-11 flex-none items-center gap-1 pr-1.5 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-ui font-medium text-chalk">
          Files and links{' '}
          {items && items.length > 0 && <span className="ml-0.5 font-normal text-smoke tabular-nums">{items.length}</span>}
        </h2>
        <Tip label="Refresh">
          <button className="icon-btn" aria-label="Refresh files and links" onClick={load} disabled={busy}>
            <RefreshCw size={14} className={busy ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>
        </Tip>
        <Tip label="Close">
          <button className="icon-btn" aria-label="Close files and links" onClick={() => toggleFiles(sessionId)}>
            <X size={15} />
          </button>
        </Tip>
      </div>
      {items && items.length > 8 && (
        <div className="flex-none px-3 pb-2">
          <input className="field !h-8 w-full !text-ui" placeholder="Filter" aria-label="Filter files and links" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {items === null ? (
          <div className="flex flex-col gap-3 px-2 pt-2" aria-busy="true" aria-label="Finding files and links">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <div className="h-4 w-4 animate-pulse rounded bg-raise-2" />
                <div className="flex flex-1 flex-col gap-1.5">
                  <div className="h-3 w-3/4 animate-pulse rounded bg-raise-2" />
                  <div className="h-2.5 w-1/2 animate-pulse rounded bg-raise-2" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="px-2 pt-2 text-ui leading-relaxed text-fog">
            Nothing to open yet. Links and file paths the agent prints show up here. You can also click a path in the terminal.
          </p>
        ) : shown.length === 0 ? (
          <p className="px-2 pt-2 text-ui text-fog">Nothing matches “{q}”.</p>
        ) : (
          <div className="flex flex-col gap-4">
            {GROUPS.map((g) => {
              const list = shown.filter((x) => x.kind === g.kind)
              if (!list.length) return null
              return (
                <section key={g.kind} aria-label={g.label}>
                  <h3 className="label px-2 pt-1 pb-1.5">{g.label}</h3>
                  {g.kind === 'image' ? (
                    <div className="grid grid-cols-2 gap-2 px-1">
                      {list.map((x) => (
                        <Thumb key={x.id} sessionId={sessionId} item={x} />
                      ))}
                    </div>
                  ) : (
                    <ul className="flex flex-col">
                      {list.map((x) => (
                        <Row key={x.id} sessionId={sessionId} item={x} />
                      ))}
                    </ul>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  )
}

const detail = (x: Openable): string => {
  if (x.kind === 'link') {
    const full = x.shown.replace(/^https?:\/\//, '')
    return full === x.name ? `Opens ${placesOf(x.url!).here}` : full
  }
  return [x.shown, x.size !== undefined ? bytes(x.size) : '', x.mtime ? ago(x.mtime) : ''].filter(Boolean).join(' · ')
}

function Thumb({ sessionId, item }: { sessionId: string; item: Openable }) {
  const [broken, setBroken] = useState(false)
  return (
    <Tip label={item.shown}>
      <button className="files-thumb" onClick={() => void openItem(sessionId, item)}>
        <span className="grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-[8px] bg-screen">
          {broken ? <Image size={18} className="text-smoke" aria-hidden /> : <img src={hub.fileUrl(sessionId, item)} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} className="h-full w-full object-cover" />}
        </span>
        <span className="block truncate px-0.5 pt-1.5 text-left text-meta text-fog">{item.name}</span>
      </button>
    </Tip>
  )
}

function Row({ sessionId, item }: { sessionId: string; item: Openable }) {
  const Icon = ICON[item.kind]
  const here = opensHere()
  // Links have two places to open in the desktop app; the button (or Ctrl+click) is the other one.
  const at = item.kind === 'link' ? placesOf(item.url!) : null
  return (
    <li className="files-row group">
      <Tip label={item.shown}>
        <button className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-2 text-left" onClick={(e) => void openItem(sessionId, item, at && otherPlace(e) ? 'other' : 'open')}>
          <Icon size={15} className="flex-none text-fog" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui text-chalk">{item.name}</span>
            <span className="block truncate text-meta text-smoke">{detail(item)}</span>
          </span>
        </button>
      </Tip>
      <span className="files-actions">
        {at?.other && (
          <Tip label={`Open ${at.other}`}>
            <button className="icon-btn !h-7 !w-7" aria-label={`Open ${item.name} ${at.other}`} onClick={() => void openItem(sessionId, item, 'other')}>
              {at.otherIs === 'panel' ? <AppWindow size={14} /> : <ExternalLink size={14} />}
            </button>
          </Tip>
        )}
        {item.kind !== 'link' && here && (
          <Tip label="Show in folder">
            <button className="icon-btn !h-7 !w-7" aria-label={`Show ${item.name} in its folder`} onClick={() => void openItem(sessionId, item, 'reveal')}>
              <FolderOpen size={14} />
            </button>
          </Tip>
        )}
        {item.kind !== 'link' && item.kind !== 'folder' && !here && (
          <Tip label="Download">
            <a className="icon-btn !h-7 !w-7" href={hub.fileUrl(sessionId, item, true)} download={item.name} aria-label={`Download ${item.name}`}>
              <Download size={14} />
            </a>
          </Tip>
        )}
        <Tip label={item.kind === 'link' ? 'Copy link' : 'Copy path'}>
          <button className="icon-btn !h-7 !w-7" aria-label={`Copy ${item.kind === 'link' ? 'link' : 'path'} of ${item.name}`} onClick={() => void copyItem(item)}>
            <Copy size={13} />
          </button>
        </Tip>
      </span>
    </li>
  )
}

/** An image or video from a line's output, in Switchboard's own viewer. */
export function Preview() {
  const p = useStore((s) => s.preview)
  const close = (): void => useStore.setState({ preview: null })
  useEffect(() => {
    if (!p) return
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [p])
  const here = opensHere()
  return (
    <AnimatePresence>
      {p && (
        <m.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <m.div
            role="dialog"
            aria-modal="true"
            aria-label={p.item.name}
            className="flex h-full w-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:h-[min(860px,92vh)] sm:w-[min(1200px,94vw)]"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.12 } }}
            transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
          >
            <div className="flex h-12 flex-none items-center gap-1 px-3 sm:px-1">
              <div className="mr-2 min-w-0 flex-1">
                <div className="truncate text-body font-medium text-white">{p.item.name}</div>
                <div className="truncate text-meta text-white/70">{detail(p.item)}</div>
              </div>
              {here ? (
                <>
                  <button className="btn btn-ghost !h-8 !text-white" onClick={() => void openItem(p.sessionId, p.item, 'app')}>
                    <ExternalLink size={14} aria-hidden /> Open
                  </button>
                  <button className="btn btn-ghost !h-8 !text-white" onClick={() => void openItem(p.sessionId, p.item, 'reveal')}>
                    <FolderOpen size={14} aria-hidden /> Show in folder
                  </button>
                </>
              ) : (
                <a className="icon-btn !text-white" href={hub.fileUrl(p.sessionId, p.item, true)} download={p.item.name} aria-label="Download">
                  <Download size={16} />
                </a>
              )}
              <button className="icon-btn !text-white" aria-label="Close" autoFocus onClick={close}>
                <X size={17} />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center">
              {p.item.kind === 'video' ? (
                <video src={hub.fileUrl(p.sessionId, p.item)} controls className="max-h-full max-w-full rounded-[10px]" />
              ) : (
                <img src={hub.fileUrl(p.sessionId, p.item)} alt={p.item.name} className="max-h-full max-w-full rounded-[10px] object-contain" draggable={false} />
              )}
            </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  )
}
