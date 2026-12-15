import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronRight, X } from 'lucide-react'
import type { ChatAgent, ChildLine } from '@shared/protocol'
import { hub } from '@/lib/client'
import { kindLabel } from '@/lib/lines'
import { ago } from '@/lib/platform'
import { showSession, useStore } from '@/lib/store'

const STATE: Record<NonNullable<ChildLine['state']>, string> = { starting: 'Starting', working: 'Working', idle: 'Idle', waiting: 'Needs you', exited: 'Ended' }

const when = (t: number): string => (ago(t) === 'now' ? 'just now' : `${ago(t)} ago`)

/** Lines `id` opened: the ones in the sidebar, then the ones that left it, newest first. */
export function ChildList({ id, onOpen }: { id: string; onOpen: () => void }) {
  const [list, setList] = useState<ChildLine[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const pane = useStore((s) => s.focused)
  useEffect(() => {
    let here = true
    void hub.children(id).then((r) => here && setList(r ?? []))
    return () => {
      here = false
    }
  }, [id])
  const open = async (c: ChildLine): Promise<void> => {
    if (c.state) showSession(c.id)
    else {
      setBusy(c.id)
      const next = await hub.chatResume({ agent: c.kind as ChatAgent, where: c.where, id: c.chat! })
      setBusy(null)
      if (!next) return
      showSession(next, pane)
    }
    onOpen()
  }
  if (!list) return <p className="px-3 py-5 text-[0.875rem] text-fog" aria-busy="true">Looking…</p>
  if (!list.length) return <p className="px-3 py-5 text-[0.875rem] leading-relaxed text-fog">This line hasn’t opened any others. When its agent starts a helper line, it’s listed here, also after it leaves the sidebar.</p>
  return (
    <ul>
      {list.map((c) => {
        const can = !!c.state || !!c.chat
        return (
          <li key={c.id}>
            <button
              className="flex min-h-[52px] w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left enabled:hover:bg-raise-2 enabled:active:bg-raise-2 disabled:cursor-default"
              disabled={!can || busy !== null}
              onClick={() => void open(c)}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.875rem] font-medium text-chalk phone:text-[1rem]">{c.title}</span>
                <span className="block truncate text-[0.78125rem] text-smoke phone:text-[0.875rem]">
                  @{c.name}, {kindLabel(c.kind)}, opened {when(c.at)}
                  {c.closedAt ? `, closed ${when(c.closedAt)}` : ''}
                </span>
              </span>
              <span className="flex-none text-[0.78125rem] text-fog phone:text-[0.875rem]">{busy === c.id ? 'Opening…' : c.state ? STATE[c.state] : c.chat ? 'Reopen' : 'No chat kept'}</span>
              {can && <ChevronRight size={15} className="flex-none text-smoke" aria-hidden />}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** The same list as a window, from a line's menu on a computer. */
export function ChildrenDialog() {
  const id = useStore((s) => s.childrenOf)
  const name = useStore((s) => (id ? s.sessions[id]?.name : undefined))
  const close = (): void => useStore.setState({ childrenOf: null })
  useEffect(() => {
    if (!id) return
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && close())
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [id])
  return (
    <AnimatePresence>
      {id && (
        <motion.div
          className="fixed inset-0 z-40 flex items-start justify-center bg-[var(--sb-overlay)] p-4 pt-[12vh]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="children-title"
            className="flex max-h-[70vh] w-full max-w-[520px] flex-col rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)]"
            initial={{ opacity: 0, y: 8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.1 } }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
            <header className="flex flex-none items-center gap-3 py-4 pr-3 pl-6">
              <h2 id="children-title" className="min-w-0 flex-1 truncate text-[1.0625rem] font-semibold tracking-[-0.015em]">
                Lines @{name} opened
              </h2>
              <button autoFocus className="icon-btn" aria-label="Close" onClick={close}>
                <X size={16} />
              </button>
            </header>
            <div className="min-h-0 overflow-y-auto px-3 pb-4">
              <ChildList id={id} onOpen={close} />
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
