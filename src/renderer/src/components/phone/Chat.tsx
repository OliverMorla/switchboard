import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, AudioLines, Bot, Check, ChevronRight, Copy, FileText, Globe, ListTodo, MessageCircleQuestion, PencilLine, Search, SquareTerminal, Volume2, VolumeX, Wrench } from 'lucide-react'
import type { ChatItem, SessionInfo, ToolKind } from '@shared/protocol'
import { hub } from '@/lib/client'
import { loadEarlier, rowsOf, summarize, useChat, type Chat as Conversation, type Pending, type Row } from '@/lib/feed'
import { speakable } from '@/lib/speakable'
import { toast } from '@/lib/store'
import { canSpeak, hush, readAloud } from '@/lib/voice'
import { Bars } from './Mark'
import { Markdown } from './parts'
import { Question } from './Question'

/** Rows drawn at first, and added each time you ask for more. */
const PAGE = 60
const GAP_MS = 45 * 60_000

export function Chat({ s, onTerminal }: { s: SessionInfo; onTerminal: () => void }) {
  const chat = useChat(s.id)
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  /** Distance from the end to hold on to while older messages go in above. */
  const hold = useRef<number | null>(null)
  const [away, setAway] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [loading, setLoading] = useState(false)
  const rows = useMemo(() => rowsOf(chat.items), [chat.items])
  const visible = rows.slice(-shown)
  const older = rows.length > visible.length || chat.more

  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => {
      if (stuck.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(inner.current!)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => hush, [])

  const first = visible[0] && keyOf(visible[0])
  useLayoutEffect(() => {
    const el = box.current!
    if (hold.current === null) return
    el.scrollTop = el.scrollHeight - hold.current
    hold.current = null
    setLoading(false)
  }, [first])

  const more = (): void => {
    const el = box.current!
    hold.current = el.scrollHeight - el.scrollTop
    stuck.current = false
    setShown((n) => n + PAGE)
    // The rest is still on the computer: ask, and it arrives as a longer list.
    if (rows.length <= visible.length) {
      setLoading(true)
      loadEarlier(s.id)
      setTimeout(() => setLoading(false), 6000)
    }
  }
  const toEnd = useCallback((smooth = true) => {
    stuck.current = true
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' })
  }, [])
  // What you just sent is always worth seeing.
  const sent = chat.pending.at(-1)?.key
  useEffect(() => {
    if (sent) toEnd(false)
  }, [sent, toEnd])

  const tail = rows.at(-1)
  const running = tail?.kind === 'did' && tail.items.at(-1)!.state === 'running'
  const busy = (s.state === 'working' || s.state === 'starting') && !s.menu && !s.gate

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={box}
        className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onScroll={(e) => {
          const el = e.currentTarget
          const end = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          stuck.current = end
          setAway(!end)
        }}
      >
        <div ref={inner} className="flex min-h-full flex-col justify-end px-5 pt-4 pb-6">
          {older && (
            <button className="mx-auto mb-6 min-h-11 rounded-full bg-raise px-5 text-[0.9375rem] font-medium text-chalk active:bg-raise-2" disabled={loading} onClick={more}>
              {loading ? 'Loading…' : 'Show earlier'}
            </button>
          )}
          {chat.status === 'loading' ? <Skeleton /> : !rows.length && !chat.pending.length && !busy && !s.menu && !s.gate ? <Empty s={s} status={chat.status} onTerminal={onTerminal} /> : null}
          <ul className="feed flex flex-col gap-5">
            {visible.map((r, i) => (
              <RowView key={keyOf(r)} row={r} prev={atOf(visible[i - 1])} id={s.id} end={isEnd(visible, i, busy)} name={s.name} />
            ))}
            {chat.pending.map((p) => (
              <PendingRow key={`p${p.key}`} p={p} name={s.name} />
            ))}
          </ul>
          {(s.menu || s.gate) && (
            <div className="pt-6">
              <Question s={s} onTerminal={onTerminal} />
            </div>
          )}
          {busy && !running && (
            <div className="flex items-center gap-3 pt-5 text-[0.9375rem] text-fog">
              <Bars />
              <span className="shine min-w-0 truncate">{s.state === 'starting' ? 'Starting' : (s.step ?? 'Working')}</span>
            </div>
          )}
        </div>
      </div>
      <AnimatePresence>
        {away && (
          <motion.button
            className="dock glassy absolute bottom-3 left-1/2 -ml-[22px] grid size-11 place-items-center rounded-full text-chalk"
            aria-label="Go to the latest message"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.16 }}
            onClick={() => toEnd()}
          >
            <ArrowDown size={20} />
          </motion.button>
        )}
      </AnimatePresence>
      <Announce chat={chat} s={s} />
    </div>
  )
}

