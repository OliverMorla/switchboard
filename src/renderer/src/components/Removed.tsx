import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Trash2, Undo2, X } from 'lucide-react'
import type { RemovedLine } from '@shared/protocol'
import { hub } from '@/lib/client'
import { bringBack, kindLabel } from '@/lib/lines'
import { ago } from '@/lib/platform'
import { SIDE_LABEL } from '@/lib/railGroups'
import { groupRemoved, type RemovedGroup } from '@/lib/removed'
import { toast, useStore } from '@/lib/store'
import { useTabTrap } from '@/lib/tabTrap'

const when = (t: number): string => (ago(t) === 'now' ? 'just now' : `${ago(t)} ago`)
const count = (n: number): string => `${n} line${n === 1 ? '' : 's'}`
export const openRemoved = (): void => useStore.setState({ removedOpen: true })

/** Lines that left the list, by project. Putting them back starts nothing. */
export function RemovedDialog() {
  const open = useStore((s) => s.removedOpen)
  return <AnimatePresence>{open && <Dialog />}</AnimatePresence>
}

function Dialog() {
  const close = (): void => useStore.setState({ removedOpen: false })
  const box = useRef<HTMLDivElement>(null)
  useTabTrap(box)
  const [lines, setLines] = useState<RemovedLine[] | null>(null)
  const [find, setFind] = useState('')
  const [on, setOn] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [clear, setClear] = useState(false)
  /** Lines about to be forgotten for good. */
  const [gone, setGone] = useState<string[] | null>(null)
  const canForget = useStore((s) => (s.hub?.api ?? 1) >= 18)
  useEffect(() => void hub.removed().then((r) => setLines(r ?? [])), [])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && close())
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const groups = useMemo(() => groupRemoved(lines ?? [], find), [lines, find])

  const back = async (ids: string[]): Promise<void> => {
    setBusy(true)
    const ok = await bringBack(ids)
    setBusy(false)
    if (ok) close()
  }
  const forget = async (ids: string[]): Promise<void> => {
    setBusy(true)
    const r = await hub.forgetLines(ids)
    setBusy(false)
    setGone(null)
    if (!r) return
    setLines(r.lines)
    setOn(new Set([...on].filter((id) => !ids.includes(id))))
    toast(`Deleted ${count(r.count)} for good`)
  }
  const toggle = (ids: string[], add: boolean): void =>
    setOn((was) => {
      const next = new Set(was)
      for (const id of ids) add ? next.add(id) : next.delete(id)
      return next
    })

  return (
    <motion.div
      className="fixed inset-0 z-40 flex items-start justify-center bg-[var(--sb-overlay)] p-4 pt-[10vh] phone:p-0"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <motion.div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="removed-title"
        className="flex max-h-[76vh] w-full max-w-[600px] flex-col rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] phone:h-full phone:max-h-none phone:rounded-none phone:pt-[env(safe-area-inset-top)]"
        initial={{ opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.1 } }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      >
        <header className="flex flex-none items-start gap-3 pt-5 pr-3 pb-3 pl-6">
          <div className="min-w-0 flex-1">
            <h2 id="removed-title" className="text-[1.0625rem] font-semibold tracking-[-0.015em]">
              Removed lines
            </h2>
            <p className="mt-1 text-[0.8125rem] leading-relaxed text-fog">Put them back in the list with their last screen. Nothing starts until you resume one.</p>
          </div>
          <button autoFocus className="icon-btn" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </header>

        {(lines?.length ?? 0) > 8 && (
          <div className="flex-none px-6 pb-3">
            <input className="field !h-9 phone:!h-11 phone:!text-[1rem]" type="search" aria-label="Find a removed line" placeholder="Find by name, project or who opened it" value={find} onChange={(e) => setFind(e.target.value)} />
          </div>
        )}

        <div className="min-h-[120px] flex-1 overflow-y-auto px-3 pb-3">
          {!lines ? (
            <p className="px-3 py-5 text-[0.875rem] text-fog" aria-busy="true">
              Looking…
            </p>
          ) : !lines.length ? (
            <p className="px-3 py-5 text-[0.875rem] leading-relaxed text-fog">Nothing here yet. Lines you remove from the list are kept here, so you can put them back.</p>
          ) : !groups.length ? (
            <p className="px-3 py-5 text-[0.875rem] text-fog">No removed line matches “{find.trim()}”.</p>
          ) : (
            groups.map((g) => <Group key={g.key} g={g} on={on} toggle={toggle} busy={busy} back={(ids) => void back(ids)} forget={canForget ? setGone : undefined} />)
          )}
        </div>

        {!!lines?.length && (
          <footer className="flex flex-none flex-wrap items-center gap-2 border-t border-rail px-6 py-3.5">
            {gone ? (
              <>
                <p className="min-w-[200px] flex-1 text-[0.8125rem] text-fog" role="alert">
                  Delete {named(lines, gone)} for good? {gone.length === 1 ? 'Its last screen and everything it printed go' : 'Their last screens and everything they printed go'} too. You can’t undo this. {gone.length === 1 ? 'Its chat stays' : 'Their chats stay'} in past chats.
                </p>
                <button className="btn btn-ghost !h-9 phone:!h-11" disabled={busy} onClick={() => setGone(null)}>
                  Cancel
                </button>
                <button className="btn btn-danger !h-9 phone:!h-11" disabled={busy} onClick={() => void forget(gone)}>
                  {busy ? 'Deleting…' : `Delete ${count(gone.length)}`}
                </button>
              </>
            ) : clear ? (
              <>
                <p className="min-w-[180px] flex-1 text-[0.8125rem] text-fog">Forget all {lines.length}? Their chats stay in past chats, and what they printed stays in Line output.</p>
                <button className="btn btn-ghost !h-9" onClick={() => setClear(false)}>
                  Cancel
                </button>
                <button className="btn btn-danger !h-9" onClick={() => void hub.forgetRemoved().then((r) => r && (setLines(r), setOn(new Set()), setClear(false)))}>
                  Forget them
                </button>
              </>
            ) : (
              <>
                <button className="btn btn-ghost !h-9 -ml-3" onClick={() => setClear(true)}>
                  Clear this list…
                </button>
                {canForget && on.size > 0 && (
                  <button className="btn btn-ghost btn-danger !h-9" disabled={busy} onClick={() => setGone([...on])}>
                    Delete {count(on.size)}…
                  </button>
                )}
                <span className="flex-1" />
                <button className="btn btn-primary !h-9 !px-4" disabled={!on.size || busy} onClick={() => void back([...on])}>
                  {busy ? 'Putting them back…' : on.size ? `Put back ${count(on.size)}` : 'Pick lines to put back'}
                </button>
              </>
            )}
          </footer>
        )}
      </motion.div>
    </motion.div>
  )
}

