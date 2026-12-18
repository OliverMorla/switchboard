import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, History as HistoryIcon, Search, SquareTerminal, X } from 'lucide-react'
import type { HistoryHit, HistoryPage } from '@shared/protocol'
import { hub } from '@/lib/client'
import { kindLabel } from '@/lib/lines'
import { ago } from '@/lib/platform'
import { showSession, useStore } from '@/lib/store'
import { useTabTrap } from '@/lib/tabTrap'
import { ChatsPane } from './Chats'

const ease = [0.23, 1, 0.32, 1] as const

/** Search everything this profile's lines printed, kept on the hub computer. */
export function History() {
  const query = useStore((s) => s.history)
  const tab = useStore((s) => s.historyTab)
  const close = (): void => useStore.setState({ history: null })
  const setTab = (t: 'chats' | 'output'): void => {
    localStorage.setItem('sb.historyTab', t)
    useStore.setState({ historyTab: t })
  }
  return (
    <AnimatePresence>
      {query !== null && (
        <motion.div
          className="fixed inset-0 z-40 flex items-stretch justify-center bg-[var(--sb-overlay)] backdrop-blur-[2px] sm:items-start sm:p-8 sm:pt-[8vh] split:!items-stretch split:!p-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Search history"
            className="flex w-full max-w-[760px] flex-col overflow-hidden bg-panel pt-[env(safe-area-inset-top)] shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] sm:max-h-[78vh] sm:rounded-[16px] sm:pt-0 split:!max-h-none split:!max-w-none split:!rounded-none split:px-[env(safe-area-inset-left)]"
            initial={{ opacity: 0, scale: 0.985, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.12 } }}
            transition={{ duration: 0.22, ease }}
          >
            <div className="flex items-center gap-1 border-b border-rail px-3 pt-2 sm:px-4" role="tablist" aria-label="History">
              {(
                [
                  ['chats', 'Chats', 'Past Claude Code and Codex conversations'],
                  ['output', 'Line output', 'Everything your lines printed']
                ] as const
              ).map(([t, label, hint]) => (
                <button key={t} role="tab" aria-selected={tab === t} title={hint} className="history-tab" onClick={() => setTab(t)}>
                  {label}
                </button>
              ))}
            </div>
            <TabTrap />
            {tab === 'chats' ? <ChatsPane key="chats" initial={query} close={close} /> : <Search_ key="output" initial={query} close={close} />}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Keeps Tab in the dialog around it, for as long as that's open. */
function TabTrap() {
  const ref = useRef<HTMLElement | null>(null)
  useTabTrap(ref)
  return <span hidden ref={(el) => void (ref.current = el?.closest<HTMLElement>('[role=dialog]') ?? null)} />
}

interface Group {
  sessionId: string
  hit: HistoryHit
  hits: HistoryHit[]
}

function Search_({ initial, close }: { initial: string; close: () => void }) {
  const me = useStore((s) => s.me)
  const people = useStore((s) => s.people)
  const [q, setQ] = useState(initial)
  const [everyone, setEveryone] = useState(false)
  const [hits, setHits] = useState<HistoryHit[] | null>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState(0)
  const [page, setPage] = useState<{ page: HistoryPage; line: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const sharing = !!me?.shareHistory && people.some((p) => p.id !== me.id && p.shareHistory)

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) {
      setHits(null)
      return
    }
    setBusy(true)
    let live = true
    const t = setTimeout(() => {
      void hub.historySearch(term, everyone).then((r) => {
        if (!live) return
        setBusy(false)
        setHits(r?.hits ?? [])
        setMore(!!r?.more)
        setSel(0)
      })
    }, 220)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [q, everyone])

  const groups = useMemo(() => {
    const out: Group[] = []
    for (const h of hits ?? []) {
      const g = out.find((x) => x.sessionId === h.sessionId)
      if (g) g.hits.push(h)
      else out.push({ sessionId: h.sessionId, hit: h, hits: [h] })
    }
    return out
  }, [hits])
  const flat = groups.flatMap((g) => g.hits)

  const open = async (h: HistoryHit): Promise<void> => {
    const p = await hub.historyRead(h.sessionId, h.line)
    if (p) setPage({ page: p, line: h.line })
  }

  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  if (page) return <Reader page={page.page} line={page.line} terms={q} back={() => (setPage(null), requestAnimationFrame(() => input.current?.focus()))} close={close} />

  return (
    <>
      <div className="flex items-center gap-3 border-b border-rail px-4 sm:px-5">
        <Search size={16} className="flex-none text-smoke" />
        <input
          ref={input}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search every line’s output"
          aria-label="Search history"
          className="h-[54px] min-w-0 flex-1 bg-transparent text-[0.9375rem] text-chalk outline-none placeholder:text-smoke"
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((i) => Math.min(flat.length - 1, i + 1)))
            if (e.key === 'ArrowUp') (e.preventDefault(), setSel((i) => Math.max(0, i - 1)))
            if (e.key === 'Enter' && flat[sel]) void open(flat[sel]!)
          }}
        />
        {busy && <span className="spinner" aria-label="Searching" />}
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {sharing && (
        <div className="flex items-center gap-2 border-b border-rail px-4 py-2 sm:px-5" role="radiogroup" aria-label="Whose history">
          <button role="radio" aria-checked={!everyone} className="chip" onClick={() => setEveryone(false)}>
            Mine
          </button>
          <button role="radio" aria-checked={everyone} className="chip" onClick={() => setEveryone(true)}>
            Everyone who shares
          </button>
        </div>
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 py-2 sm:min-h-[220px]">
        {hits === null ? (
          <Empty icon={<HistoryIcon size={18} />}>Find a command, an error or something an agent said. Everything stays on {useStore.getState().hub?.hostname ?? 'the hub computer'}.</Empty>
        ) : !hits.length && !busy ? (
          <Empty icon={<Search size={18} />}>Nothing matches “{q.trim()}”.</Empty>
        ) : (
          groups.map((g) => (
            <section key={g.sessionId} className="mb-2">
              <GroupHead hit={g.hit} person={everyone ? people.find((p) => p.id === g.hit.personId)?.name : undefined} />
              {g.hits.map((h) => {
                const i = flat.indexOf(h)
                return (
                  <button
                    key={`${h.sessionId}:${h.line}`}
                    data-i={i}
                    data-active={i === sel}
                    className="history-hit"
                    onMouseMove={() => setSel(i)}
                    onClick={() => void open(h)}
                  >
                    <Marked text={h.text} marks={h.marks} />
                  </button>
                )
              })}
            </section>
          ))
        )}
        {more && <p className="px-3 py-3 text-[0.75rem] text-smoke">Showing the newest matches. Add a word to narrow it down.</p>}
      </div>
    </>
  )
}

function GroupHead({ hit, person }: { hit: HistoryHit; person?: string }) {
  return (
    <div className="flex items-baseline gap-2 px-3 pt-2 pb-1 text-[0.75rem]">
      <span className="truncate font-medium text-chalk">{hit.title}</span>
      <span className="text-fog">@{hit.name}</span>
      <span className="truncate text-smoke">
        {[hit.project, kindLabel(hit.kind), person].filter(Boolean).join(', ')}
      </span>
      <span className="ml-auto flex-none tabular-nums text-smoke">{ago(hit.at)}</span>
    </div>
  )
}

function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
  const parts: ReactNode[] = []
  let at = 0
  for (const [a, b] of marks) {
    if (a < at) continue
    if (a > at) parts.push(text.slice(at, a))
    parts.push(<mark key={a}>{text.slice(a, b)}</mark>)
    at = b
  }
  parts.push(text.slice(at))
  return <>{parts}</>
}

