import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from './ui/motion'
import { Command } from 'cmdk'
import { AlertTriangle, Check, FolderGit2, FolderTree, GitBranch, GitBranchPlus, RefreshCw, Search, SquarePlus } from 'lucide-react'
import type { GitBranch as Branch, GitChange, GitRefs, GitStatusInfo, GitWorktree, SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { ago, isMac } from '@/lib/platform'
import { showSession, toast, useStore } from '@/lib/store'
import { Tip } from './ui/tooltip'

const ease = [0.23, 1, 0.32, 1] as const
const base = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p

type Pending = { label: string; detail: string; run: () => Promise<void> }

/**
 * Branches and worktrees for one line, searchable. Enter switches this line's folder to a
 * branch, or moves the chat into a worktree; Alt+Enter opens the pick in its own worktree.
 */
export function BranchPickerBody({ s, onClose }: { s: SessionInfo; onClose: () => void }) {
  const [refs, setRefs] = useState<GitRefs | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Pending | null>(null)
  const [showChanges, setShowChanges] = useState(() => localStorage.getItem('sb.branchChanges') !== 'off')
  const [active, setActive] = useState('')
  // cmdk highlights the first row on open; until you move, the panel shows this line's own folder.
  const [moved, setMoved] = useState(false)
  const alt = useRef(false)
  const focused = useStore((st) => st.focused)
  const agent = useStore((st) => st.agents.some((a) => a.id === s.kind))

  const load = (): void => {
    void hub.gitRefs(s.id).then((r) => (r ? setRefs(r) : onClose()))
  }
  useEffect(load, [s.id])

  const finish = async (p: Promise<{ message: string; id?: string } | null>, label: string): Promise<void> => {
    setBusy(label)
    const r = await p
    setBusy(null)
    if (!r) return load() // the hub's error toast already explains
    toast(r.message)
    if (r.id && r.id !== s.id) showSession(r.id, focused)
    onClose()
  }

  // Switching under a busy agent, or under other lines in the same folder, deserves a second look.
  const guard = (p: Pending): void => {
    const others = refs?.worktrees.find((w) => w.here)?.lines.filter((n) => n !== s.name) ?? []
    if (s.state === 'working' || others.length) setConfirm({ ...p, detail: [s.state === 'working' ? `@${s.name} is working right now.` : '', others.length ? `This also changes the branch for ${others.map((n) => `@${n}`).join(', ')}.` : ''].filter(Boolean).join(' ') })
    else void p.run()
  }

  const switchTo = (b: Branch): void => {
    if (b.worktree) return moveTo(refs!.worktrees.find((w) => w.path === b.worktree)!)
    guard({ label: `Switch to ${b.name}`, detail: '', run: () => finish(hub.gitSwitch(s.id, b.name, { remote: b.remote }), b.name) })
  }
  const createBranch = (name: string): void =>
    guard({ label: `Create ${name}`, detail: '', run: () => finish(hub.gitSwitch(s.id, name, { create: true }), name) })
  const moveTo = (w: GitWorktree, mode: 'move' | 'new' = 'move'): void => void finish(hub.gitWorktree(s.id, { path: w.path, mode }), w.path)
  const ownWorktree = (branch: string, mode: 'move' | 'new' = 'move'): void => void finish(hub.gitWorktree(s.id, { branch, mode }), branch)

  const query = q.trim()
  const exact = refs?.branches.some((b) => b.name === query)
  const valid = /^(?![-./])(?!.*\.\.)(?!.*\/\/)(?!.*[/.]$)[^\s~^:?*[\\]+$/.test(query)
  const here = refs?.worktrees.find((w) => w.here)
  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query])
  const match = (text: string): boolean => words.every((w) => text.toLowerCase().includes(w))
  // The row under the cursor decides whose changes the panel shows: a worktree (or a branch open
  // in one) shows that folder; a plain branch shows what this folder would carry over.
  const focusWt = ((): GitWorktree | undefined => {
    if (!refs) return undefined
    if (!moved) return here
    if (active.startsWith('wt:')) return refs.worktrees.find((w) => `wt:${w.path}` === active)
    if (active.startsWith('br:')) {
      const b = refs.branches.find((x) => `br:${x.remote ?? ''}:${x.name}` === active)
      if (b?.worktree) return refs.worktrees.find((w) => w.path === b.worktree)
    }
    return here
  })()
  const carryTo = ((): string | undefined => {
    if (!refs || !moved || !active.startsWith('br:')) return undefined
    const b = refs.branches.find((x) => `br:${x.remote ?? ''}:${x.name}` === active)
    return b && !b.worktree && !(b.name === refs.branch && !b.remote) ? b.name : undefined
  })()
  const toggleChanges = (): void =>
    setShowChanges((v) => {
      localStorage.setItem('sb.branchChanges', v ? 'off' : 'on')
      return !v
    })
  const worktrees = refs?.worktrees.filter((w) => match(`${base(w.path)} ${w.branch ?? ''} ${w.lines.join(' ')}`)) ?? []
  const branches = refs?.branches.filter((b) => match(`${b.name} ${b.remote ?? ''}`)) ?? []

  const onSelectKey = (e: React.KeyboardEvent): void => {
    alt.current = e.altKey
    if (/^(Arrow(Up|Down)|Home|End|PageUp|PageDown)$/.test(e.key)) setMoved(true)
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (confirm) setConfirm(null)
      else onClose()
    }
  }

  return (
    <Command
      shouldFilter={false}
      loop
      value={active}
      onValueChange={setActive}
      className="flex max-h-[min(560px,75vh)] flex-col"
      onKeyDown={onSelectKey}
      label="Branches and worktrees"
    >
      <div className="flex items-center gap-2 border-b border-rail px-3">
        <Search size={14} className="flex-none text-smoke" />
        <Command.Input
          autoFocus={!matchMedia('(pointer: coarse)').matches}
          value={q}
          onValueChange={(v) => (setQ(v), setConfirm(null))}
          placeholder="Switch branch or worktree…"
          className="branch-input min-w-0 flex-1"
        />
        {busy ? <span className="spinner" aria-label="Working" /> : (
          <Tip label="Refresh">
            <button className="icon-btn !h-7 !w-7" aria-label="Refresh" onClick={load}>
              <RefreshCw size={13} />
            </button>
          </Tip>
        )}
      </div>

      <AnimatePresence initial={false}>
        {confirm && (
          <m.div
            className="overflow-hidden border-b border-rail bg-[color-mix(in_oklab,var(--color-flame)_7%,transparent)]"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease }}
          >
            <div className="flex items-start gap-2.5 px-3.5 py-3 text-ui">
              <AlertTriangle size={14} className="mt-0.5 flex-none text-flame" />
              <span className="flex-1 text-fog">{confirm.detail} Files on disk change under it.</span>
            </div>
            <div className="flex justify-end gap-2 px-3.5 pb-3">
              <button className="btn btn-ghost !h-7" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button className="btn btn-primary !h-7" autoFocus onClick={() => (setConfirm(null), void confirm.run())}>
                {confirm.label}
              </button>
            </div>
          </m.div>
        )}
      </AnimatePresence>

      {refs && refs.sharing.length > 0 && !confirm && (
        <div className="flex items-center gap-2.5 border-b border-rail px-3.5 py-2.5 text-meta text-fog">
          <FolderTree size={14} className="flex-none text-flame" />
          <span className="min-w-0 flex-1">
            {refs.sharing.map((n) => `@${n}`).join(', ')} {refs.sharing.length === 1 ? 'is' : 'are'} also editing this folder. Give this line its own worktree to keep changes apart.
          </span>
          <button className="btn !h-7 flex-none !text-meta" onClick={() => ownWorktree(`${s.name}-${new Date().toISOString().slice(5, 10)}`)}>
            Own worktree
          </button>
        </div>
      )}

      <Command.List className="min-h-0 flex-1 overflow-y-auto p-1.5" onPointerMove={() => moved || setMoved(true)}>
        {!refs && (
          <Command.Loading>
            <div className="flex items-center gap-2 px-2.5 py-3 text-ui text-smoke">
              <span className="spinner" /> Reading branches…
            </div>
          </Command.Loading>
        )}
        {refs && (
          <>
            {worktrees.length > 0 && (refs.worktrees.length > 1 || query) && (
              <Command.Group heading="Worktrees">
                {worktrees.map((w) => (
                  <Command.Item
                    key={w.path}
                    value={`wt:${w.path}`}
                    disabled={w.here}
                    onSelect={() => (alt.current ? moveTo(w, 'new') : moveTo(w))}
                    className="branch-row group"
                    title={w.path}
                  >
                    <FolderGit2 size={14} className={w.here ? 'text-flame' : 'text-smoke'} />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="text-chalk">{base(w.path)}</span>
                      <span className="ml-2 font-[family-name:var(--font-term)] text-meta text-smoke">{w.branch ?? (w.detached ? `detached ${w.head ?? ''}` : '')}</span>
                    </span>
                    <StatusPills st={w.status} />
                    {w.lines.length > 0 && <span className="max-w-[90px] truncate text-meta text-fog">{w.lines.map((n) => `@${n}`).join(' ')}</span>}
                    {w.here ? (
                      <span className="tag">Here</span>
                    ) : (
                      <Tip label="New line there">
                        <button
                          className="branch-act"
                          aria-label={`New line in ${base(w.path)}`}
                          onPointerDown={(e) => e.preventDefault()}
                          onClick={(e) => (e.stopPropagation(), moveTo(w, 'new'))}
                        >
                          <SquarePlus size={13} />
                        </button>
                      </Tip>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {branches.length > 0 && (
              <Command.Group heading="Branches">
                {branches.map((b) => {
                  const current = b.name === refs.branch && !b.remote
                  return (
                    <Command.Item
                      key={(b.remote ?? '') + b.name}
                      value={`br:${b.remote ?? ''}:${b.name}`}
                      disabled={current}
                      onSelect={() => (alt.current && !b.worktree ? ownWorktree(b.name) : switchTo(b))}
                      className="branch-row group"
                    >
                      {current ? <Check size={14} className="text-flame" /> : <GitBranch size={14} className="text-smoke" />}
                      <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-term)] text-ui text-chalk">{b.name}</span>
                      {b.remote && <span className="tag">{b.remote.split('/')[0]}</span>}
                      {b.worktree && <StatusPills st={refs.worktrees.find((w) => w.path === b.worktree)?.status} />}
                      {b.worktree && !current && <Tip label={b.worktree}><span className="tag">{base(b.worktree)}</span></Tip>}
                      {b.at > 0 && <span className="w-[34px] text-right text-tag tabular-nums text-smoke">{ago(b.at)}</span>}
                      {!current && !b.worktree && (
                        <Tip label="Open in its own worktree">
                          <button
                            className="branch-act"
                            aria-label={`Open ${b.name} in its own worktree`}
                            onPointerDown={(e) => e.preventDefault()}
                            onClick={(e) => (e.stopPropagation(), ownWorktree(b.name))}
                          >
                            <FolderTree size={13} />
                          </button>
                        </Tip>
                      )}
                    </Command.Item>
                  )
                })}
              </Command.Group>
            )}

            {query && !exact && valid && (
              <Command.Group heading="New">
                <Command.Item value={`new:${query}`} onSelect={() => createBranch(query)} className="branch-row">
                  <GitBranchPlus size={14} className="text-flame" />
                  <span className="min-w-0 flex-1 truncate">
                    Create <span className="font-[family-name:var(--font-term)] text-ui text-chalk">{query}</span> here
                  </span>
                </Command.Item>
                <Command.Item value={`newwt:${query}`} onSelect={() => ownWorktree(query)} className="branch-row">
                  <FolderTree size={14} className="text-flame" />
                  <span className="min-w-0 flex-1 truncate">
                    Create <span className="font-[family-name:var(--font-term)] text-ui text-chalk">{query}</span> in a new worktree
                  </span>
                  <span className="text-tag text-smoke">{agent ? 'moves this chat' : 'moves this shell'}</span>
                </Command.Item>
              </Command.Group>
            )}
            {query && !worktrees.length && !branches.length && !valid && <div className="px-2.5 py-3 text-ui text-smoke">No branch matches “{query}”.</div>}
          </>
        )}
      </Command.List>

      {refs && (
        <div className="border-t border-rail">
          <div className="flex items-center gap-2.5 whitespace-nowrap px-3.5 py-2 text-meta text-smoke">
            <Tip label={showChanges ? 'Hide files' : 'Show files'}>
              <button
                className="flex min-w-0 items-center gap-2 hover:text-chalk disabled:hover:text-smoke"
                disabled={!focusWt?.status?.count && !carryTo}
                aria-expanded={showChanges}
                onClick={toggleChanges}
              >
                <span className="min-w-0 truncate">
                  {carryTo
                    ? here?.status?.count
                      ? `Switching takes ${here.status.count} uncommitted change${here.status.count === 1 ? '' : 's'} to ${carryTo}`
                      : `Nothing uncommitted to carry to ${carryTo}`
                    : `${focusWt?.here ? 'This folder' : base(focusWt?.path ?? '')} · ${focusWt?.branch ?? (focusWt?.detached ? 'detached' : '')}`}
                </span>
                {!carryTo && <StatusPills st={focusWt?.status} />}
              </button>
            </Tip>
            <span className="ml-auto hidden flex-none sm:inline">
              <kbd className="font-sans">↵</kbd> switch · <kbd className="font-sans">{isMac ? '⌥' : 'Alt'}↵</kbd> own worktree
            </span>
          </div>
          <AnimatePresence initial={false}>
            {showChanges && (carryTo ? here?.status : focusWt?.status)?.count ? (
              <m.div className="overflow-hidden" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={{ duration: 0.18, ease }}>
                <ChangeList st={(carryTo ? here?.status : focusWt?.status)!} />
              </m.div>
            ) : null}
          </AnimatePresence>
        </div>
      )}
    </Command>
  )
}

/** Short counts for a folder: conflicts, staged, edited, new, and commits not pushed or pulled. */
function StatusPills({ st }: { st?: GitStatusInfo }) {
  if (!st) return null
  const sync = [st.ahead ? `↑${st.ahead}` : '', st.behind ? `↓${st.behind}` : ''].filter(Boolean).join(' ')
  const syncTitle = [st.ahead ? `${st.ahead} commit${st.ahead === 1 ? '' : 's'} not pushed` : '', st.behind ? `${st.behind} to pull` : ''].filter(Boolean).join(', ')
  if (!st.count)
    return (
      <span className="flex flex-none items-center gap-1.5 text-tag text-smoke">
        clean
        {sync && (
          <Tip label={syncTitle}>
            <span className="tabular-nums">{sync}</span>
          </Tip>
        )}
      </span>
    )
  const pill = (n: number, text: string, cls: string, title: string) =>
    n > 0 && (
      <Tip label={title}>
        <span className={`tabular-nums ${cls}`}>
          {n} {text}
        </span>
      </Tip>
    )
  return (
    <span className="flex flex-none items-center gap-1.5 text-tag">
      {pill(st.conflicts, 'conflict', 'git-d', 'Merge conflicts to resolve')}
      {pill(st.staged, 'staged', 'git-a', 'Staged, ready to commit')}
      {pill(st.unstaged, 'edited', 'git-m', 'Changed but not staged')}
      {pill(st.untracked, 'new', 'text-fog', 'New files, not tracked yet')}
      {sync && (
        <Tip label={syncTitle}>
          <span className="tabular-nums text-smoke">{sync}</span>
        </Tip>
      )}
    </span>
  )
}

const GROUPS: { key: 'conflict' | 'staged' | 'unstaged' | 'untracked'; label: string }[] = [
  { key: 'conflict', label: 'Conflicts' },
  { key: 'staged', label: 'Staged' },
  { key: 'unstaged', label: 'Not staged' },
  { key: 'untracked', label: 'Untracked' }
]
const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const inGroup = (c: GitChange, g: (typeof GROUPS)[number]['key']): boolean => {
  if (c.s === '??') return g === 'untracked'
  if (CONFLICT.has(c.s)) return g === 'conflict'
  if (g === 'staged') return c.s[0] !== ' '
  if (g === 'unstaged') return c.s[1] !== ' '
  return false
}
const LETTER: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', U: 'conflict' }

/** Files grouped the way `git status` groups them; a file staged and edited again shows in both. */
function ChangeList({ st }: { st: GitStatusInfo }) {
  return (
    <div className="max-h-[200px] overflow-y-auto px-1.5 pb-2">
      {GROUPS.map((g) => {
        const files = st.changes.filter((c) => inGroup(c, g.key))
        if (!files.length) return null
        return (
          <div key={g.key} className="mt-1">
            <div className="px-2 pt-1 pb-0.5 text-tag font-medium tracking-wide text-smoke uppercase">{g.label}</div>
            {files.map((c) => {
              const k = g.key === 'untracked' ? '?' : g.key === 'conflict' ? 'U' : (g.key === 'staged' ? c.s[0] : c.s[1]) || 'M'
              return (
                <div key={g.key + c.path} className="flex h-6 items-center gap-2.5 px-2 text-meta" title={`${c.path} · ${k === '?' ? 'new' : (LETTER[k] ?? k)}`}>
                  <span className={`w-3 flex-none text-center font-[family-name:var(--font-term)] text-tag git-${k === '?' ? 'new' : k.toLowerCase()}`}>{k === '?' ? '+' : k}</span>
                  <span className="min-w-0 flex-1 truncate text-left font-[family-name:var(--font-term)] text-fog" dir="rtl">
                    <bdi>{c.path}</bdi>
                  </span>
                </div>
              )
            })}
          </div>
        )
      })}
      {st.count > st.changes.length && <div className="px-2 pt-1 text-tag text-smoke">and {st.count - st.changes.length} more</div>}
    </div>
  )
}

/** Anchored under the branch chip in a pane header. */
export function BranchPopover({ s }: { s: SessionInfo }) {
  const open = useStore((st) => st.branchPicker === s.id)
  const close = (): void => useStore.setState({ branchPicker: null })
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('[data-branch-chip]')) close()
    }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [open])
  return (
    <MotionGroup group="overlays">
      <AnimatePresence>
        {open && (
          <m.div
            ref={ref}
            role="dialog"
            aria-label="Branches and worktrees"
            className="absolute top-[calc(100%+6px)] right-0 z-50 w-[440px] max-w-[calc(100vw-24px)] origin-top-right overflow-hidden rounded-[12px] bg-raise shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)]"
            initial={{ opacity: 0, scale: 0.97, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
            transition={{ duration: 0.16, ease }}
          >
            <BranchPickerBody s={s} onClose={close} />
          </m.div>
        )}
      </AnimatePresence>
    </MotionGroup>
  )
}

/** The phone version: a sheet from the bottom. */
export function BranchSheet() {
  const id = useStore((st) => st.branchPicker)
  const s = useStore((st) => (id ? st.sessions[id] : undefined))
  const close = (): void => useStore.setState({ branchPicker: null })
  return (
    <AnimatePresence>
      {s && (
        <>
          <m.div className="fixed inset-0 z-40 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close} />
          <m.div
            className="fixed inset-x-0 bottom-0 z-50 overflow-hidden rounded-t-[22px] bg-raise pb-[env(safe-area-inset-bottom)] shadow-[0_-1px_0_var(--color-rail-2)]"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', duration: 0.4, bounce: 0 }}
          >
            <div className="mx-auto mt-2 mb-1 h-1 w-9 rounded-full bg-rail-2" />
            <BranchPickerBody s={s} onClose={close} />
          </m.div>
        </>
      )}
    </AnimatePresence>
  )
}

export { openBranchPicker } from '@/lib/lines'

