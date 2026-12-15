import { useEffect, useMemo, useState } from 'react'
import { Loader2, Search, Square } from 'lucide-react'
import type { FoundProject } from '@shared/protocol'
import { hub } from '@/lib/client'
import { toast, useStore } from '@/lib/store'

/**
 * Search this computer for projects and add the ones you pick (Settings → Projects, and Setup
 * the first time). The hub does the searching; this shows it as it goes.
 */
export function FindProjects() {
  const d = useStore((s) => s.discovery)
  const local = useStore((s) => !!s.hub?.local)
  const platform = useStore((s) => s.hub?.platform)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [touched, setTouched] = useState(false)
  const [adding, setAdding] = useState(false)

  // Git projects not in the list yet start ticked, until you change the selection yourself.
  useEffect(() => {
    if (!touched && d) setPicked(new Set(d.found.filter((f) => f.git && !f.added).map((f) => f.id)))
  }, [d, touched])

  const open = useMemo(() => (d?.found ?? []).filter((f) => !f.added), [d])
  const chosen = open.filter((f) => picked.has(f.id))

  if (!local) return <p className="text-[0.8125rem] text-smoke">Search from the computer Switchboard runs on: open Settings there.</p>

  const toggle = (f: FoundProject): void => {
    setTouched(true)
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(f.id)) n.delete(f.id)
      else n.add(f.id)
      return n
    })
  }
  const pickAll = (on: boolean): void => {
    setTouched(true)
    setPicked(new Set(on ? open.map((f) => f.id) : []))
  }
  const start = (): void => {
    setTouched(false)
    hub.discoverProjects()
  }
  const add = async (): Promise<void> => {
    setAdding(true)
    const r = await hub.addFoundProjects(chosen.map((f) => ({ where: f.where, path: f.path })))
    setAdding(false)
    if (r?.message) toast(r.message)
  }

  const where = platform === 'win32' ? 'every drive on this PC and your WSL home folder' : 'your home folder'
  const running = !!d?.running

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        {running ? (
          <button className="btn" onClick={() => hub.stopDiscovery()}>
            <Square size={13} /> Stop
          </button>
        ) : (
          <button className={d ? 'btn' : 'btn btn-primary'} onClick={start}>
            <Search size={14} /> {d ? 'Search again' : 'Search this computer'}
          </button>
        )}
        <p className="min-w-0 flex-1 text-[0.8125rem] text-fog" role="status" aria-live="polite">
          {!d && `Looks through ${where} for folders with .git, package.json, Cargo.toml and the like. It skips system folders, apps and node_modules, and nothing leaves this computer.`}
          {running && (
            <span className="inline-flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> Looked in {d!.scanned.toLocaleString()} folders, found {d!.found.length} project{d!.found.length === 1 ? '' : 's'} so far
            </span>
          )}
          {d && !running && !d.error && (d.found.length ? `Found ${d.found.length} project${d.found.length === 1 ? '' : 's'} in ${d.scanned.toLocaleString()} folders${d.partial ? ', stopped before it looked everywhere' : ''}.` : 'No projects found. Add a folder above if yours are somewhere unusual.')}
          {d?.error}
        </p>
      </div>

      {!!d?.found.length && (
        <>
          <ul className="max-h-[360px] space-y-1 overflow-y-auto rounded-[12px] bg-raise/60 p-2 shadow-[inset_0_0_0_1px_var(--color-rail)]">
            {d.found.map((f) => (
              <li key={f.id}>
                <label className={`flex min-h-11 items-center gap-3 rounded-[9px] px-3 py-1.5 ${f.added ? '' : 'cursor-pointer hover:bg-raise'}`}>
                  <input
                    type="checkbox"
                    className="h-4 w-4 flex-none accent-[var(--color-flame)]"
                    checked={f.added || picked.has(f.id)}
                    disabled={f.added}
                    onChange={() => toggle(f)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.8125rem] text-chalk">{f.name}</span>
                    <span className="block truncate font-[family-name:var(--font-term)] text-[0.71875rem] text-smoke">{f.display}</span>
                  </span>
                  {f.stack && <span className="tag flex-none">{f.stack}</span>}
                  {platform === 'win32' && <span className="tag flex-none">{f.where === 'wsl' ? 'WSL' : 'Windows'}</span>}
                  {f.added ? <span className="flex-none text-[0.75rem] text-smoke">Added</span> : !f.git && <span className="flex-none text-[0.75rem] text-smoke">No git</span>}
                </label>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" disabled={!chosen.length || adding} onClick={() => void add()}>
              {adding ? <Loader2 size={14} className="animate-spin" /> : null} Add {chosen.length} project{chosen.length === 1 ? '' : 's'}
            </button>
            <button className="btn btn-ghost" disabled={!open.length} onClick={() => pickAll(true)}>
              Select all
            </button>
            <button className="btn btn-ghost" disabled={!picked.size} onClick={() => pickAll(false)}>
              Select none
            </button>
            <span className="text-[0.75rem] text-smoke">Several from one folder are added as that folder, so new projects there show up too.</span>
          </div>
        </>
      )}
    </div>
  )
}
