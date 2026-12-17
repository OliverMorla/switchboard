import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, Check, Copy, Download, ExternalLink, FileText, KeyRound, MonitorUp, Paperclip, Send, Smartphone, Trash2, X } from 'lucide-react'
import type { DropItem, DropKeyInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { openLink } from '@/lib/browser'
import { dropLabel, isImage, isLink, markDropsSeen, openSendTo, sizeText } from '@/lib/drops'
import { SendsList } from '@/components/SendTo'
import { ago } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'

const when = (t: number): string => (ago(t) === 'now' ? 'just now' : `${ago(t)} ago`)
const close = (): void => useStore.setState({ dropsOpen: false })

/** The Inbox: text, links, photos and files sent between your devices. Kept 30 days on the hub. */
export function InboxDialog() {
  const open = useStore((s) => s.dropsOpen)
  return <AnimatePresence>{open && <Dialog />}</AnimatePresence>
}

function Dialog() {
  const items = useStore((s) => s.drops)
  const [view, setView] = useState<'list' | 'shortcut'>('list')
  useEffect(() => {
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && close())
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // What arrives while it's open is seen.
  useEffect(() => markDropsSeen(), [items])

  return (
    <motion.div
      className="fixed inset-0 z-40 flex items-start justify-center bg-[var(--sb-overlay)] p-4 pt-[8vh] phone:p-0"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-title"
        className="flex max-h-[84vh] w-full max-w-[640px] flex-col rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] phone:h-full phone:max-h-none phone:rounded-none phone:pt-[env(safe-area-inset-top)]"
        initial={{ opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.1 } }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      >
        <header className="flex flex-none items-start gap-3 pt-5 pr-3 pb-3 pl-6">
          {view === 'shortcut' && (
            <button className="icon-btn -ml-3" aria-label="Back to the Inbox" onClick={() => setView('list')}>
              <ArrowLeft size={16} />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h2 id="inbox-title" className="text-[1.0625rem] font-semibold tracking-[-0.015em] phone:text-[1.25rem]">
              {view === 'list' ? 'Inbox' : 'Send from your iPhone’s Share menu'}
            </h2>
            <p className="mt-1 text-[0.8125rem] leading-relaxed text-fog phone:text-[0.9375rem]">
              {view === 'list' ? 'Text, links, photos and files between your devices. Everything here is on every device you use, for 30 days.' : 'A Shortcut puts “Send to Switchboard” in the Share menu of any app. Set it up once on the iPhone.'}
            </p>
          </div>
          <button autoFocus className="icon-btn" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </header>
        {view === 'list' ? <List items={items} onShortcut={() => setView('shortcut')} /> : <ShortcutSetup />}
      </motion.div>
    </motion.div>
  )
}

function List({ items, onShortcut }: { items: DropItem[] | null; onShortcut: () => void }) {
  const [clear, setClear] = useState(false)
  const canSend = useCanSend()
  return (
    <>
      <Composer />
      <div className="min-h-[140px] flex-1 overflow-y-auto px-3 pb-3" aria-live="polite">
        <SendsList />
        {!items ? (
          <p className="px-3 py-5 text-[0.875rem] text-fog" aria-busy="true">
            Looking…
          </p>
        ) : !items.length ? (
          <p className="px-3 py-5 text-[0.875rem] leading-relaxed text-fog phone:text-[1rem]">Nothing here yet. Type or paste above, add files, or share to Switchboard from your phone, and it shows up on all your devices.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {items.map((it) => (
              <Row key={it.id} it={it} />
            ))}
          </ul>
        )}
      </div>
      <footer className="flex flex-none flex-wrap items-center gap-2 border-t border-rail px-6 py-3.5 phone:pb-[calc(14px+env(safe-area-inset-bottom))]">
        {clear ? (
          <>
            <p className="min-w-[180px] flex-1 text-[0.8125rem] text-fog">Remove all {items?.length} from every device?</p>
            <button className="btn btn-ghost !h-9" onClick={() => setClear(false)}>
              Cancel
            </button>
            <button className="btn btn-danger !h-9" onClick={() => (hub.dropRemove((items ?? []).map((x) => x.id)), setClear(false))}>
              Remove all
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-ghost !h-9 -ml-3" onClick={onShortcut}>
              <Smartphone size={14} aria-hidden /> Send from iPhone’s Share menu…
            </button>
            {canSend && (
              <button className="btn btn-ghost !h-9" onClick={() => openSendTo()}>
                <MonitorUp size={14} aria-hidden /> Send to another device…
              </button>
            )}
            <span className="flex-1" />
            {!!items?.length && (
              <button className="btn btn-ghost !h-9" onClick={() => setClear(true)}>
                Clear…
              </button>
            )}
          </>
        )}
      </footer>
    </>
  )
}

/** Type or paste, or add files: it goes to every device. Pasted or dropped files go as files. */
function Composer() {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const pick = useRef<HTMLInputElement>(null)
  const sendText = async (): Promise<void> => {
    const t = text.trim()
    if (!t) return
    setBusy('Sending…')
    const r = await hub.dropText(t)
    setBusy(null)
    if (r) setText('')
  }
  const sendFiles = async (files: File[]): Promise<void> => {
    for (const [i, f] of files.entries()) {
      try {
        await hub.dropFile(f, (d) => setBusy(`Sending ${files.length > 1 ? `${i + 1} of ${files.length}` : f.name || 'file'}… ${Math.round(d * 100)}%`))
      } catch (e) {
        toast((e as Error).message, 'error')
        break
      }
    }
    setBusy(null)
  }
  return (
    <div
      className="flex-none px-6 pb-4"
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        void sendFiles([...e.dataTransfer.files])
      }}
    >
      <label htmlFor="inbox-text" className="sr-only">
        Text or a link to send to your other devices
      </label>
      <textarea
        id="inbox-text"
        className="field !h-auto min-h-[76px] w-full resize-y !py-2.5 leading-[1.5] phone:!text-[1rem]"
        rows={3}
        placeholder="Type or paste text, a link or a picture…"
        value={text}
        disabled={!!busy}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const files = [...e.clipboardData.files]
          if (!files.length) return
          e.preventDefault()
          void sendFiles(files)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void sendText()
          }
        }}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input ref={pick} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => (void sendFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
        <button className="btn !h-9 phone:!h-11" disabled={!!busy} onClick={() => pick.current?.click()}>
          <Paperclip size={14} aria-hidden /> Add photos or files
        </button>
        <span className="min-w-0 flex-1 truncate text-[0.78125rem] text-fog" role="status">
          {busy ?? ''}
        </span>
        <button className="btn btn-primary !h-9 !px-4 phone:!h-11" disabled={!text.trim() || !!busy} onClick={() => void sendText()}>
          <Send size={14} aria-hidden /> Send
        </button>
      </div>
    </div>
  )
}

