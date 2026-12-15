import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Copy, History as HistoryIcon, Search, TextSearch } from 'lucide-react'
import type { ChatInfo, SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { ago } from '@/lib/platform'
import { showSession, toast, useStore } from '@/lib/store'

const ease = [0.23, 1, 0.32, 1] as const
const key = (c: ChatInfo): string => `${c.agent}:${c.where}:${c.id}`
const AGENT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }
const folder = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

/**
 * Every past conversation in this line's project, from every agent (Claude Code, Codex, OpenCode;
 * Windows and WSL), newest first. Enter switches this line to it when it can (same agent, side and
 * folder); otherwise, or with Shift+Enter, it opens in a new line.
 */
export function LineHistory({ s, pane }: { s: SessionInfo; pane: number }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent): void => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [open])
  return (
    <div className="relative" ref={ref}>
      <button
        className="icon-btn"
        aria-label="Conversations in this project"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Conversations in this project, from every agent: switch this line to one, or open it beside"
        onClick={() => setOpen((v) => !v)}
      >
        <HistoryIcon size={15} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Conversations in this project"
            className="absolute top-[calc(100%+6px)] right-0 z-50 w-[460px] max-w-[calc(100vw-24px)] origin-top-right overflow-hidden rounded-[12px] bg-raise shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)]"
            initial={{ opacity: 0, scale: 0.97, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
            transition={{ duration: 0.16, ease }}
          >
            <Body s={s} pane={pane} close={() => setOpen(false)} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function Body({ s, pane, close }: { s: SessionInfo; pane: number; close: () => void }) {
  const agents = useStore((st) => st.agents)
  const twoSides = useStore((st) => st.hub?.platform === 'win32')
  const [all, setAll] = useState<ChatInfo[] | null>(null)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [busy, setBusy] = useState(false)
  const [deep, setDeep] = useState<{ q: string; chats: ChatInfo[] } | null>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void hub.chats('', false, { sessionId: s.id }).then((r) => setAll(r?.chats ?? []))
  }, [s.id])

  const term = q.trim()
  const shown = useMemo(() => {
    const words = term.toLowerCase().split(/\s+/).filter(Boolean)
    const quick = (all ?? []).filter((c) => !c.auto && words.every((w) => `${c.title} ${c.prompt ?? ''} ${c.last ?? ''} ${c.branch ?? ''} ${AGENT[c.agent] ?? c.agent}`.toLowerCase().includes(w)))
    if (!deep || deep.q !== term) return quick
    const have = new Set(quick.map(key))
    return [...quick, ...deep.chats.filter((c) => !have.has(key(c)))]
  }, [all, term, deep])
  const canDeep = term.length >= 3 && deep?.q !== term
  const rows = shown.length + (canDeep ? 1 : 0)
  useEffect(() => setSel(0), [term])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  /** Whether Enter switches this line in place (the hub checks again and falls back to a new line). */
  const inPlace = (c: ChatInfo): boolean => c.agent === s.kind && s.state !== 'working' && (s.side ?? 'local') === c.where
  const open = async (c: ChatInfo, beside: boolean): Promise<void> => {
    if (c.id === s.chatId && s.state !== 'exited') return close()
    setBusy(true)
    const id = await hub.chatResume(c, beside ? undefined : s.id)
    setBusy(false)
    if (!id) return
    close()
    if (id !== s.id) {
      showSession(id, pane)
      toast(`Opened “${c.title.slice(0, 60)}” in a new line`)
    } else toast(`Switched @${s.name} to “${c.title.slice(0, 60)}”`)
  }
  const searchInside = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.chats(term, true, { sessionId: s.id })
    setBusy(false)
    if (r) setDeep({ q: term, chats: r.chats.filter((c) => c.snippet) })
  }
  const color = (a: string): string => agents.find((x) => x.id === a)?.color ?? 'var(--color-smoke)'

  return (
    <>
      <div className="flex items-center gap-2.5 border-b border-rail px-3.5">
        <Search size={15} className="flex-none text-smoke" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Conversations in ${s.project?.name ?? folder(s.cwd)}`}
          aria-label="Find a conversation"
          className="h-11 min-w-0 flex-1 bg-transparent text-[0.875rem] text-chalk outline-none placeholder:text-smoke"
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.stopPropagation(), close())
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((i) => Math.min(rows - 1, i + 1)))
            if (e.key === 'ArrowUp') (e.preventDefault(), setSel((i) => Math.max(0, i - 1)))
            if (e.key === 'Enter') {
              e.preventDefault()
              if (sel < shown.length) void open(shown[sel]!, e.shiftKey)
              else if (canDeep) void searchInside()
            }
          }}
        />
        {busy && <span className="spinner" aria-label="Working" />}
      </div>
      <div ref={list} className="max-h-[min(380px,60vh)] overflow-y-auto p-1.5" aria-live="polite">
        {all === null ? (
          <div className="flex items-center gap-2 px-3 py-4 text-[0.78125rem] text-smoke">
            <span className="spinner" /> Reading conversations…
          </div>
        ) : !all.length ? (
          <p className="px-3 py-6 text-center text-[0.78125rem] leading-relaxed text-smoke">No Claude Code, Codex or OpenCode conversations in this project yet.</p>
        ) : (
          <>
            {shown.map((c, i) => {
              const here = c.id === s.chatId
              return (
                <div
                  key={key(c)}
                  data-i={i}
                  data-active={i === sel}
                  role="button"
                  tabIndex={-1}
                  className="chat-row group"
                  onMouseMove={() => setSel(i)}
                  onClick={(e) => void open(c, e.shiftKey)}
                >
                  <span className="agent-dot mt-[7px] h-2 w-2 flex-none rounded-full" style={{ background: color(c.agent) }} aria-label={AGENT[c.agent] ?? c.agent} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="min-w-0 truncate text-[0.8125rem] text-chalk">{c.title}</span>
                      {here && <span className="tag flex-none">this line</span>}
                      <span className="ml-auto flex-none text-[0.71875rem] tabular-nums text-smoke">{ago(c.at)}</span>
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.71875rem] text-smoke">
                      <span className="flex-none">{AGENT[c.agent] ?? c.agent}</span>
                      {c.branch && <span className="truncate font-[family-name:var(--font-term)] text-fog">{c.branch}</span>}
                      {twoSides && <span className="tag flex-none">{c.where === 'wsl' ? 'WSL' : 'Windows'}</span>}
                      {c.account && <span className="tag flex-none">{c.account}</span>}
                      <span className="ml-auto flex-none opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100">{here ? '' : inPlace(c) ? '↵ switch here · ⇧↵ new line' : '↵ new line'}</span>
                    </div>
                    {(c.snippet || c.last) && <div className="mt-0.5 truncate text-[0.75rem] text-fog">{c.snippet ?? `Last: ${c.last}`}</div>}
                  </div>
                  <button
                    className="icon-btn !h-7 !w-7 flex-none opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100"
                    title="Copy its id (sb chats open <id>)"
                    aria-label="Copy the conversation id"
                    onClick={(e) => {
                      e.stopPropagation()
                      void navigator.clipboard?.writeText(c.id).then(() => toast('Conversation id copied'))
                    }}
                  >
                    <Copy size={13} />
                  </button>
                </div>
              )
            })}
            {canDeep && (
              <button data-i={shown.length} data-active={sel === shown.length} className="chat-row" onMouseMove={() => setSel(shown.length)} onClick={() => void searchInside()}>
                <TextSearch size={15} className="mt-0.5 flex-none text-flame" />
                <span className="text-[0.8125rem] text-fog">
                  Search inside these conversations for <span className="text-chalk">“{term}”</span>
                </span>
              </button>
            )}
            {!shown.length && !canDeep && <p className="px-3 py-6 text-center text-[0.78125rem] text-smoke">Nothing matches “{term}”.</p>}
          </>
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-rail px-3.5 py-2 text-[0.71875rem] text-smoke">
        <span className="min-w-0 flex-1 truncate">Every agent’s chats in this project, Windows and WSL. Same agent and folder: switches this line.</span>
        <span className="flex-none">
          <kbd className="font-sans">⇧↵</kbd> beside
        </span>
      </div>
    </>
  )
}
