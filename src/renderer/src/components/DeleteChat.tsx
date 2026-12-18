import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import type { ChatInfo, ChatRef, DeleteEntry, DeletePlan, DeleteResult } from '@shared/protocol'
import { hub } from '@/lib/client'
import { ago } from '@/lib/platform'
import { openIn } from '@/lib/lineChat'
import { useCanPause } from '@/lib/resources'
import { toast, useStore } from '@/lib/store'

const size = (b: number): string => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`)
const chats = (n: number): string => `${n} chat${n === 1 ? '' : 's'}`
const when = (t: number): string => (ago(t) === 'now' ? 'just now' : `${ago(t)} ago`)
const keyOf = (r: ChatRef): string => `${r.agent}:${r.where}:${r.id}`
const FEW = 6

/**
 * Delete one past chat, or every chat of its project, for good. The hub says what would go and what
 * stays, and then deletes exactly what it showed. Without a `project`, only the one chat is offered;
 * without `back`, there's no list to go back to.
 */
export function DeleteChat({ chat, project, only, back, close, done }: { chat: ChatRef & { title: string }; project?: string; only?: { id: ChatInfo['agent']; name: string }; back?: () => void; close: () => void; done?: () => void }) {
  const [one, setOne] = useState<DeletePlan | null>(null)
  const [all, setAll] = useState<DeletePlan | null>(null)
  const [scope, setScope] = useState<'chat' | 'project'>('chat')
  const [inside, setInside] = useState(false)
  const [also, setAlso] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<DeleteResult | null>(null)
  const title = useId()
  const ref = { agent: chat.agent, where: chat.where, id: chat.id }
  const leave = back ?? close
  // A line that has it open stops first: the hub keeps a chat that's in use.
  const line = useStore((s) => openIn(Object.values(s.sessions), ref))
  const pauses = useCanPause() && !!line?.resumable
  const [stopping, setStopping] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)

  // The hub has said why when it answers nothing.
  useEffect(() => void hub.deletePlan(ref).then((p) => (p ? setOne(p) : leave())), [])
  useEffect(() => {
    if (!stopping || line) return
    let off = false
    void (async () => {
      // Its process can need a moment more to be gone.
      for (let i = 0; i < 6 && !off; i++) {
        if (i) await new Promise((r) => setTimeout(r, 500))
        const p = await hub.deletePlan(ref)
        if (off) return
        if (!p) return leave()
        setOne(p)
        if (p.count) break
      }
      if (!off) setStopping(false)
    })()
    return () => void (off = true)
  }, [stopping, !line])
  const stop = (): void => {
    if (!line) return
    setStopping(true)
    // The button pressed goes away: stay in the dialog, on the safe one.
    cancel.current?.focus()
    if (pauses) hub.pause(line.id)
    else hub.kill(line.id)
  }
  useEffect(() => {
    if (!project) return
    let off = false
    setAll(null)
    void hub.deletePlan({ ...ref, project: true, inside, only: only?.id }).then((p) => !off && setAll(p))
    return () => void (off = true)
  }, [inside])

  // Escape goes back to the list, also when the button that had the focus is gone.
  const escape = useRef(leave)
  escape.current = () => void (busy || leave())
  useEffect(() => {
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && (e.stopPropagation(), escape.current()))
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  const plan = scope === 'chat' ? one : all
  const picked = (plan?.related ?? []).filter((r) => also.has(keyOf(r)))
  const count = (plan?.count ?? 0) + picked.length
  // Only worth a choice when the project has more than this one.
  const more = !!project && (!all || all.count + all.kept.length > 1 || !!all.inside || inside)

  const it = one?.chats[0] ?? one?.kept[0]
  const about = it ? `${it.label}, ${size(it.size)}, last used ${when(it.at)}` : 'Looking…'
  const working = line?.state === 'working' || line?.state === 'starting'

  const go = async (): Promise<void> => {
    if (!plan) return
    setBusy(true)
    const r = await hub.deleteChats(plan.id, picked)
    setBusy(false)
    // Something changed since it was shown: look again.
    if (!r) return leave()
    done?.()
    if (r.kept.length || r.failed.length || r.prompts === undefined) return setResult(r)
    toast(r.message)
    leave()
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-labelledby={title}>
      <header className="flex flex-none items-center gap-2 border-b border-rail py-2.5 pr-4 pl-3 sm:pr-5">
        {back && (
          <button className="icon-btn phone:!size-11" aria-label="Back to past chats" autoFocus disabled={busy} onClick={back}>
            <ArrowLeft size={16} />
          </button>
        )}
        <h2 id={title} className={`${back ? '' : 'pl-2 sm:pl-3'} min-w-0 flex-1 text-[1.0625rem] font-semibold tracking-[-0.015em]`}>
          {result ? 'What was deleted' : back ? 'Delete for good' : 'Delete chat for good'}
        </h2>
        <button className="icon-btn phone:!size-11" aria-label="Close" autoFocus={!back} disabled={busy} onClick={close}>
          <X size={16} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5 text-[0.84375rem] leading-relaxed sm:px-6 phone:text-[1rem]">
        {result ? (
          <>
            <p className="text-chalk" role="status">
              {result.message}
            </p>
            <Entries title="Couldn’t be deleted" list={result.failed} />
            <Entries title="Kept" list={result.kept} />
            <Notes list={result.notes} />
          </>
        ) : (
          <>
            <div {...(project && { role: 'radiogroup', 'aria-label': 'What to delete' })} className="flex flex-col gap-1">
              {project ? (
                <Choice on={scope === 'chat'} pick={() => setScope('chat')} name={chat.title} hint={about} />
              ) : (
                <p>
                  <span className="line-clamp-2 break-words text-chalk">{chat.title}</span>
                  <span className="block text-[0.78125rem] text-fog phone:text-[0.875rem]">{about}</span>
                </p>
              )}
              {more && (
                <Choice
                  on={scope === 'project'}
                  pick={() => setScope('project')}
                  name={`Every ${only ? `${only.name} ` : ''}chat in ${project}`}
                  hint={all ? `${chats(all.count)}, ${size(all.bytes)}${all.oldest ? `, the oldest from ${when(all.oldest)}` : ''}` : 'Counting…'}
                />
              )}
              {scope === 'project' && (inside || all?.inside) && (
                <label className="ml-7 flex min-h-11 items-center gap-3 text-fog">
                  <input type="checkbox" className="size-4 flex-none accent-[var(--color-flame)]" checked={inside} onChange={(e) => setInside(e.target.checked)} />
                  {all?.inside ? `And the ${chats(all.inside.count)} (${size(all.inside.bytes)}) in folders inside it` : 'And the chats in folders inside it'}
                </label>
              )}
            </div>

            {!plan ? (
              <div className="flex flex-col gap-2" aria-busy="true" aria-label="Looking">
                <div className="h-4 w-48 animate-pulse rounded bg-raise-2" />
                <div className="h-3 w-72 max-w-full animate-pulse rounded bg-raise-2" />
              </div>
            ) : (
              <>
                {scope === 'project' && <Entries key={plan.id} title={`Deletes ${chats(plan.count)}`} list={plan.chats} total={plan.count} empty="No chats here can be deleted now." />}
                {scope === 'chat' && plan.kept.length === 1 ? <p className="text-fog">{plan.kept[0]!.why}</p> : <Entries title={scope === 'chat' ? 'This one can’t go yet' : 'Stays'} list={plan.kept} />}
                {plan.lines.length > 0 && (
                  <p className="text-fog">
                    {plan.lines.length === 1 ? 'The line' : 'The lines'} <span className="text-chalk">{names(plan.lines.map((l) => `@${l.name}`))}</span> {plan.lines.length === 1 ? 'goes' : 'go'} too, with {plan.lines.length === 1 ? 'its last screen and everything it' : 'their last screens and everything they'} printed. {plan.lines.length === 1 ? 'It' : 'They'} couldn’t open {scope === 'chat' ? 'this chat' : 'those chats'} again.
                  </p>
                )}
                {plan.count > 0 && plan.related.length > 0 && (
                  <fieldset className="min-w-0">
                    <legend className="mb-1 font-medium text-chalk">Also about this work. Pick any to delete too.</legend>
                    {plan.related.map((r) => (
                      <label key={keyOf(r)} className="flex min-h-11 items-start gap-3 py-1.5">
                        <input
                          type="checkbox"
                          className="mt-1 size-4 flex-none accent-[var(--color-flame)]"
                          checked={also.has(keyOf(r))}
                          onChange={(e) =>
                            setAlso((was) => {
                              const next = new Set(was)
                              if (e.target.checked) next.add(keyOf(r))
                              else next.delete(keyOf(r))
                              return next
                            })
                          }
                        />
                        <Entry x={r} />
                      </label>
                    ))}
                  </fieldset>
                )}
                {plan.count > 0 && <Notes list={plan.notes} />}
              </>
            )}
          </>
        )}
      </div>

      <footer className="flex flex-none flex-wrap items-center gap-2 border-t border-rail px-5 py-3.5 sm:px-6 phone:pb-[calc(14px+env(safe-area-inset-bottom))]">
        {result ? (
          <button className="btn ml-auto !h-9 phone:!h-11" onClick={leave}>
            {back ? 'Back to past chats' : 'Done'}
          </button>
        ) : (
          <>
            <p role="status" className="min-w-[180px] flex-1 empty:hidden phone:basis-full text-[0.8125rem] text-fog phone:text-[0.875rem]">{count ? `You can’t undo this, or resume ${count === 1 ? 'it' : 'them'}.` : line && scope === 'chat' ? `${working ? 'It’s working now, and this stops it. ' : ''}Nothing is deleted yet.` : ''}</p>
            <button ref={cancel} className="btn btn-ghost !h-9 phone:!h-11 phone:flex-1 sm:ml-auto" disabled={busy} onClick={leave}>
              Cancel
            </button>
            {scope === 'chat' && one && !one.count && (line || stopping) ? (
              <button className="btn !h-9 phone:!h-11 phone:flex-1" disabled={stopping} onClick={stop}>
                {stopping ? 'Stopping…' : `${pauses ? 'Pause' : 'End'} @${line!.name} first`}
              </button>
            ) : (
            <button className="btn btn-danger !h-9 phone:!h-11 phone:flex-1" disabled={busy || !plan?.count} onClick={() => void go()}>
              {busy ? 'Deleting…' : count > 1 ? `Delete ${chats(count)}` : 'Delete chat'}
            </button>
            )}
          </>
        )}
      </footer>
    </section>
  )
}

const names = (l: string[]): string => (l.length > 4 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : (l[0] ?? ''))

function Choice({ on, pick, name, hint }: { on: boolean; pick: () => void; name: string; hint: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[10px] py-1.5">
      <input type="radio" name="delete-scope" className="mt-1 size-4 flex-none accent-[var(--color-flame)]" checked={on} onChange={pick} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-chalk">{name}</span>
        <span className="block text-[0.78125rem] text-fog phone:text-[0.875rem]">{hint}</span>
      </span>
    </label>
  )
}

function Entry({ x }: { x: DeleteEntry }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-chalk">{x.title}</span>
      <span className="block text-[0.78125rem] text-fog phone:text-[0.875rem]">{x.why ?? `${x.label}, ${size(x.size)}, ${when(x.at)}`}</span>
    </span>
  )
}

function Entries({ title, list, total = list.length, empty }: { title: string; list: DeleteEntry[]; total?: number; empty?: string }) {
  const [open, setOpen] = useState(false)
  if (!total) return empty ? <p className="text-fog">{empty}</p> : null
  const shown = open ? list : list.slice(0, FEW)
  return (
    <div>
      <h3 className="mb-1 font-medium text-chalk">{title}</h3>
      <ul>
        {shown.map((x) => (
          <li key={keyOf(x)} className="flex py-1.5">
            <Entry x={x} />
          </li>
        ))}
      </ul>
      {total > shown.length &&
        (open ? (
          <p className="text-fog">And {total - shown.length} older ones.</p>
        ) : (
          <button className="btn btn-ghost -ml-3 phone:!h-11" onClick={() => setOpen(true)}>
            Show {list.length < total ? `the newest ${list.length}` : `all ${total}`}
          </button>
        ))}
    </div>
  )
}

function Notes({ list }: { list: string[] }) {
  return (
    <div className="text-[0.8125rem] text-fog phone:text-[0.875rem]">
      <h3 className="mb-1 font-medium text-chalk">What this doesn’t delete</h3>
      <ul className="flex list-disc flex-col gap-1 pl-4">
        <li>What Anthropic, OpenAI or another provider keeps. This removes the copies on this computer.</li>
        {list.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  )
}