/** Sending to your other devices: the computer's owner, on a hub that can (API 17). */
const useCanSend = (): boolean => useStore((s) => !!s.me?.admin && (s.hub?.api ?? 1) >= 17)

function Row({ it }: { it: DropItem }) {
  const canSend = useCanSend()
  const [copied, setCopied] = useState(false)
  const [more, setMore] = useState(false)
  const copy = (): void =>
    void navigator.clipboard
      ?.writeText(it.text ?? '')
      .then(() => (setCopied(true), setTimeout(() => setCopied(false), 1400)))
      .catch(() => toast('Couldn’t copy it', 'error'))
  const long = (it.text?.length ?? 0) > 280 || (it.text?.split('\n').length ?? 0) > 5
  return (
    <li className="group flex gap-3 rounded-[12px] px-3 py-3 hover:bg-raise">
      <div className="min-w-0 flex-1">
        {it.kind === 'text' ? (
          <>
            <p className={`text-[0.875rem] leading-[1.55] break-words whitespace-pre-wrap text-chalk phone:text-[1rem] ${long && !more ? 'line-clamp-5' : ''}`}>{it.text}</p>
            {long && (
              <button className="mt-1 text-[0.78125rem] text-fog underline-offset-2 hover:text-chalk hover:underline" aria-expanded={more} onClick={() => setMore(!more)}>
                {more ? 'Show less' : 'Show all'}
              </button>
            )}
          </>
        ) : isImage(it) ? (
          <a href={hub.dropUrl(it)} target="_blank" rel="noreferrer" className="block w-fit" aria-label={`Open ${it.name}`}>
            <img src={hub.dropUrl(it)} alt={it.name} loading="lazy" className="max-h-[200px] max-w-full rounded-[10px] object-contain shadow-[0_0_0_1px_var(--color-rail-2)]" />
          </a>
        ) : (
          <span className="flex min-w-0 items-center gap-2 text-[0.875rem] text-chalk phone:text-[1rem]">
            <FileText size={16} className="flex-none text-fog" aria-hidden />
            <span className="truncate">{it.name}</span>
          </span>
        )}
        <p className="mt-1 text-[0.75rem] text-fog phone:text-[0.875rem]">
          {it.kind === 'file' && `${isImage(it) ? `${it.name} · ` : ''}${sizeText(it.size)} · `}from {it.from}, {when(it.at)}
        </p>
      </div>
      <div className="flex flex-none items-start gap-0.5">
        {isLink(it) ? (
          <button className="icon-btn" aria-label="Open the link" title="Open" onClick={() => openLink(it.text!)}>
            <ExternalLink size={15} />
          </button>
        ) : it.kind === 'text' ? (
          <button className="icon-btn" aria-label={copied ? 'Copied' : 'Copy the text'} title="Copy" onClick={copy}>
            {copied ? <Check size={15} className="text-success" /> : <Copy size={15} />}
          </button>
        ) : (
          <a className="icon-btn" href={hub.dropUrl(it, true)} download={it.name} aria-label={`Save ${it.name}`} title="Save">
            <Download size={15} />
          </a>
        )}
        {isLink(it) && (
          <button className="icon-btn" aria-label={copied ? 'Copied' : 'Copy the link'} title="Copy" onClick={copy}>
            {copied ? <Check size={15} className="text-success" /> : <Copy size={15} />}
          </button>
        )}
        {canSend && it.kind === 'file' && (
          <button className="icon-btn" aria-label={`Send ${it.name} to another device`} title="Send to another device" onClick={() => openSendTo({ dropIds: [it.id] })}>
            <MonitorUp size={15} />
          </button>
        )}
        <button className="icon-btn" aria-label={`Remove ${dropLabel(it)}`} title="Remove" onClick={() => hub.dropRemove([it.id])}>
          <Trash2 size={15} />
        </button>
      </div>
    </li>
  )
}