const keyOf = (r: Row): string => (r.kind === 'did' ? r.key : `s${r.item.id}`)
const atOf = (r?: Row): number | undefined => (!r ? undefined : r.kind === 'did' ? r.items.at(-1)!.at : r.item.at)

/** The last thing the agent says before you speak again: that's the one to copy or hear. */
function isEnd(rows: Row[], i: number, busy: boolean): boolean {
  const r = rows[i]!
  if (r.kind !== 'said' || r.item.k !== 'agent') return false
  const next = rows[i + 1]
  return next ? next.kind === 'said' && next.item.k === 'you' : !busy
}

/** New replies, for a screen reader: once each, when they're finished. */
function Announce({ chat, s }: { chat: Conversation; s: SessionInfo }) {
  const last = chat.items.at(-1)
  const seen = useRef({ epoch: -1, id: -1 })
  const [text, setText] = useState('')
  useEffect(() => {
    if (!last) return
    const fresh = seen.current.epoch === chat.epoch && last.id > seen.current.id
    seen.current = { epoch: chat.epoch, id: last.id }
    if (fresh && last.k === 'agent') setText(`@${s.name}: ${speakable(last.text).slice(0, 600)}`)
  }, [last, chat.epoch, s.name])
  return (
    <div className="sr-only" role="log" aria-live="polite">
      {text}
    </div>
  )
}

const RowView = memo(
  function RowView({ row, prev, id, end, name }: { row: Row; prev?: number; id: string; end: boolean; name: string }) {
    const at = row.kind === 'did' ? row.items[0]!.at : row.item.at
    return (
      <li>
        {at && (!prev || at - prev > GAP_MS) && <time className="block pt-3 pb-5 text-center text-[0.8125rem] text-smoke">{when(at)}</time>}
        {row.kind === 'did' ? <Did items={row.items} /> : row.item.k === 'you' ? <You x={row.item} id={id} /> : row.item.k === 'note' ? <Note text={row.item.text} /> : row.item.k === 'tool' ? <Asked x={row.item} /> : <Reply x={row.item} id={id} end={end} name={name} />}
      </li>
    )
  },
  (a, b) => a.prev === b.prev && a.id === b.id && a.end === b.end && a.name === b.name && sameRow(a.row, b.row)
)
const sameRow = (a: Row, b: Row): boolean => (a.kind === 'did' ? b.kind === 'did' && a.items.length === b.items.length && a.items.every((x, i) => x === b.items[i]) : b.kind === 'said' && a.item === b.item)

function when(t: number): string {
  const d = new Date(t)
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return days === 0 ? `Today, ${time}` : days === 1 ? `Yesterday, ${time}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(days > 300 && { year: 'numeric' }) })}, ${time}`
}

const Note = ({ text }: { text: string }) => <p className="text-center text-[0.875rem] text-smoke">{text}</p>

function Attachments({ files, url }: { files: { name: string; image: boolean; id?: string; url?: string }[]; url: (f: { id?: string; url?: string }) => string | undefined }) {
  return (
    <div className="flex flex-wrap items-end justify-end gap-2">
      {files.map((f, i) => {
        const src = url(f)
        return f.image && src ? (
          <a key={i} href={src} target="_blank" rel="noreferrer" aria-label={`Open ${f.name}`}>
            <img src={src} alt={f.name} loading="lazy" className="h-36 max-w-[220px] rounded-[18px] bg-raise object-cover" />
          </a>
        ) : (
          <a key={i} {...(src ? { href: src, target: '_blank', rel: 'noreferrer' } : {})} className="flex min-h-11 max-w-[240px] items-center gap-2.5 rounded-[14px] bg-raise px-3.5 text-[0.9375rem]">
            <FileText size={17} className="flex-none text-smoke" aria-hidden />
            <span className="truncate">{f.name}</span>
          </a>
        )
      })}
    </div>
  )
}

const Spoken = () => (
  <span className="mr-1.5 inline-block align-[-3px] text-smoke">
    <AudioLines size={16} aria-label="Spoken" />
  </span>
)

