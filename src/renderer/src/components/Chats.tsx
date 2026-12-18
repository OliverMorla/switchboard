import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, MessagesSquare, Search, TextSearch, Trash2, X } from 'lucide-react'
import type { ChatInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { ago } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'
import { DeleteChat } from './DeleteChat'

type Filter = 'all' | 'claude' | 'codex' | 'opencode'
const AGENT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }

const key = (c: ChatInfo): string => `${c.agent}:${c.where}:${c.id}`
const tilde = (p: string): string => p.replace(/^\/home\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
const folder = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
const resumeCmd = (c: ChatInfo): string => (c.agent === 'claude' ? `claude --resume ${c.id}` : c.agent === 'opencode' ? `opencode --session ${c.id}` : `codex resume ${c.id}`)

/**
 * Every Claude Code, Codex and OpenCode conversation on this computer (and in WSL, and in extra
 * accounts), newest first. Typing filters titles, prompts and folders instantly; Enter on the
 * last row searches inside the conversations. Opening one resumes it in a new line, in its folder.
 */
export function ChatsPane({ initial, close }: { initial: string; close: () => void }) {
  const agents = useStore((s) => s.agents)
  const info = useStore((s) => s.hub)
  const [all, setAll] = useState<ChatInfo[] | null>(null)
  const [q, setQ] = useState(initial)
  const [filter, setFilter] = useState<Filter>('all')
  const [auto, setAuto] = useState(false)
  const [deep, setDeep] = useState<{ q: string; chats: ChatInfo[]; partial: boolean } | null>(null)
  const [busy, setBusy] = useState<'list' | 'deep' | 'open' | null>('list')
  const [sel, setSel] = useState(0)
  const [doomed, setDoomed] = useState<ChatInfo | null>(null)
  // Older hubs can't delete one chat.
  const canDelete = (info?.api ?? 1) >= 18
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const load = (): void =>
    void hub.chats().then((r) => {
      setBusy(null)
      setAll(r?.chats ?? [])
    })
  useEffect(load, [])
  // Wherever the focus is. While deleting, DeleteChat takes Escape first.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && close())
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const term = q.trim()
  const words = useMemo(() => term.toLowerCase().split(/\s+/).filter(Boolean), [term])
  const shown = useMemo(() => {
    const keep = (c: ChatInfo): boolean => (filter === 'all' || c.agent === filter) && (auto || !c.auto)
    const quick = (all ?? []).filter((c) => keep(c) && words.every((w) => `${c.title} ${c.prompt ?? ''} ${c.last ?? ''} ${c.cwd} ${c.branch ?? ''} ${c.account ?? ''}`.toLowerCase().includes(w)))
    if (!deep || deep.q !== term) return quick
    const have = new Set(quick.map(key))
    return [...quick, ...deep.chats.filter((c) => keep(c) && !have.has(key(c)))]
  }, [all, words, filter, auto, deep, term])
  const canDeep = term.length >= 3 && deep?.q !== term
  const rows = shown.length + (canDeep ? 1 : 0)
  const autoCount = useMemo(() => (all ?? []).filter((c) => c.auto && (filter === 'all' || c.agent === filter)).length, [all, filter])

  useEffect(() => setSel(0), [term, filter, auto])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const searchInside = async (): Promise<void> => {
    setBusy('deep')
    const r = await hub.chats(term, true)
    setBusy(null)
    if (r) setDeep({ q: term, chats: r.chats.filter((c) => c.snippet), partial: r.partial })
  }
  const open = async (c: ChatInfo): Promise<void> => {
    setBusy('open')
    const id = await hub.chatResume(c)
    setBusy(null)
    if (id) close()
  }
  const pick = (i: number): void => {
    if (i < shown.length) void open(shown[i]!)
    else if (canDeep) void searchInside()
  }
  const color = (a: string): string => agents.find((x) => x.id === a)?.color ?? 'var(--color-smoke)'
  const twoSides = info?.platform === 'win32' && (all ?? []).some((c) => c.where === 'wsl')

  if (doomed)
    return (
      <DeleteChat
        chat={doomed}
        project={folder(doomed.cwd)}
        only={filter === 'all' ? undefined : { id: filter, name: AGENT[filter]! }}
        back={() => setDoomed(null)}
        close={close}
        done={() => (setDeep(null), load())}
      />
    )

  return (
    <>
      <div className="flex items-center gap-3 border-b border-rail px-4 sm:px-5">
        <Search size={16} className="flex-none text-smoke" />
        <input
          ref={input}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find a chat: a project, a word, a branch"
          aria-label="Find a chat"
          className="h-[54px] min-w-0 flex-1 bg-transparent text-[0.9375rem] text-chalk outline-none placeholder:text-smoke"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((i) => Math.min(rows - 1, i + 1)))
            if (e.key === 'ArrowUp') (e.preventDefault(), setSel((i) => Math.max(0, i - 1)))
            if (e.key === 'Enter') (e.preventDefault(), pick(sel))
          }}
        />
        {busy && <span className="spinner" aria-label={busy === 'deep' ? 'Searching inside chats' : 'Loading'} />}
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-rail px-4 py-2 sm:px-5" role="radiogroup" aria-label="Agent">
        {(['all', 'claude', 'codex', 'opencode'] as const)
          .filter((f) => f === 'all' || (all ?? []).some((c) => c.agent === f))
          .map((f) => (
            <button key={f} role="radio" aria-checked={filter === f} className="chip" onClick={() => setFilter(f)}>
              {f !== 'all' && <span className="agent-dot h-1.5 w-1.5 rounded-full" style={{ background: color(f) }} />}
              {f === 'all' ? 'All' : AGENT[f]}
            </button>
          ))}
        {autoCount > 0 && (
          <button role="switch" aria-checked={auto} className="chip ml-auto" onClick={() => setAuto((v) => !v)} title="Runs started by scripts and tools (codex exec, the SDK), not typed by you">
            Automated runs · {autoCount}
          </button>
        )}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 py-2 sm:min-h-[260px]">
        {all === null ? (
          <div className="flex items-center gap-2 px-3 py-4 text-[0.78125rem] text-smoke">
            <span className="spinner" /> Reading your chats…
          </div>
        ) : !all.length ? (
          <p className="px-3 py-6 text-center text-[0.78125rem] leading-relaxed text-smoke">
            No Claude Code, Codex or OpenCode chats found on {info?.hostname ?? 'this computer'} yet.
          </p>
        ) : (
          <>
            {shown.map((c, i) => (
              <div
                key={key(c)}
                data-i={i}
                data-active={i === sel}
                role="button"
                tabIndex={-1}
                className="chat-row group"
                onMouseMove={() => setSel(i)}
                onClick={() => void open(c)}
              >
                <span className="agent-dot mt-[7px] h-2 w-2 flex-none rounded-full" style={{ background: color(c.agent) }} aria-label={AGENT[c.agent] ?? c.agent} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-[0.84375rem] text-chalk phone:text-[1rem]">{c.title}</span>
                    <span className="ml-auto flex-none text-[0.71875rem] tabular-nums text-smoke">{ago(c.at)}</span>
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.71875rem] text-smoke phone:mt-1 phone:text-[0.875rem]">
                    <span className="hidden flex-none phone:inline">{AGENT[c.agent] ?? c.agent}</span>
                    <span className="truncate font-[family-name:var(--font-term)]" title={c.cwd}>
                      {folder(c.cwd)}
                    </span>
                    {c.branch && <span className="flex-none font-[family-name:var(--font-term)] text-fog">{c.branch}</span>}
                    {twoSides && <span className="tag flex-none">{c.where === 'wsl' ? 'WSL' : 'Windows'}</span>}
                    {c.account && <span className="tag flex-none">{c.account}</span>}
                    {c.auto && <span className="tag flex-none">automated</span>}
                    <span className="min-w-0 flex-1 truncate text-right phone:hidden">{tilde(c.cwd) !== folder(c.cwd) ? tilde(c.cwd) : ''}</span>
                  </div>
                  {(c.snippet || c.last || (c.prompt && c.prompt !== c.title)) && (
                    <div className="mt-0.5 truncate text-[0.75rem] text-fog">{c.snippet ?? (c.last ? `Last: ${c.last}` : c.prompt)}</div>
                  )}
                </div>
                <button
                  className="icon-btn !h-7 !w-7 flex-none opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100 focus-visible:opacity-100 phone:!hidden"
                  title={`Copy “${resumeCmd(c)}”`}
                  aria-label="Copy the resume command"
                  onClick={(e) => {
                    e.stopPropagation()
                    void navigator.clipboard?.writeText(resumeCmd(c)).then(() => toast('Resume command copied'))
                  }}
                >
                  <Copy size={13} />
                </button>
                {canDelete && c.agent !== 'opencode' && (
                  <button
                    className="icon-btn !h-7 !w-7 flex-none opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100 focus-visible:opacity-100 phone:!-my-1 phone:!h-11 phone:!w-11 phone:opacity-100"
                    title="Delete this chat, or every chat in its folder, for good"
                    aria-label={`Delete “${c.title.slice(0, 80)}” for good`}
                    onClick={(e) => (e.stopPropagation(), setDoomed(c))}
                  >
                    <Trash2 size={13} className="phone:size-[17px]" />
                  </button>
                )}
              </div>
            ))}
            {canDeep && (
              <button data-i={shown.length} data-active={sel === shown.length} className="chat-row" onMouseMove={() => setSel(shown.length)} onClick={() => void searchInside()}>
                <TextSearch size={15} className="mt-0.5 flex-none text-flame" />
                <span className="text-[0.8125rem] text-fog">
                  Search inside conversations for <span className="text-chalk">“{term}”</span>
                </span>
              </button>
            )}
            {!shown.length && !canDeep && <p className="px-3 py-6 text-center text-[0.78125rem] text-smoke">Nothing matches “{term}”.</p>}
            {deep?.q === term && (
              <p className="px-3 py-2 text-[0.71875rem] text-smoke">
                {deep.chats.length ? `Found inside ${deep.chats.length} more chat${deep.chats.length === 1 ? '' : 's'}.` : 'Not found inside any other chat.'}
                {deep.partial ? ' Stopped early on very large chats; add a word to narrow it down.' : ''}
              </p>
            )}
          </>
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-rail px-4 py-2 text-[0.71875rem] text-smoke sm:px-5">
        <MessagesSquare size={13} className="flex-none" />
        <span className="min-w-0 flex-1 truncate">Opens in a new line, in the chat’s folder and account. Read from each agent’s own files on {info?.hostname ?? 'this computer'}.</span>
        <span className="hidden flex-none sm:inline">
          <kbd className="font-sans">↵</kbd> open
        </span>
      </div>
    </>
  )
}
