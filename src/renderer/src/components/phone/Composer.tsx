import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, FileText, Mic, Plus, RotateCw, Square, X } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { isImageName } from '@shared/say'
import { hub } from '@/lib/client'
import { say } from '@/lib/feed'
import { shrink } from '@/lib/images'
import { realKeyboard } from '@/lib/phone'
import { isTouch } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'
import { listen, type Listening } from '@/lib/voice'

interface Attachment {
  key: number
  file: File
  image: boolean
  url?: string
  /** Set once it's on the computer. */
  id?: string
  done: number
  error?: boolean
}
interface Draft {
  text: string
  files: Attachment[]
}

/** What you were writing to each line survives going back to the list. */
const drafts = new Map<string, Draft>()
let key = 0
const MAX_FILES = 10

/** Words and files for a line's composer from elsewhere (something shared from another app), waiting for it. */
const offers = new Map<string, { text: string; files: File[] }>()
const heard = new Set<() => void>()
/** Puts text and files in a line's composer, as if typed and attached there. Nothing is sent: that's still Send. */
export function offerDraft(id: string, o: { text: string; files: File[] }): void {
  offers.set(id, o)
  heard.forEach((f) => f())
}

export function Composer({ s }: { s: SessionInfo }) {
  const [text, setText] = useState(() => drafts.get(s.id)?.text ?? '')
  const [files, setFiles] = useState<Attachment[]>(() => drafts.get(s.id)?.files ?? [])
  const online = useStore((st) => st.conn === 'open')
  const [ear, setEar] = useState<Listening | null>(null)
  const [level, setLevel] = useState(0)
  const [writing, setWriting] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const pick = useRef<HTMLInputElement>(null)
  const live = useRef<Draft>({ text, files })
  live.current = { text, files }
  drafts.set(s.id, live.current)

  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])
  useEffect(() => () => ear?.cancel(), [ear])
  // Something shared to this line: added to what's already written, files attached the usual way.
  const take = useRef<() => void>(() => {})
  take.current = () => {
    const o = offers.get(s.id)
    if (!o) return
    offers.delete(s.id)
    if (o.text) setText((t) => (t.trim() ? `${t.trimEnd()}\n${o.text}` : o.text))
    if (o.files.length) attach(o.files)
  }
  useEffect(() => {
    const f = (): void => take.current()
    heard.add(f)
    f()
    return () => void heard.delete(f)
  }, [])

  const patch = useCallback((k: number, p: Partial<Attachment>) => setFiles((l) => l.map((x) => (x.key === k ? { ...x, ...p } : x))), [])
  const upload = async (a: Attachment): Promise<void> => {
    patch(a.key, { error: false, done: 0 })
    try {
      const file = await shrink(a.file)
      const r = await hub.upload(s.id, file, (done) => patch(a.key, { done }))
      patch(a.key, { id: r.id, done: 1 })
    } catch (e) {
      patch(a.key, { error: true })
      toast(`Couldn’t send ${a.file.name || 'that file'}: ${(e as Error).message}`, 'error')
    }
  }
  const attach = (list: Iterable<File>): void => {
    const room = MAX_FILES - files.length
    const all = [...list]
    if (all.length > room) toast(`Up to ${MAX_FILES} files go with one message.`)
    const next = all.slice(0, room).map((file): Attachment => {
      const image = file.type.startsWith('image/') || isImageName(file.name)
      return { key: ++key, file, image, url: image ? URL.createObjectURL(file) : undefined, done: 0 }
    })
    setFiles((l) => [...l, ...next])
    next.forEach((a) => void upload(a))
  }
  const drop = (a: Attachment): void => {
    setFiles((l) => l.filter((x) => x !== a))
    if (a.url) URL.revokeObjectURL(a.url)
  }

  const sending = files.some((f) => !f.id && !f.error)
  const ready = files.filter((f) => f.id)
  const can = online && !sending && !files.some((f) => f.error) && (text.trim().length > 0 || ready.length > 0)
  const working = s.state === 'working' && !s.menu

  const send = async (): Promise<void> => {
    if (!can) return
    ear?.cancel()
    const was = { text, files }
    setText('')
    setFiles([])
    const ok = await say(s.id, was.text, ready.map((f) => ({ id: f.id!, name: f.file.name || 'photo.jpg', image: f.image, url: f.url })))
    // Turned down: give the words back, unless they've started on new ones.
    if (!ok && !live.current.text && !live.current.files.length) {
      setText(was.text)
      setFiles(was.files)
    }
  }

  const dictate = (): void => {
    if (ear) return ear.finish()
    const base = text.trim() ? `${text.trim()} ` : ''
    const l = listen({ onText: (t) => setText(base + t), onLevel: setLevel, onWriting: () => setWriting(true) })
    setEar(l)
    l.text
      .then((t) => t && setText(base + t))
      .catch((e: Error) => toast(e.message, 'error'))
      .finally(() => {
        setEar(null)
        setLevel(0)
        setWriting(false)
      })
  }

  return (
    <div className="flex-none px-3 pt-1 pb-[calc(12px+var(--safe-b))] split:pb-[max(8px,var(--safe-b))]">
      <div className="composer split:flex split:flex-wrap split:items-end">
        <AnimatePresence initial={false}>
          {files.length > 0 && (
            <motion.ul className="no-scrollbar flex gap-2 overflow-x-auto px-3 pt-3 split:w-full" aria-label="Attached files" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }}>
              {files.map((f) => (
                <Attached key={f.key} f={f} onDrop={() => drop(f)} onRetry={() => void upload(f)} />
              ))}
            </motion.ul>
          )}
        </AnimatePresence>
        <div className="split:min-w-0 split:flex-1">
          <textarea
            ref={area}
            className="px-5 pt-3.5 pb-1.5 split:py-3.5"
            rows={1}
            aria-label={`Message @${s.name}`}
            placeholder={writing ? 'Writing it down…' : ear ? 'Listening…' : s.menu ? 'Or say something else' : `Message @${s.name}`}
            value={text}
            enterKeyHint={isTouch ? 'enter' : 'send'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && (isTouch && !realKeyboard() ? e.metaKey || e.ctrlKey : !e.shiftKey)) {
                e.preventDefault()
                void send()
              }
            }}
            onPaste={(e) => {
              const pasted = [...e.clipboardData.files]
              if (!pasted.length) return
              e.preventDefault()
              attach(pasted)
            }}
          />
        </div>
        <div className="flex items-center gap-1 px-1.5 pt-1 pb-1.5">
          <button className="tap" aria-label="Attach photos or files" onClick={() => pick.current?.click()}>
            <Plus size={22} />
          </button>
          <input
            ref={pick}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              attach(e.target.files ?? [])
              e.target.value = ''
            }}
          />
          <span className="flex-1 split:hidden" />
          <button className="tap relative" aria-label={ear ? 'Stop dictating' : 'Dictate'} aria-pressed={!!ear} onClick={dictate}>
            {ear && <span className="absolute inset-0 rounded-full bg-raise-2 transition-transform duration-75" style={{ transform: `scale(${0.8 + level * 0.5})` }} aria-hidden />}
            {ear ? <Square size={15} fill="currentColor" className="relative text-chalk" /> : <Mic size={21} />}
          </button>
          {working && !text.trim() && !files.length ? (
            <button className="tap tap-solid" aria-label={`Stop @${s.name}`} onClick={() => hub.interrupt(s.id)}>
              <Square size={15} fill="currentColor" />
            </button>
          ) : (
            <button className="tap tap-solid" aria-label="Send" disabled={!can} onPointerDown={(e) => e.preventDefault()} onClick={() => void send()}>
              <ArrowUp size={22} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function Attached({ f, onDrop, onRetry }: { f: Attachment; onDrop: () => void; onRetry: () => void }) {
  const name = f.file.name || 'Photo'
  const [broken, setBroken] = useState(false)
  return (
    <li className="relative flex-none">
      {f.url && !broken ? (
        <img src={f.url} alt={name} className="size-[72px] rounded-[14px] bg-raise-2 object-cover" onError={() => setBroken(true)} />
      ) : (
        <span className="flex h-[72px] w-[168px] items-center gap-2.5 rounded-[14px] bg-raise-2 pr-9 pl-3.5 text-[0.875rem] leading-tight">
          <FileText size={18} className="flex-none text-smoke" aria-hidden />
          <span className="line-clamp-2 min-w-0 break-all">{name}</span>
        </span>
      )}
      {!f.id && !f.error && (
        <span className="absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-black/50" role="progressbar" aria-label={`Sending ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f.done * 100)}>
          <span className="block h-full origin-left rounded-full bg-white transition-transform duration-150" style={{ transform: `scaleX(${Math.max(0.04, f.done)})` }} />
        </span>
      )}
      {f.error && (
        <button className="absolute inset-0 grid place-items-center rounded-[14px] bg-black/60 text-white" aria-label={`Send ${name} again`} onClick={onRetry}>
          <RotateCw size={20} />
        </button>
      )}
      <button className="absolute -top-2.5 -right-2.5 grid size-11 place-items-center" aria-label={`Remove ${name}`} onClick={onDrop}>
        <span className="grid size-6 place-items-center rounded-full bg-chalk text-panel">
          <X size={14} strokeWidth={2.6} />
        </span>
      </button>
    </li>
  )
}