function You({ x, id }: { x: ChatItem; id: string }) {
  return (
    <div className="flex flex-col items-end gap-2">
      <span className="sr-only">You said</span>
      {!!x.files?.length && <Attachments files={x.files} url={(f) => f.id && hub.uploadUrl(id, f.id)} />}
      {x.text && (
        <Long>
          {x.voice && <Spoken />}
          {x.text}
        </Long>
      )}
    </div>
  )
}

/** Your own message; a pasted page folds. */
function Long({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => setTall((ref.current?.scrollHeight ?? 0) > 330), [])
  return (
    <>
      <div ref={ref} className="said-bubble" style={tall && !open ? { maxHeight: 300, overflow: 'hidden', maskImage: 'linear-gradient(#000 70%, transparent)' } : undefined}>
        {children}
      </div>
      {tall && (
        <button className="min-h-11 px-2 text-[0.9375rem] text-fog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </>
  )
}

function PendingRow({ p, name }: { p: Pending; name: string }) {
  return (
    <motion.li className="flex flex-col items-end gap-2" initial={{ opacity: 0, y: 14, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: 'spring', bounce: 0, duration: 0.32 }}>
      {p.files.length > 0 && <Attachments files={p.files} url={(f) => f.url} />}
      {p.text && (
        <div className="said-bubble">
          {p.voice && <Spoken />}
          {p.text}
        </div>
      )}
      {p.held && <p className="text-[0.875rem] text-smoke">Goes to @{name} once its question is answered</p>}
    </motion.li>
  )
}

function Reply({ x, id, end, name }: { x: ChatItem; id: string; end: boolean; name: string }) {
  return (
    <div>
      <span className="sr-only">@{name} said</span>
      <Markdown text={x.text} id={id} waiting={<div className="prose whitespace-pre-wrap">{x.text}</div>} />
      {end && <ReplyTools text={x.text} />}
    </div>
  )
}

function ReplyTools({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const [talking, setTalking] = useState(false)
  const listen = (): void => {
    if (talking) return hush()
    setTalking(true)
    void readAloud(speakable(text)).finally(() => setTalking(false))
  }
  return (
    <div className="-ml-3 flex pt-1">
      <button
        className="tap !text-smoke"
        aria-label={copied ? 'Copied' : 'Copy reply'}
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1600)
            },
            () => toast('Couldn’t copy the reply.', 'error')
          )
        }
      >
        {copied ? <Check size={18} /> : <Copy size={18} />}
      </button>
      {canSpeak && (
        <button className="tap !text-smoke" aria-label={talking ? 'Stop reading' : 'Read aloud'} aria-pressed={talking} onClick={listen}>
          {talking ? <VolumeX size={19} /> : <Volume2 size={19} />}
        </button>
      )}
    </div>
  )
}

/** A question the agent asked, with what you picked. */
function Asked({ x }: { x: ChatItem }) {
  return (
    <div className="rounded-[18px] bg-raise px-4 py-3.5">
      <p className="flex gap-3 text-[1rem] leading-normal">
        <MessageCircleQuestion size={18} className="mt-[3px] flex-none text-smoke" aria-hidden />
        <span className="min-w-0 whitespace-pre-line">{x.text}</span>
      </p>
      {x.out && <p className="mt-1 pl-[30px] font-medium whitespace-pre-line">{x.out}</p>}
    </div>
  )
}

const ICON: Record<ToolKind, typeof Search> = { run: SquareTerminal, edit: PencilLine, read: FileText, search: Search, web: Globe, agent: Bot, ask: MessageCircleQuestion, plan: ListTodo, other: Wrench }

