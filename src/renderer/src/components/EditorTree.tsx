import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronRight, File, FilePlus2, KeyRound, Link2, RefreshCw } from 'lucide-react'
import { baseName, dirName, findPaths, isEnvFile, type FileEntry } from '@shared/files'
import { unsaved, useEditor } from '@/lib/editor'
import { createFile, openElsewhere, openFile, refreshTree, toggleDir, useTree } from '@/lib/editorFiles'
import { isMac } from '@/lib/platform'
import { useShallow } from 'zustand/react/shallow'
import { Tip } from './ui/tooltip'

/** A row of the folder as it's drawn: what's open, flattened. */
type Row = { path: string; level: number; entry: FileEntry } | { path: string; level: number; note: string }

/** The line's folder: quick open on top, then its env files, then everything. */
export function EditorTree({ k, name, active, full, onPick }: { k: string; name: string; active: string | null; full: boolean; onPick: () => void }) {
  const tree = useTree((s) => s[k])
  const [q, setQ] = useState('')
  const [making, setMaking] = useState(false)
  const pick = (path: string): void => {
    openFile(k, path)
    setQ('')
    onPick()
  }
  const env = tree?.env ?? []
  return (
    <div className="ed-tree" data-full={full}>
      <QuickOpen q={q} setQ={setQ} paths={tree?.paths ?? null} onPick={pick} />
      {!q.trim() && (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {env.length > 0 && (
            <section aria-label="Env files" className="pb-3">
              <h3 className="label flex h-7 items-center px-2">Env files</h3>
              <ul>
                {env.slice(0, 12).map((p) => (
                  <li key={p}>
                    <Tip label={dirName(p) ? p : undefined}>
                      <button className="ed-row pl-2" data-on={p === active} aria-current={p === active || undefined} onClick={() => pick(p)}>
                        <KeyRound size={13} aria-hidden />
                        <span className="flex-none">{baseName(p)}</span>
                        {dirName(p) && <span className="min-w-0 truncate text-meta text-smoke">{dirName(p)}</span>}
                      </button>
                    </Tip>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-label={name}>
            <div className="flex h-7 items-center gap-0.5 pl-2">
              <h3 className="label min-w-0 flex-1 truncate" title={name}>
                {name}
              </h3>
              <Tip label="New file">
                <button className="icon-btn !h-6 !w-6" aria-label="New file" aria-expanded={making} onClick={() => setMaking((v) => !v)}>
                  <FilePlus2 size={13.5} />
                </button>
              </Tip>
              <Tip label="Refresh">
                <button className="icon-btn !h-6 !w-6" aria-label="Refresh files" onClick={() => refreshTree(k)}>
                  <RefreshCw size={12.5} />
                </button>
              </Tip>
            </div>
            {making && <NewFile k={k} from={active ? dirName(active) : ''} done={() => setMaking(false)} created={onPick} />}
            <Folder k={k} active={active} onPick={pick} />
          </section>
        </div>
      )}
      <Elsewhere k={k} />
    </div>
  )
}

/** Type part of a name; the list under it is the answer. Ctrl+P (⌘P) gets here from anywhere in the panel. */
function QuickOpen({ q, setQ, paths, onPick }: { q: string; setQ: (q: string) => void; paths: string[] | null; onPick: (p: string) => void }) {
  const id = useId()
  const [at, setAt] = useState(0)
  const hits = useMemo(() => (paths ? findPaths(q, paths, 60) : []), [q, paths])
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => setAt(0), [q])
  useEffect(() => list.current?.children[at]?.scrollIntoView({ block: 'nearest' }), [at])
  const on = !!q.trim()
  return (
    <>
      <div className="flex-none p-2">
        <input
          data-go-to-file
          className="field !h-8 !rounded-[7px] !px-2.5 !text-ui"
          role="combobox"
          aria-label="Go to file"
          aria-expanded={on}
          aria-controls={on ? id : undefined}
          aria-activedescendant={on && hits[at] ? `${id}-${at}` : undefined}
          aria-autocomplete="list"
          placeholder={`Go to file   ${isMac ? '⌘P' : 'Ctrl+P'}`}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && q) {
              e.stopPropagation()
              return setQ('')
            }
            if (e.key === 'Enter') {
              // The file may take the keyboard at once: without this, the same Enter would be typed into it.
              e.preventDefault()
              if (hits[at]) onPick(hits[at]!)
              return
            }
            const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
            if (!step || !hits.length) return
            e.preventDefault()
            setAt((at + step + hits.length) % hits.length)
          }}
        />
        <span className="sr-only" role="status">
          {on && paths ? (hits.length ? `${hits.length} file${hits.length === 1 ? '' : 's'}` : 'No files match') : ''}
        </span>
      </div>
      {on && (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {!paths ? (
            <p className="px-2 pt-1 text-ui text-fog">Loading files…</p>
          ) : !hits.length ? (
            <p className="px-2 pt-1 text-ui leading-relaxed text-fog">No file matches “{q.trim()}”. Installed and generated folders aren’t searched.</p>
          ) : (
            <ul ref={list} id={id} role="listbox" aria-label="Files">
              {hits.map((p, i) => (
                <li key={p} id={`${id}-${i}`} role="option" aria-selected={i === at} className="ed-row pl-2" data-hit={i === at} title={p} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(p)}>
                  {isEnvFile(p) ? <KeyRound size={13} aria-hidden /> : <File size={13} aria-hidden />}
                  <span className="max-w-[70%] flex-none truncate">{baseName(p)}</span>
                  <span className="min-w-0 truncate text-meta text-smoke">{dirName(p)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  )
}

function NewFile({ k, from, done, created }: { k: string; from: string; done: () => void; created: () => void }) {
  const [name, setName] = useState(from ? `${from}/` : '')
  const [busy, setBusy] = useState(false)
  const back = (): void => {
    done()
    document.querySelector<HTMLElement>('[data-go-to-file]')?.focus()
  }
  return (
    <form
      className="px-1 pt-1 pb-2"
      onSubmit={(e) => {
        e.preventDefault()
        const path = name.trim().replace(/\\/g, '/').replace(/^\.?\//, '')
        if (!path || path.endsWith('/') || busy) return
        setBusy(true)
        void createFile(k, path).then((ok) => {
          setBusy(false)
          if (!ok) return
          done()
          created()
        })
      }}
    >
      <input
        autoFocus
        className="field !h-8 !rounded-[7px] !px-2.5 !text-ui"
        aria-label="New file’s name"
        placeholder=".env.local"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          back()
        }}
      />
      <p className="px-1 pt-1.5 text-meta text-smoke">Enter creates it, Esc cancels.</p>
    </form>
  )
}

function Folder({ k, active, onPick }: { k: string; active: string | null; onPick: (p: string) => void }) {
  const tree = useTree((s) => s[k])
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<string | null>(null)
  const rows = useMemo(() => {
    const out: Row[] = []
    const open = new Set(tree?.open)
    const walk = (dir: string, level: number): void => {
      const list = tree?.dirs[dir]
      if (list === 'failed') return void out.push({ path: `${dir}\0`, level, note: 'Couldn’t read this folder' })
      if (!list) return void (level > 1 && out.push({ path: `${dir}\0`, level, note: 'Reading…' }))
      if (!list.length) return void out.push({ path: `${dir}\0`, level, note: 'Empty' })
      for (const entry of list) {
        const path = dir ? `${dir}/${entry.name}` : entry.name
        out.push({ path, level, entry })
        if (entry.dir && open.has(path)) walk(path, level + 1)
      }
    }
    walk('', 1)
    return out
  }, [tree])
  const real = rows.filter((r): r is Extract<Row, { entry: FileEntry }> => 'entry' in r)
  const here = real.some((r) => r.path === at) ? at : real.some((r) => r.path === active) ? active : (real[0]?.path ?? null)

  const go = (path: string | undefined): void => {
    if (path === undefined) return
    setAt(path)
    box.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus()
  }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    // The row that has the keyboard, however it got it (a screen reader can put it anywhere).
    const on = (e.target as HTMLElement).dataset.path ?? here
    const i = real.findIndex((r) => r.path === on)
    const r = real[i]
    if (!r || e.ctrlKey || e.metaKey || e.altKey) return
    const open = r.entry.dir && !!tree?.open.includes(r.path)
    switch (e.key) {
      case 'ArrowDown': go(real[i + 1]?.path); break
      case 'ArrowUp': go(real[i - 1]?.path); break
      case 'Home': go(real[0]?.path); break
      case 'End': go(real.at(-1)?.path); break
      case 'ArrowRight':
        if (r.entry.dir && !open) toggleDir(k, r.path, true)
        else if (open && real[i + 1]?.level === r.level + 1) go(real[i + 1]!.path)
        break
      case 'ArrowLeft':
        if (open) toggleDir(k, r.path, false)
        else if (dirName(r.path)) go(dirName(r.path))
        break
      case 'Enter':
      case ' ':
        if (r.entry.dir) toggleDir(k, r.path)
        else onPick(r.path)
        break
      default: return
    }
    e.preventDefault()
  }

  if (!tree?.dirs['']) return <Waiting />
  return (
    <div ref={box} role="tree" aria-label="Files" onKeyDown={onKeyDown}>
      {rows.map((r) => {
        const pad = 8 + (r.level - 1) * 12
        if ('note' in r)
          return (
            <div key={r.path} role="none" className="flex h-7 items-center text-ui text-smoke" style={{ paddingLeft: pad + 20 }}>
              {r.note}
            </div>
          )
        const open = r.entry.dir ? !!tree.open.includes(r.path) : undefined
        return (
          <div
            key={r.path}
            role="treeitem"
            aria-level={r.level}
            aria-expanded={open}
            aria-selected={r.path === active}
            tabIndex={r.path === here ? 0 : -1}
            data-path={r.path}
            // An env file is already marked in the list above.
            data-on={r.path === active && !tree.env.slice(0, 12).includes(r.path)}
            className="ed-row"
            style={{ paddingLeft: pad }}
            title={dirName(r.path) ? r.path : undefined}
            onClick={() => {
              setAt(r.path)
              if (r.entry.dir) toggleDir(k, r.path)
              else onPick(r.path)
            }}
          >
            {r.entry.dir ? <ChevronRight size={13} className="ed-chev" aria-hidden /> : isEnvFile(r.path) ? <KeyRound size={13} aria-hidden /> : <File size={13} aria-hidden />}
            <span className={`min-w-0 truncate ${r.entry.dir ? 'text-chalk' : ''}`}>{r.entry.name}</span>
            {r.entry.link && (
              <>
                <Link2 size={12} aria-hidden />
                <span className="sr-only">, a link</span>
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** The folder's place until it's read. */
function Waiting() {
  return (
    <div className="flex flex-col gap-2.5 px-2 pt-2" aria-busy="true" aria-label="Loading files">
      {[60, 45, 70, 52, 38, 64].map((w) => (
        <div key={w} className="flex h-[18px] items-center gap-2">
          <span className="h-3 w-3 animate-pulse rounded bg-raise-2 motion-reduce:animate-none" />
          <span className="h-3 animate-pulse rounded bg-raise-2 motion-reduce:animate-none" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  )
}

/** Unsaved files in another project's folder, one click away. */
function Elsewhere({ k }: { k: string }) {
  const others = useEditor(
    useShallow((s) =>
      unsaved(s)
        .filter((x) => x.space.key !== k)
        .map((x) => `${x.space.key}\n${x.files.length}\n${x.space.name}`)
    )
  )
  if (!others.length) return null
  return (
    <div className="flex-none border-t border-rail p-2">
      {others.map((o) => {
        const [key, n, name] = o.split('\n') as [string, string, string]
        return (
          <button key={key} className="ed-row pl-2" onClick={() => openElsewhere(key)}>
            <span className="ed-dot flex-none" aria-hidden />
            <span className="min-w-0 truncate">
              {n} unsaved in {name}
            </span>
          </button>
        )
      })}
    </div>
  )
}