/** Steps for an iPhone Shortcut that posts to this hub with a drop key, which only adds to the Inbox. */
function ShortcutSetup() {
  const remoteUrl = useStore((s) => s.hub?.remote?.url)
  const local = useStore((s) => s.hub?.local)
  const [keys, setKeys] = useState<DropKeyInfo[] | null>(null)
  const [made, setMade] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => void hub.dropKeys().then((r) => setKeys(r?.keys ?? [])), [])
  // The phone reaches the hub at its tailnet address; on the computer itself, at 127.0.0.1, which the phone can't.
  const base = local ? (remoteUrl ? remoteUrl.replace(/\/+$/, '') : null) : hub.dropEndpoint().replace(/\/drop$/, '')
  const endpoint = base ? `${base}/drop` : null
  const make = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.dropKeyCreate('iPhone Shortcut')
    setBusy(false)
    if (r) {
      setKeys(r.keys)
      setMade(r.created?.key ?? null)
    }
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 text-[0.875rem] leading-[1.6] text-fog phone:text-[1rem]">
      {!endpoint ? (
        <p className="rounded-[12px] bg-raise px-4 py-3">Turn on “Reachable on tailnet” in Settings → Devices first: the iPhone sends to this computer over Tailscale.</p>
      ) : (
        <>
          <ol className="flex list-decimal flex-col gap-3 pl-5 marker:text-smoke">
            <li>
              <span className="text-chalk">Make a key.</span> It can only add to your Inbox, and you can remove it here any time.
              <div className="mt-2">
                {made ? (
                  <Copyable label="Key" value={made} note="Shown once. Copy it now, into the Shortcut." />
                ) : (
                  <button className="btn btn-primary !h-9 phone:!h-11" disabled={busy} onClick={() => void make()}>
                    <KeyRound size={14} aria-hidden /> {busy ? 'Making a key…' : 'Make a key'}
                  </button>
                )}
              </div>
            </li>
            <li>
              In <span className="text-chalk">Shortcuts</span>, tap +, name it <span className="text-chalk">Send to Switchboard</span>. In its details (ⓘ) turn on <span className="text-chalk">Show in Share Sheet</span>.
            </li>
            <li>
              Add <span className="text-chalk">Get Contents of URL</span>:
              <ul className="mt-1.5 flex list-disc flex-col gap-1.5 pl-5">
                <li>
                  URL: <Copyable label="Address" value={endpoint} inline />
                </li>
                <li>
                  Method <span className="text-chalk">POST</span>; Headers: <span className="text-chalk">Authorization</span> = <span className="text-chalk">Bearer</span>, a space, then the key.
                </li>
                <li>
                  Request Body: <span className="text-chalk">File</span>, then choose <span className="text-chalk">Shortcut Input</span>.
                </li>
              </ul>
            </li>
            <li>Optional: add Show Notification, “Sent to Switchboard”. Then share a photo, a file, a link or some text to it.</li>
          </ol>
          <p className="mt-4 text-[0.8125rem] text-fog phone:text-[0.875rem]">Tailscale needs to be on on the iPhone. Android phones don’t need this: share to Switchboard and choose Save to Inbox.</p>
        </>
      )}
      {!!keys?.length && (
        <section className="mt-6" aria-labelledby="keys-h">
          <h3 id="keys-h" className="text-[0.8125rem] font-medium text-chalk">
            Keys
          </h3>
          <ul className="mt-1">
            {keys.map((k) => (
              <li key={k.id} className="flex min-h-[44px] items-center gap-3">
                <span className="min-w-0 flex-1">
                  {k.label}, made {when(k.createdAt)}
                  {k.usedAt ? `, last used ${when(k.usedAt)}` : ', not used yet'}
                </span>
                <button className="btn btn-ghost !h-8" onClick={() => void hub.dropKeyRemove(k.id).then((r) => r && (setKeys(r.keys), made && setMade(null)))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function Copyable({ label, value, note, inline }: { label: string; value: string; note?: string; inline?: boolean }) {
  const [done, setDone] = useState(false)
  const copy = (): void =>
    void navigator.clipboard
      ?.writeText(value)
      .then(() => (setDone(true), setTimeout(() => setDone(false), 1400)))
      .catch(() => toast(`Couldn’t copy the ${label.toLowerCase()}`, 'error'))
  return (
    <span className={inline ? 'inline-flex max-w-full items-center gap-1 align-middle' : 'flex flex-col gap-1'}>
      <span className="flex min-w-0 items-center gap-1 rounded-[8px] bg-raise py-1 pr-1 pl-2.5">
        <code className="min-w-0 truncate font-[family-name:var(--font-term)] text-[0.78125rem] text-chalk">{value}</code>
        <button className="icon-btn flex-none" aria-label={done ? 'Copied' : `Copy the ${label.toLowerCase()}`} onClick={copy}>
          {done ? <Check size={14} className="text-success" /> : <Copy size={14} />}
        </button>
      </span>
      {note && <span className="text-[0.78125rem] text-flame">{note}</span>}
    </span>
  )
}
