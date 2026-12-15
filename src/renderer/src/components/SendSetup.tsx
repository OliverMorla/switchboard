import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'motion/react'
import { Check, LoaderCircle, X } from 'lucide-react'
import type { SetupReport, SetupSummary } from '@shared/protocol'
import { hub } from '@/lib/client'
import { toast } from '@/lib/store'
import { Switch } from '@/components/ui'
import { OtherPin } from '@/components/Power'

const ease = [0.23, 1, 0.32, 1] as const
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const shortPlugin = (id: string): string => id.split('@')[0]!

type Phase = { s: 'ready' } | { s: 'sending'; text: string } | { s: 'done'; report: SetupReport; error?: string } | { s: 'failed'; error: string }

/**
 * "Send my setup to…": this machine's agent skills, Claude Code plugins and MCP servers, installed
 * on another paired machine. It adds and updates; nothing there is deleted.
 */
export function SendSetup({ name, url, token, onClose }: { name: string; url: string; token: string; onClose: () => void }) {
  const [keys, setKeys] = useState(false)
  const [summary, setSummary] = useState<SetupSummary | null>(null)
  const [phase, setPhase] = useState<Phase>({ s: 'ready' })
  const [wantsPin, setWantsPin] = useState<string | null>(null)
  const [pin, setPin] = useState('')

  useEffect(() => {
    let live = true
    setSummary(null)
    void hub.setupPreview(keys).then((r) => live && r?.summary && setSummary(r.summary))
    return () => {
      live = false
    }
  }, [keys])

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])

  const send = async (): Promise<void> => {
    setPhase({ s: 'sending', text: 'Starting…' })
    const r = await hub.sendSetup(url, token, keys, (text) => setPhase({ s: 'sending', text }), pin || undefined)
    setPin('')
    if (!r) return setPhase({ s: 'failed', error: 'No answer from this computer.' })
    if (r.needsPin) {
      setPhase({ s: 'ready' })
      return setWantsPin(r.error ?? 'It needs your PIN.')
    }
    setWantsPin(null)
    if (r.report) {
      setPhase({ s: 'done', report: r.report, error: r.error })
      toast(`Your setup is on ${name}.`)
    } else {
      setPhase({ s: 'failed', error: r.error ?? 'That didn’t work.' })
      toast(`Couldn’t send your setup to ${name}: ${r.error ?? 'that didn’t work.'}`, 'error')
    }
  }

  const withKey = summary?.mcp.filter((m) => m.keyLeftOut).length ?? 0
  const sending = phase.s === 'sending'

  return createPortal(
    <>
      <motion.div className="fixed inset-0 z-40 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
      <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="send-setup-title"
          className="pointer-events-auto flex max-h-[min(680px,calc(100vh-32px))] w-full max-w-[520px] flex-col overflow-hidden rounded-[14px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)]"
          initial={{ opacity: 0, scale: 0.97, y: 6 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.2, ease }}
        >
          <header className="flex items-start gap-2 px-6 pt-5 pb-2">
            <div className="min-w-0 flex-1">
              <h2 id="send-setup-title" className="text-[1rem] font-semibold tracking-[-0.015em] text-balance">
                Send your setup to {name}
              </h2>
              <p className="mt-1 text-[0.8125rem] leading-relaxed text-fog">Skills, plugins and MCP servers. It adds what {name} is missing and updates older copies. Nothing there is deleted.</p>
            </div>
            <button className="icon-btn" aria-label="Close" onClick={onClose}>
              <X size={16} />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3">
            {phase.s === 'done' ? (
              <Result name={name} report={phase.report} error={phase.error} />
            ) : (
              <>
                {!summary ? (
                  <p className="flex items-center gap-2 py-6 text-[0.8125rem] text-smoke">
                    <LoaderCircle size={14} className="animate-spin" /> Looking at this computer’s setup…
                  </p>
                ) : (
                  <dl className="flex flex-col gap-3">
                    <Item label={plural(summary.skills, 'skill')} detail="The newest copy of each, from every place your agents read skills." />
                    <Item label={plural(summary.plugins.length, 'plugin')} detail={summary.plugins.map(shortPlugin).join(', ') || 'None'} />
                    <Item
                      label={plural(summary.mcp.length, 'MCP server')}
                      detail={summary.mcp.map((m) => `${m.name}${m.agent === 'codex' ? ' (Codex)' : ''}`).join(', ') || 'None'}
                    />
                    {summary.skipped.length > 0 && (
                      <details className="text-[0.78125rem]">
                        <summary className="cursor-pointer text-fog hover:text-chalk">{plural(summary.skipped.length, 'thing')} can’t go</summary>
                        <ul className="mt-1.5 flex flex-col gap-1 text-smoke">
                          {summary.skipped.map((s) => (
                            <li key={s.name}>
                              <span className="text-fog">{s.name}</span> {s.why}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </dl>
                )}
                <div className="mt-5 flex items-center gap-4">
                  <div className="flex-1">
                    <div id="send-keys" className="text-[0.8125rem] text-chalk">
                      Include API keys and tokens
                    </div>
                    <div className="text-[0.71875rem] leading-snug text-smoke">
                      {keys ? 'Keys and env settings in MCP servers go too, over your tailnet.' : withKey ? `${plural(withKey, 'server')} will arrive without ${withKey === 1 ? 'its' : 'their'} keys or env settings; sign in or set them there.` : 'Off: keys stay on this computer.'}
                    </div>
                  </div>
                  <Switch on={keys} onChange={setKeys} disabled={sending} label="Include API keys and tokens" />
                </div>
                {wantsPin && !sending && <OtherPin said={wantsPin} value={pin} onChange={setPin} onEnter={() => void send()} />}
                {phase.s === 'failed' && (
                  <p role="alert" className="mt-4 text-[0.78125rem] text-danger">
                    {phase.error}
                  </p>
                )}
              </>
            )}
          </div>

          <footer className="flex items-center gap-3 px-6 pt-2 pb-5">
            <p className="min-w-0 flex-1 truncate text-[0.75rem] text-smoke" role="status" aria-live="polite">
              {sending ? phase.text : ''}
            </p>
            {phase.s === 'done' ? (
              <button className="btn" autoFocus onClick={onClose}>
                Done
              </button>
            ) : (
              <>
                <button className="btn btn-ghost" onClick={onClose}>
                  {sending ? 'Hide' : 'Cancel'}
                </button>
                <button className="btn btn-primary" disabled={!summary || sending || (!!wantsPin && pin.length < 4)} onClick={() => void send()}>
                  {sending && <LoaderCircle size={14} className="animate-spin" />}
                  {sending ? 'Sending…' : `Send to ${name}`}
                </button>
              </>
            )}
          </footer>
        </motion.div>
      </div>
    </>,
    document.body
  )
}

function Item({ label, detail }: { label: string; detail: string }) {
  return (
    <div>
      <dt className="text-[0.8125rem] font-medium text-chalk">{label}</dt>
      <dd className="mt-0.5 line-clamp-3 text-[0.75rem] leading-snug text-smoke">{detail}</dd>
    </div>
  )
}

function Result({ name, report: r, error }: { name: string; report: SetupReport; error?: string }) {
  const rows: [string, string][] = [
    ['Skills', `${r.skills.added} added, ${r.skills.updated} updated, ${r.skills.kept} already up to date`],
    ['Plugins', [r.plugins.installed.length && `${r.plugins.installed.length} installed`, r.plugins.had.length && `${r.plugins.had.length} already there`].filter(Boolean).join(', ') || 'Nothing to install'],
    ['MCP servers', [r.mcp.added.length && `${r.mcp.added.length} added`, r.mcp.had.length && `${r.mcp.had.length} already there`].filter(Boolean).join(', ') || 'Nothing to add']
  ]
  const problems = [...r.plugins.failed.map((f) => ({ name: shortPlugin(f.id), why: f.error })), ...r.mcp.skipped]
  return (
    <div className="flex flex-col gap-4">
      <p className="flex items-center gap-2 text-[0.8125rem] text-chalk">
        <Check size={15} className="text-success" /> {name} has your setup.
      </p>
      <dl className="flex flex-col gap-2.5">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[0.78125rem] font-medium text-fog">{k}</dt>
            <dd className="text-[0.8125rem] text-chalk">{v}</dd>
          </div>
        ))}
      </dl>
      {r.signIn.length > 0 && (
        <p className="text-[0.78125rem] leading-relaxed text-fog">
          Sign in once on {name} (run <code className="mono">/mcp</code> in Claude Code) for: {r.signIn.join(', ')}.
        </p>
      )}
      {problems.length > 0 && (
        <div className="text-[0.78125rem]">
          <p className="text-fog">Didn’t go in:</p>
          <ul className="mt-1 flex flex-col gap-1 text-smoke">
            {problems.map((p) => (
              <li key={p.name}>
                <span className="text-fog">{p.name}</span>: {p.why}
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.backup && <p className="text-[0.71875rem] break-all text-smoke">Older copies of replaced skills are in {r.backup}</p>}
      {error && (
        <p role="alert" className="text-[0.78125rem] text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