/** “@codex”, or how many, and from where when it's all one project. */
function named(lines: RemovedLine[], ids: string[]): string {
  const l = lines.filter((x) => ids.includes(x.id))
  if (l.length === 1) return `@${l[0]!.name}`
  return `${count(l.length)}${new Set(l.map((x) => x.place)).size === 1 ? ` from ${l[0]!.place}` : ''}`
}

function Group({ g, on, toggle, busy, back, forget }: { g: RemovedGroup; on: Set<string>; toggle: (ids: string[], add: boolean) => void; busy: boolean; back: (ids: string[]) => void; forget?: (ids: string[]) => void }) {
  const ids = g.rows.map((r) => r.line.id)
  return (
    <section className="mt-4 first:mt-1" aria-label={g.place}>
      <div className="flex items-center gap-2 px-3 pb-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 truncate text-[0.8125rem] font-medium text-chalk phone:text-[0.9375rem]">{g.place}</h3>
            {g.side && <span className="tag flex-none !h-4 !px-1.5">{SIDE_LABEL[g.side].tag}</span>}
          </div>
          <p className="text-[0.75rem] text-fog phone:text-[0.875rem]">last used {when(g.at)}</p>
        </div>
        <button className="btn btn-ghost !h-8 flex-none !text-[0.78125rem]" disabled={busy} aria-label={`Put back all ${count(ids.length)} of ${g.place}`} onClick={() => back(ids)}>
          <Undo2 size={13} aria-hidden /> {ids.length === 1 ? 'Put back' : `Put back all ${ids.length}`}
        </button>
        {forget && (
          <button className="icon-btn flex-none phone:!size-11" disabled={busy} title="Delete for good" aria-label={`Delete ${ids.length === 1 ? 'the line' : `all ${count(ids.length)}`} of ${g.place} for good`} onClick={() => forget(ids)}>
            <Trash2 size={14} aria-hidden />
          </button>
        )}
      </div>
      <ul>
        {g.rows.map(({ line: l, depth, under }) => (
          <li key={l.id}>
            <label className="flex min-h-[44px] items-center gap-3 rounded-[10px] px-3 py-1.5 hover:bg-raise" style={{ paddingLeft: 12 + Math.min(depth, 3) * 20 }}>
              {/* A line takes its helpers along; each can still be left out. */}
              <input type="checkbox" className="size-4 flex-none accent-[var(--color-flame)]" checked={on.has(l.id)} onChange={(e) => toggle([l.id, ...under], e.target.checked)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.84375rem] text-chalk phone:text-[1rem]">{l.title}</span>
                <span className="block truncate text-[0.75rem] text-fog phone:text-[0.875rem]">
                  @{l.name}, {kindLabel(l.kind)}
                  {depth === 0 && l.parent?.name ? `, opened by @${l.parent.name}` : ''}, removed {when(l.removedAt)}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** With an empty list: where you left off, one click away. */
export function LastWorked() {
  const [g, setG] = useState<{ last: RemovedGroup; all: number } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void hub.removed().then((r) => {
      const last = groupRemoved(r ?? [])[0]
      if (last) setG({ last, all: r!.length })
    })
  }, [])
  if (!g) return null
  const n = g.last.rows.length
  return (
    <div className="mt-4 px-3">
      <p className="text-[0.78125rem] leading-relaxed text-fog">
        You last worked in <span className="font-medium text-chalk">{g.last.place}</span>, {when(g.last.at)}.
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <button className="btn !h-8" disabled={busy} onClick={() => (setBusy(true), void bringBack(g.last.rows.map((r) => r.line.id)).then(() => setBusy(false)))}>
          <Undo2 size={13} aria-hidden /> Put back {n === 1 ? 'its line' : `its ${n} lines`}
        </button>
        {g.all > n && (
          <button className="btn btn-ghost !h-8" onClick={openRemoved}>
            All removed lines
          </button>
        )}
      </div>
    </div>
  )
}
