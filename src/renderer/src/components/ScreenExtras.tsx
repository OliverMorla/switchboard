import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ClipboardCopy, Download, FileUp, ShieldAlert, TriangleAlert, X } from 'lucide-react'
import type { ClipFile } from '@shared/protocol'
import { hub } from '@/lib/client'
import { desktop } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'

const ease = [0.23, 1, 0.32, 1] as const

const size = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`

// ── Lock screens and admin prompts ──────────────────────────────────────────

/**
 * Windows shows lock screens, the sign-in screen and admin (UAC) prompts on a secure desktop that
 * screen capture can't see. While one is up, Switchboard Host's own page shows it instead, over
 * the stream; it goes away by itself when the prompt is answered.
 */
export function SecureOverlay({ url, host }: { url?: string; host: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  return (
    <motion.div className="absolute inset-0 z-[8] bg-black" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease }}>
      {url ? (
        <iframe
          ref={frame}
          src={url}
          title={`${host}’s lock screen or admin prompt`}
          // Below the toolbar: its pill sits where the page's own bar would.
          className="absolute inset-x-0 top-[calc(env(safe-area-inset-top)+56px)] h-[calc(100%-56px-env(safe-area-inset-top))] w-full border-0"
          allow="fullscreen"
          onLoad={() => frame.current?.focus()}
        />
      ) : (
        <div className="grid h-full place-items-center p-8 text-center">
          <div className="max-w-[360px]">
            <ShieldAlert size={28} className="mx-auto mb-4 text-flame" aria-hidden />
            <p className="text-[15px] text-chalk">{host} is showing a lock screen or an admin prompt</p>
            <p className="mt-2 text-[13px] text-fog">The stream can’t show those. Turn on Sign-in screen access in Settings → Devices on {host} to answer them from here.</p>
          </div>
        </div>
      )}
    </motion.div>
  )
}

// ── Clipboard ───────────────────────────────────────────────────────────────

/** Reads this device's clipboard (the browser may ask first) and pastes it on the computer. */
export async function pasteHere(): Promise<void> {
  try {
    const text = await navigator.clipboard.readText()
    if (!text) return void toast('Your clipboard has no text to paste.')
    if (text.length > 1_000_000) return void toast('That’s too much text to paste at once.')
    hub.screenClip(text, true)
  } catch {
    toast('This browser didn’t allow reading the clipboard. Allow it for this site, or type with the keyboard.', 'error')
  }
}

/**
 * What was just copied on the computer. Text goes straight onto this device's clipboard when the
 * browser allows it (otherwise there's a Copy button, which always works); files get download links.
 */
export function ClipTray({ clip, host }: { clip?: { text?: string; files?: ClipFile[]; at: number }; host: string }) {
  const [shown, setShown] = useState<{ text?: string; files?: ClipFile[]; at: number; copied: boolean } | null>(null)

  useEffect(() => {
    if (!clip) return
    if (clip.text) {
      const text = clip.text
      void navigator.clipboard
        ?.writeText(text)
        .then(() => setShown({ ...clip, copied: true }))
        .catch(() => setShown({ ...clip, copied: false }))
    } else if (clip.files?.length) setShown({ ...clip, copied: false })
  }, [clip])

  // A note that the text arrived folds away by itself; a Copy button or file links wait for you.
  useEffect(() => {
    if (!shown?.copied) return
    const t = setTimeout(() => setShown(null), 3000)
    return () => clearTimeout(t)
  }, [shown])

  const copy = (): void => {
    if (!shown?.text) return
    void navigator.clipboard.writeText(shown.text).then(
      () => setShown({ ...shown, copied: true }),
      () => toast('Couldn’t copy here.', 'error')
    )
  }

  return (
    <AnimatePresence>
      {shown && (
        <motion.div
          key={shown.at}
          className="glass-sheet pointer-events-auto flex max-w-[min(520px,calc(100vw-32px))] items-start gap-3 rounded-[14px] px-4 py-3 text-[13px]"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8, transition: { duration: 0.14 } }}
          transition={{ duration: 0.2, ease }}
          role="status"
        >
          {shown.text ? (
            <>
              {shown.copied ? <Check size={16} className="mt-0.5 flex-none text-success" aria-hidden /> : <ClipboardCopy size={16} className="mt-0.5 flex-none" aria-hidden />}
              <div className="min-w-0 flex-1">
                <div className="font-medium">{shown.copied ? `Copied from ${host}` : `Copied on ${host}`}</div>
                <div className="mono truncate text-[12px] text-neutral-300">{shown.text.slice(0, 200)}</div>
              </div>
              {!shown.copied && (
                <button className="btn !h-8 flex-none" onClick={copy}>
                  Copy here
                </button>
              )}
            </>
          ) : (
            <>
              <Download size={16} className="mt-0.5 flex-none" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  Copied on {host}: {shown.files!.length === 1 ? '1 file' : `${shown.files!.length} files`}
                </div>
                <ul className="mt-1 space-y-1">
                  {shown.files!.slice(0, 5).map((f) => (
                    <li key={f.url} className="flex items-center gap-2">
                      <a className="min-w-0 truncate text-white underline decoration-neutral-400 underline-offset-2 hover:decoration-white" href={hub.clipUrl(f.url)} download={f.name} target="_blank" rel="noreferrer">
                        {f.name}
                      </a>
                      <span className="flex-none text-[12px] text-neutral-300">{size(f.size)}</span>
                    </li>
                  ))}
                  {shown.files!.length > 5 && <li className="text-[12px] text-neutral-300">and {shown.files!.length - 5} more</li>}
                </ul>
                <div className="mt-1 text-[12px] text-neutral-300">Links work for 10 minutes.</div>
              </div>
            </>
          )}
          {!shown.copied && (
            <button className="glass-btn !h-8 !w-8 flex-none" aria-label="Dismiss" onClick={() => setShown(null)}>
              <X size={14} />
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

// ── Sending files ───────────────────────────────────────────────────────────

type DropProps = Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>

interface Transfer {
  id: number
  name: string
  done: number
  state: 'sending' | 'sent' | 'failed'
  note?: string
}

/** Sends files to the computer one at a time, with progress; drop them on the screen or pick them. */
export function useFileSend(host: string): {
  transfers: Transfer[]
  sendFiles: (files: FileList | File[]) => void
  dismiss: (id: number) => void
  dragging: boolean
  dropProps: DropProps
} {
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [dragging, setDragging] = useState(false)
  const queue = useRef(Promise.resolve())
  const seq = useRef(0)

  const update = (id: number, t: Partial<Transfer>): void => setTransfers((all) => all.map((x) => (x.id === id ? { ...x, ...t } : x)))
  const dismiss = useCallback((id: number) => setTransfers((all) => all.filter((x) => x.id !== id)), [])

  const sendFiles = useCallback(
    (files: FileList | File[]) => {
      for (const file of Array.from(files)) {
        const id = ++seq.current
        setTransfers((all) => [...all.slice(-3), { id, name: file.name, done: 0, state: 'sending' }])
        queue.current = queue.current.then(() =>
          hub.screenUpload(file, (done) => update(id, { done })).then(
            (saved) => {
              update(id, { state: 'sent', done: 1, name: saved, note: `Saved in Downloads\\Switchboard on ${host}` })
              setTimeout(() => dismiss(id), 5000)
            },
            (e: Error) => update(id, { state: 'failed', note: e.message })
          )
        )
      }
    },
    [host, dismiss]
  )

  const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files')
  const dropProps: DropProps = {
    onDragEnter: (e) => hasFiles(e) && (e.preventDefault(), setDragging(true)),
    onDragOver: (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e) => {
      if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
    },
    onDrop: (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDragging(false)
      sendFiles(e.dataTransfer.files)
    }
  }
  return { transfers, sendFiles, dismiss, dragging, dropProps }
}

export function TransferTray({ transfers, dismiss }: { transfers: Transfer[]; dismiss: (id: number) => void }) {
  return (
    <AnimatePresence>
      {transfers.map((t) => (
        <motion.div
          key={t.id}
          layout
          className="glass-sheet pointer-events-auto flex w-[min(420px,calc(100vw-32px))] items-center gap-3 rounded-[14px] px-4 py-3 text-[13px]"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: { duration: 0.14 } }}
          transition={{ duration: 0.2, ease }}
          role={t.state === 'failed' ? 'alert' : 'status'}
        >
          {t.state === 'sent' ? (
            <Check size={16} className="flex-none text-success" aria-hidden />
          ) : t.state === 'failed' ? (
            <TriangleAlert size={16} className="flex-none text-red-400" aria-hidden />
          ) : (
            <FileUp size={16} className="flex-none" aria-hidden />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">
              {t.state === 'sending' ? `Sending ${t.name}` : t.state === 'sent' ? `Sent ${t.name}` : `Couldn’t send ${t.name}`}
            </div>
            {t.state === 'sending' ? (
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/15" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(t.done * 100)} aria-label={`Sending ${t.name}`}>
                <div className="h-full rounded-full bg-[var(--color-flame)] transition-[width] duration-200" style={{ width: `${Math.max(2, t.done * 100)}%` }} />
              </div>
            ) : (
              t.note && <div className="truncate text-[12px] text-neutral-300">{t.note}</div>
            )}
          </div>
          {t.state !== 'sending' && (
            <button className="glass-btn !h-8 !w-8 flex-none" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <X size={14} />
            </button>
          )}
        </motion.div>
      ))}
    </AnimatePresence>
  )
}

/** Shown while files are dragged over the screen. */
export function DropHint({ host }: { host: string }) {
  return (
    <motion.div
      className="pointer-events-none absolute inset-3 z-[9] grid place-items-center rounded-[20px] border-2 border-dashed border-white/50 bg-black/55"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14 }}
    >
      <div className="glass flex items-center gap-2.5 rounded-full px-5 py-3 text-[14px] font-medium">
        <FileUp size={17} aria-hidden /> Drop to send to {host}
      </div>
    </motion.div>
  )
}

// ── When the computer is unreachable ────────────────────────────────────────

/**
 * Can't reach the computer for a while: if it has Switchboard Host, it may be sitting at its
 * sign-in screen after a restart. Its page address is remembered from the last connection,
 * because the hub that knows it is the thing that's down.
 */
export function SigninHint() {
  const conn = useStore((s) => s.conn)
  const hasHub = useStore((s) => s.hub !== null)
  const knownUrl = useStore((s) => s.hub?.signin)
  const knownName = useStore((s) => s.hub?.hostname ?? '')
  const key = `sb.signin:${hub.httpBase}`
  const [show, setShow] = useState(false)

  useEffect(() => {
    if (!hasHub || conn !== 'open') return
    if (knownUrl) localStorage.setItem(key, JSON.stringify({ url: knownUrl, name: knownName }))
    else localStorage.removeItem(key)
  }, [hasHub, knownUrl, knownName, conn, key])

  useEffect(() => {
    if (conn !== 'offline') return setShow(false)
    const t = setTimeout(() => setShow(true), 4000)
    return () => clearTimeout(t)
  }, [conn])

  let saved: { url: string; name: string } | null = null
  try {
    saved = JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    saved = null
  }
  if (!show || !saved?.url) return null
  const url = `${saved.url}?hub=${encodeURIComponent(location.protocol.startsWith('http') ? `${location.origin}/` : '')}`
  return (
    <div className="pointer-events-none fixed right-[var(--panel-w)] left-0 bottom-[calc(env(safe-area-inset-bottom)+16px)] z-[60] flex justify-center px-4">
      <div className="pointer-events-auto flex max-w-[520px] flex-wrap items-center gap-3 rounded-[14px] bg-raise px-4 py-3 text-[13px] shadow-[inset_0_0_0_1px_var(--color-rail-2),0_8px_24px_rgb(0_0_0/0.25)]" role="status">
        <span className="min-w-0 flex-1 text-chalk">
          Can’t reach {saved.name}. If it restarted, it may be waiting at its sign-in screen.
        </span>
        <a className="btn btn-primary flex-none" href={url} target={desktop ? '_blank' : undefined} rel="noreferrer">
          Open the sign-in screen
        </a>
      </div>
    </div>
  )
}
