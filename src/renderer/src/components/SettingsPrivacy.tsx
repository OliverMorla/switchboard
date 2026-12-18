import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { StorageRow } from '@shared/protocol'
import { hub } from '@/lib/client'
import { ago } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { Row, Section, Switch } from './ui'

const size = (b: number): string => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`)

/** Settings → Privacy: agents' telemetry, chats and caches on this computer, and what providers keep. */
export function PrivacyTab() {
  const quiet = useStore((s) => s.hub?.options.quiet ?? true)
  const admin = useStore((s) => !!s.me?.admin)
  const all = useStore((s) => s.agents)
  const agents = all.filter((a) => a.quiet || a.quietArgs)
  return (
    <>
      <Section title="Telemetry" hint="Usage metrics, crash reports and feedback uploads are turned off for each line when it starts, without changing the agents’ own settings.">
        <div className="flex flex-col gap-3">
          <Row label="Turn off the agents’ telemetry" hint="For new lines, and lines you restart.">
            <Switch label="Turn off the agents’ telemetry" on={quiet} disabled={!admin} onChange={(v) => hub.setOptions({ quiet: v })} />
          </Row>
          <p className="text-[0.78125rem] leading-relaxed text-smoke">
            {agents.length ? `Covers ${agents.map((a) => a.name).join(', ')}. ` : ''}Cursor and Antigravity keep this in your account with them, not on this computer. Gemini CLI reads it only from its own settings: add <code className="font-mono">{'"privacy": { "usageStatisticsEnabled": false }'}</code> to ~/.gemini/settings.json. In Claude Code this also turns off /feedback, which uploads the chat, and stops feature flags, so its own Remote Control may not be offered.
          </p>
        </div>
      </Section>
      <ChatsSection />
      <Section title="On the providers’ servers" hint="Deleting here removes the copies on this computer. It doesn’t delete what a provider keeps.">
        <ul className="flex max-w-[560px] flex-col gap-4 text-[0.8125rem] leading-relaxed text-fog">
          <li>
            <span className="text-chalk">Claude.</span> Anthropic keeps what Claude Code sends for 30 days, or 5 years if you let your chats help train its models. Turn that off in{' '}
            <a className="inline-flex items-center gap-1 text-chalk underline decoration-rail-2 underline-offset-2" href="https://claude.ai/settings/data-privacy-controls" target="_blank" rel="noreferrer">
              claude.ai privacy settings <ExternalLink size={12} aria-hidden />
            </a>
            . There’s no way to delete a terminal chat’s copy sooner, except by asking Anthropic support. Chats on claude.ai/code can be deleted there.
          </li>
          <li>
            <span className="text-chalk">Codex.</span> Codex asks OpenAI not to store its replies. With a ChatGPT plan, whether your chats help train models follows the{' '}
            <a className="inline-flex items-center gap-1 text-chalk underline decoration-rail-2 underline-offset-2" href="https://help.openai.com/en/articles/7730893" target="_blank" rel="noreferrer">
              “Improve the model for everyone” setting <ExternalLink size={12} aria-hidden />
            </a>
            . Deleting here uses Codex’s own <code className="font-[family-name:var(--font-term)] text-[0.75rem]">codex delete</code>.
          </li>
        </ul>
      </Section>
    </>
  )
}

function ChatsSection() {
  const [rows, setRows] = useState<StorageRow[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const load = (): void => {
    setRows(null)
    void hub.storage().then((r) => setRows(r?.rows ?? []))
  }
  useEffect(load, [])
  const done = (r: { rows: StorageRow[]; message?: string } | null): void => {
    setBusy(null)
    if (r) {
      setRows(r.rows)
      setNote(r.message ?? '')
    }
  }
  const caches = rows?.reduce((n, r) => n + r.caches, 0) ?? 0
  return (
    <Section title="Chats on this computer" hint="Each agent keeps its chats as files, and they add up. Chats open in a line, and any written in the last few minutes, are always kept. To delete a single chat or one project’s, use the bin beside it in past chats.">
      <div className="flex flex-col gap-5">
        {rows === null ? (
          <div className="flex flex-col gap-5" aria-busy="true" aria-label="Measuring">
            {[0, 1].map((i) => (
              <div key={i} className="flex flex-col gap-2">
                <div className="h-4 w-40 animate-pulse rounded bg-raise-2" />
                <div className="h-3 w-56 animate-pulse rounded bg-raise-2" />
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="text-[0.8125rem] text-fog">No Claude Code or Codex chats on this computer.</p>
        ) : (
          rows.map((r) => <ChatRow key={r.key} r={r} busy={busy} run={(days) => (setBusy(r.key), void hub.purgeChats(r.key, days).then(done))} />)
        )}
        {rows && caches > 0 && (
          <Row label="Caches" hint={`${size(caches)} of debug logs, paste and usage caches that Claude Code rebuilds as needed.`}>
            <button className="btn" disabled={busy !== null} onClick={() => (setBusy('caches'), void hub.clearCaches().then(done))}>
              {busy === 'caches' ? 'Clearing…' : 'Clear caches'}
            </button>
          </Row>
        )}
        <p className="text-[0.8125rem] text-chalk" role="status" aria-live="polite">
          {note}
        </p>
      </div>
    </Section>
  )
}

function ChatRow({ r, busy, run }: { r: StorageRow; busy: string | null; run: (days: number) => void }) {
  const [days, setDays] = useState(30)
  const [confirm, setConfirm] = useState(false)
  const facts = `${r.count} chat${r.count === 1 ? '' : 's'} · ${size(r.bytes)}${r.oldest ? ` · oldest ${ago(r.oldest)}` : ''}`
  return (
    <div className="flex flex-col gap-2.5">
      <div>
        <div className="text-[0.8125rem] text-chalk">{r.label}</div>
        <div className="text-[0.78125rem] text-fog">{facts}</div>
      </div>
      {!r.canDelete ? (
        <p className="text-[0.78125rem] leading-relaxed text-smoke">Codex isn’t installed here, so these can’t be deleted from Switchboard.</p>
      ) : confirm ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-danger-soft px-3 py-2.5">
          <span className="min-w-0 flex-1 text-[0.8125rem] text-chalk">{days ? `Delete chats older than ${days} days?` : `Delete all ${r.count} chats and the prompt history?`} You can’t undo this or resume them.</span>
          <button className="btn btn-ghost" onClick={() => setConfirm(false)}>
            Cancel
          </button>
          <button
            className="btn btn-danger"
            autoFocus
            onClick={() => {
              setConfirm(false)
              run(days)
            }}
          >
            Delete
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`Which ${r.label} chats`} className="field !h-9 !w-[190px]" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Older than 7 days</option>
            <option value={30}>Older than 30 days</option>
            <option value={90}>Older than 90 days</option>
            <option value={0}>All of them</option>
          </select>
          <button className="btn" disabled={busy !== null} onClick={() => setConfirm(true)}>
            {busy === r.key ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      )}
    </div>
  )
}