function Empty({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-8 py-14 text-center">
      <span className="mb-3 text-smoke">{icon}</span>
      <p className="max-w-[360px] text-[0.84375rem] leading-relaxed text-fog">{children}</p>
    </div>
  )
}

function Reader({ page, line, terms, back, close }: { page: HistoryPage; line: number; terms: string; back: () => void; close: () => void }) {
  const live = useStore((s) => s.sessions[page.sessionId])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('[data-hit]')?.scrollIntoView({ block: 'center' })
  }, [])
  const words = terms.toLowerCase().split(/\s+/).filter(Boolean)
  const mark = (l: string): ReactNode => {
    const low = l.toLowerCase()
    const marks: [number, number][] = []
    for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) marks.push([i, i + w.length])
    return <Marked text={l} marks={marks.sort((a, b) => a[0] - b[0])} />
  }
  return (
    <>
      <div
        className="flex h-[54px] flex-none items-center gap-2 border-b border-rail px-3"
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.stopPropagation(), back())
        }}
      >
        <button className="icon-btn" aria-label="Back to results" onClick={back} autoFocus>
          <ArrowLeft size={16} />
        </button>
        <span className="min-w-0 flex-1 truncate text-[0.84375rem] font-medium">{page.title}</span>
        {live && (
          <button className="btn !h-8" onClick={() => (close(), showSession(live.id))}>
            <SquareTerminal size={14} /> Open line
          </button>
        )}
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div ref={ref} className="min-h-0 flex-1 overflow-auto bg-screen py-3 font-[family-name:var(--font-term)] text-[0.78125rem] leading-[1.55]">
        {page.lines.map((l, i) => {
          const n = page.from + i
          return (
            <div key={n} data-hit={n === line || undefined} className={`flex gap-4 px-4 whitespace-pre ${n === line ? 'bg-flame/10' : ''}`}>
              <span className="w-10 flex-none text-right text-smoke select-none">{n + 1}</span>
              <span className="text-chalk">{mark(l) }</span>
            </div>
          )
        })}
      </div>
    </>
  )
}