/** What the agent did between two things it said: one quiet line, with every step inside. */
function Did({ items }: { items: ChatItem[] }) {
  const [open, setOpen] = useState(false)
  const last = items.at(-1)!
  const running = last.state === 'running'
  const bad = items.filter((x) => x.state === 'failed').length
  const Icon = ICON[(running ? last : items[0]!).tool ?? 'other']
  const added = items.reduce((n, x) => n + (x.added ?? 0), 0)
  const removed = items.reduce((n, x) => n + (x.removed ?? 0), 0)
  return (
    <div>
      <button className="-mx-2 flex min-h-11 max-w-[calc(100%+16px)] items-center gap-2.5 rounded-[12px] px-2 text-left text-[0.9375rem] text-fog active:bg-raise" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon size={17} className="flex-none text-smoke" aria-hidden />
        <span className={`min-w-0 truncate ${running ? 'shine' : ''}`}>{running ? summarize([last]) : summarize(items)}</span>
        {!running && added + removed > 0 && (
          <span className="flex-none text-[0.8125rem] text-smoke tabular-nums">
            +{added} −{removed}
          </span>
        )}
        {!running && bad > 0 && <span className="flex-none text-[0.8125rem] text-smoke">{bad === items.length ? 'failed' : `${bad} failed`}</span>}
        <ChevronRight size={16} className={`flex-none text-smoke transition-transform duration-200 ${open ? 'rotate-90' : ''}`} aria-hidden />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.3 }}>
            {items.length === 1 ? (
              <Detail x={last} />
            ) : (
              <ul className="ml-2 border-l border-rail pt-1 pl-3">
                {items.map((x) => (
                  <Step key={x.id} x={x} />
                ))}
              </ul>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function Step({ x }: { x: ChatItem }) {
  const [open, setOpen] = useState(false)
  const Icon = ICON[x.tool ?? 'other']
  return (
    <li>
      <button className="flex min-h-11 w-full items-center gap-2.5 text-left text-[0.9375rem] text-fog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon size={16} className="flex-none text-smoke" aria-hidden />
        <span className={`min-w-0 truncate ${x.state === 'running' ? 'shine' : ''}`}>{summarize([x])}</span>
        {x.state === 'failed' && <span className="flex-none text-[0.8125rem] text-smoke">failed</span>}
        {(x.added || x.removed) && (
          <span className="flex-none text-[0.8125rem] text-smoke tabular-nums">
            +{x.added ?? 0} −{x.removed ?? 0}
          </span>
        )}
      </button>
      {open && <Detail x={x} />}
    </li>
  )
}

function Detail({ x }: { x: ChatItem }) {
  const pre = 'max-h-[320px] overflow-auto overscroll-contain px-4 py-3 font-[family-name:var(--font-term)] text-[0.8125rem] leading-[1.6] break-words whitespace-pre-wrap select-text'
  return (
    <div className="mt-1 mb-3 overflow-hidden rounded-[14px] bg-raise">
      {x.detail && (
        <pre className={pre} tabIndex={0} aria-label="What it ran">
          {x.detail}
        </pre>
      )}
      {x.diff && (
        <div className={`diff max-h-[360px] overflow-auto py-2 ${x.detail ? 'border-t border-rail-2' : ''}`} tabIndex={0} role="region" aria-label="Changes">
          {x.diff.map((l, i) => (
            <div key={i} data-k={l[0]}>
              {l || ' '}
            </div>
          ))}
        </div>
      )}
      {x.out && (
        <pre className={`${pre} text-fog ${x.detail || x.diff ? 'border-t border-rail-2' : ''}`} tabIndex={0} aria-label="What it printed">
          {x.out}
        </pre>
      )}
      {!x.detail && !x.diff && !x.out && <p className="px-4 py-3 text-[0.9375rem] text-fog">{x.state === 'running' ? 'Still running' : 'Nothing printed'}</p>}
    </div>
  )
}

function Empty({ s, status, onTerminal }: { s: SessionInfo; status: Conversation['status']; onTerminal: () => void }) {
  return (
    <div className="m-auto max-w-[300px] py-10 text-center">
      {status === 'unsupported' ? (
        <>
          <h2 className="text-[length:min(1.25rem,36px)] leading-tight font-semibold tracking-[-0.015em]">Chat can’t be shown</h2>
          <p className="mt-2 leading-relaxed text-fog">This agent doesn’t keep its conversation where Switchboard can read it.</p>
          <button className="wide-btn mt-6 !justify-center" data-main onClick={onTerminal}>
            Open the terminal
          </button>
        </>
      ) : (
        <>
          <h2 className="text-[length:min(1.25rem,36px)] leading-tight font-semibold tracking-[-0.015em]">What should @{s.name} do?</h2>
          <p className="mt-2 leading-relaxed text-fog">{s.project ? `It works in ${s.project.name}.` : 'Ask a question, or describe a task.'}</p>
        </>
      )}
    </div>
  )
}

const Skeleton = () => (
  <div className="flex flex-col gap-6 pb-2" aria-busy="true" aria-label="Loading the conversation">
    <span className="h-11 w-3/5 animate-pulse self-end rounded-[22px] bg-raise-2" />
    {[92, 80, 56].map((w) => (
      <span key={w} className="-mt-2 h-3.5 animate-pulse rounded bg-raise-2" style={{ width: `${w}%` }} />
    ))}
  </div>
)
