import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Laptop, Monitor, Paperclip, RotateCw, Server, Smartphone, X } from 'lucide-react'
import type { MachineInfo, SendJob } from '@shared/protocol'
import { hub } from '@/lib/client'
import { sizeText } from '@/lib/drops'
import { sendTargets, sendJobText, type SendTargetInfo } from '@/lib/sends'
import { toast, useStore } from '@/lib/store'

const close = (): void => useStore.setState({ sendTo: null })

const osIcon = (os: string) => (/ios|android/i.test(os) ? Smartphone : /mac/i.test(os) ? Monitor : /linux/i.test(os) ? Server : Laptop)

/**
 * Send files to another of your devices: one with Switchboard gets them in its Inbox; a phone (or
 * anything else on your tailnet without it) gets them with Taildrop. Progress shows in the list
 * under Machines and in the Inbox.
 */
export function SendToDialog() {
  const req = useStore((s) => s.sendTo)
  return <AnimatePresence>{req && <Dialog key="send" files={req.files} dropIds={req.dropIds} to={req.to} />}</AnimatePresence>
}

function Dialog({ files: given, dropIds, to }: { files?: File[]; dropIds?: string[]; to?: string }) {
  const [machines, setMachines] = useState<MachineInfo[] | null>(null)
  const [error, setError] = useState<string>()
  const [files, setFiles] = useState<File[]>(given ?? [])
  const [busy, setBusy] = useState<string | null>(null)
  const pick = useRef<HTMLInputElement>(null)
  const nothing = !files.length && !dropIds?.length

  useEffect(() => {
    void hub.machines().then((r) => {
      setMachines(r?.machines ?? [])
      setError(r?.error)
    })
    const key = (e: KeyboardEvent): void => void (e.key === 'Escape' && close())
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const targets = machines ? sendTargets(machines) : null

  const send = async (t: SendTargetInfo): Promise<void> => {
    if (nothing || busy) return
    try {
      if (dropIds?.length) {
        setBusy('Starting…')
        await hub.sendDrops(t.name, dropIds)
      }
      for (const [i, f] of files.entries()) {
        await hub.sendFile(t.name, f, (d) => setBusy(`Getting ${files.length > 1 ? `${i + 1} of ${files.length}` : f.name} ready… ${Math.round(d * 100)}%`))
      }
      toast(`Sending to ${t.name}`, 'info')
      close()
    } catch (e) {
      setBusy(null)
      toast((e as Error).message, 'error')
    }
  }

  // Chosen already (a machine's Send button): go as soon as there are files.
  const auto = useRef(false)
  useEffect(() => {
    if (!to || auto.current || nothing || !targets) return
    const t = targets.find((x) => x.name.toLowerCase() === to.toLowerCase())
    if (t?.online) {
      auto.current = true
      void send(t)
    }
  })

  const what = dropIds?.length ? `${dropIds.length === 1 ? 'This file' : `${dropIds.length} files`} from the Inbox` : files.length ? (files.length === 1 ? `${files[0]!.name}, ${sizeText(files[0]!.size)}` : `${files.length} files, ${sizeText(files.reduce((n, f) => n + f.size, 0))}`) : 'Choose what to send first.'

  return (
    <motion.div
      className="fixed inset-0 z-40 flex items-start justify-center bg-[var(--sb-overlay)] p-4 pt-[10vh] phone:p-0"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sendto-title"
        className="flex max-h-[80vh] w-full max-w-[480px] flex-col rounded-[16px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] phone:h-full phone:max-h-none phone:rounded-none phone:pt-[env(safe-area-inset-top)]"
        initial={{ opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.1 } }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      >
        <header className="flex flex-none items-start gap-3 pt-5 pr-3 pb-3 pl-6">
          <div className="min-w-0 flex-1">
            <h2 id="sendto-title" className="text-[1.0625rem] font-semibold tracking-[-0.015em] text-balance phone:text-[1.25rem]">
              {to ? `Send to ${to}` : 'Send to another device'}
            </h2>
            <p className="mt-1 truncate text-[0.8125rem] text-fog phone:text-[0.9375rem]">{what}</p>
          </div>
          <button autoFocus className="icon-btn" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <input ref={pick} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => (setFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
        {!dropIds?.length && (
          <div className="flex-none px-6 pb-3">
            <button className="btn !h-9 phone:!h-11" disabled={!!busy} onClick={() => pick.current?.click()}>
              <Paperclip size={14} aria-hidden /> {files.length ? 'Choose other files' : 'Choose files'}
            </button>
          </div>
        )}
        <div className="min-h-[120px] flex-1 overflow-y-auto px-3 pb-4">
          {!targets ? (
            <p className="px-3 py-4 text-[0.875rem] text-fog" aria-busy="true">
              Looking on your tailnet…
            </p>
          ) : !targets.length ? (
            <p className="px-3 py-4 text-[0.875rem] leading-relaxed text-fog">{error ?? 'None of your other devices can take files. Install Switchboard on them, or turn on Send Files (Taildrop) in the Tailscale admin console.'}</p>
          ) : (
            <ul className="flex flex-col gap-0.5" aria-label="Your devices">
              {targets.map((t) => {
                const Icon = osIcon(t.os)
                const off = !t.online || nothing || !!busy
                return (
                  <li key={t.name}>
                    <button
                      className="flex min-h-[52px] w-full items-center gap-3 rounded-[10px] px-3 text-left transition-colors hover:bg-raise disabled:cursor-default disabled:hover:bg-transparent"
                      disabled={off}
                      onClick={() => void send(t)}
                    >
                      <Icon size={17} className={t.online ? 'text-fog' : 'text-smoke'} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-[0.875rem] ${t.online ? 'text-chalk' : 'text-fog'}`}>{t.name}</span>
                        <span className="block truncate text-[0.75rem] text-fog">{t.online ? t.lands : 'Offline'}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <p className="flex-none border-t border-rail px-6 py-3 text-[0.78125rem] text-fog phone:pb-[calc(12px+env(safe-area-inset-bottom))]" role="status">
          {busy ?? 'Only your own devices, over Tailscale. Big files pick up where they stopped if the connection drops.'}
        </p>
      </motion.div>
    </motion.div>
  )
}

/** Files on their way, with Cancel, Resume and Dismiss. `compact` for the sidebar. */
export function SendsList({ compact }: { compact?: boolean }) {
  const jobs = useStore((s) => s.sends)
  // The sidebar shows what's going or needs a look; the Inbox keeps the whole list.
  const shown = compact ? jobs.filter((j) => j.state !== 'sent').slice(0, 3) : jobs
  if (!shown.length) return null
  const list = (
    <ul className={`flex flex-col gap-1 ${compact ? 'px-3 pb-2' : ''}`} aria-label="Files being sent" aria-live="polite">
      {shown.slice(0, compact ? 3 : 6).map((j) => (
        <JobRow key={j.id} j={j} compact={compact} />
      ))}
    </ul>
  )
  if (compact) return list
  const finished = jobs.filter((j) => j.state === 'sent' || j.state === 'cancelled')
  return (
    <section className="mb-2 rounded-[12px] bg-raise px-3 py-2.5" aria-labelledby="sends-h">
      <div className="mb-1.5 flex items-center">
        <h3 id="sends-h" className="flex-1 text-[0.78125rem] font-medium text-fog">
          Sent to your devices
        </h3>
        {!!finished.length && (
          <button className="text-[0.75rem] text-fog hover:text-chalk" onClick={() => finished.forEach((j) => hub.sendDismiss(j.id))}>
            Clear finished
          </button>
        )}
      </div>
      {list}
    </section>
  )
}

function JobRow({ j, compact }: { j: SendJob; compact?: boolean }) {
  const active = j.state === 'checking' || j.state === 'sending' || j.state === 'retrying'
  const pct = j.size ? Math.min(100, Math.round((j.done / j.size) * 100)) : j.state === 'sent' ? 100 : 0
  // Taildrop says little while it sends: a bar that doesn't move would say it's stuck.
  const known = j.via === 'switchboard' || j.done > 0 || !active
  return (
    <li className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <p className={`truncate ${compact ? 'text-[0.75rem]' : 'text-[0.8125rem]'} text-chalk`} title={`${j.name} to ${j.to}`}>
          {j.name} <span className="text-fog">to {j.to}</span>
        </p>
        {active && (
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-raise-2" role="progressbar" aria-label={`Sending ${j.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={known ? pct : undefined}>
            <div className={`h-full rounded-full ${j.state === 'retrying' ? 'bg-flame' : 'bg-chalk'} ${known ? '' : 'w-1/3 motion-safe:animate-pulse'}`} style={known ? { width: `${pct}%` } : undefined} />
          </div>
        )}
        <p className={`mt-0.5 truncate text-[0.71875rem] ${j.state === 'failed' ? 'text-danger' : 'text-fog'}`} title={j.error ?? j.why}>
          {sendJobText(j)}
        </p>
      </div>
      {active ? (
        <button className="btn btn-ghost !h-7 !px-2 text-[0.75rem]" onClick={() => hub.sendCancel(j.id)}>
          Cancel
        </button>
      ) : (
        <>
          {(j.state === 'failed' || j.state === 'cancelled') && (
            <button className="icon-btn !h-7 !w-7" aria-label={`Resume sending ${j.name}`} title="Resume" onClick={() => hub.sendResume(j.id)}>
              <RotateCw size={13} />
            </button>
          )}
          <button className="icon-btn !h-7 !w-7" aria-label={`Dismiss ${j.name}`} title="Dismiss" onClick={() => hub.sendDismiss(j.id)}>
            <X size={13} />
          </button>
        </>
      )}
    </li>
  )
}
