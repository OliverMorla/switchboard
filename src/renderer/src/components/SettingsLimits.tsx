import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { ApprovalRule, ResearchKey } from '@shared/protocol'
import { hub } from '@/lib/client'
import { useStore } from '@/lib/store'
import { Row, Section, Switch } from './ui'

const RULES: { id: ApprovalRule; label: string; what: string }[] = [
  { id: 'push', label: 'Push', what: 'git push, docker push, releases and PR merges' },
  { id: 'destroy', label: 'Delete', what: 'rm -r (except build output like node_modules), git reset --hard, git clean, deleting branches' },
  { id: 'publish', label: 'Publish and deploy', what: 'npm publish, vercel --prod, wrangler deploy, eas submit, terraform apply…' },
  { id: 'database', label: 'Database', what: 'DROP, TRUNCATE, and DELETE without WHERE' }
]

const ONLY_ADMIN = 'Only the profile that manages this computer can change these.'

/** Settings → Limits: approvals for risky steps, the usage handover mark, and the daily spend cap. */
export function LimitsTab() {
  const o = useStore((s) => s.hub?.options)
  const admin = useStore((s) => !!s.me?.admin)
  if (!o) return null
  const a = o.approvals
  return (
    <>
      <Section
        title="Ask before risky steps"
        hint={
          <>
            A Claude Code line holds these commands until you allow them, here, on your phone or in Telegram. No answer in time means no. Codex, OpenCode and the others ask in their own line. {!admin && ONLY_ADMIN}
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <Row label="Ask before risky steps" hint="Off by default: the agents’ own permission modes already decide. Applies right away, also to lines already running.">
            <Switch label="Ask before risky steps" on={a.enabled} disabled={!admin} onChange={(v) => hub.setOptions({ approvals: { enabled: v } })} />
          </Row>
          {RULES.map((r) => (
            <Row key={r.id} label={r.label} hint={r.what}>
              <Switch label={r.label} on={a.rules[r.id]} disabled={!admin || !a.enabled} onChange={(v) => hub.setOptions({ approvals: { rules: { [r.id]: v } } })} />
            </Row>
          ))}
          <Row label="Wait for an answer" hint="Then it’s a no. Lines started before a change wait at most as long as they were started with.">
            <select
              aria-label="Minutes to wait for an answer"
              className="field !h-9 !w-[120px]"
              value={a.minutes}
              disabled={!admin || !a.enabled}
              onChange={(e) => hub.setOptions({ approvals: { minutes: Number(e.target.value) } })}
            >
              {[2, 5, 10, 15, 30].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </Row>
        </div>
      </Section>

      <Section title="Usage" hint="Claude Code (on a plan) and Codex report how much of their 5-hour and weekly limits you’ve used. Activity shows each sign-in; each line shows its own in its header.">
        <Row label="Offer the handover at" hint="Until then, an agent’s own “close to your limit” notes stay quiet, and one model running out (Fable, say) switches the line to the next best model instead. With automatic hand-over (Setup) it just happens.">
          <select
            aria-label="Offer the handover at"
            className="field !h-9 !w-[120px]"
            value={o.handoffAt}
            disabled={!admin}
            onChange={(e) => hub.setOptions({ handoffAt: Number(e.target.value) })}
          >
            <option value={0}>Off</option>
            {[70, 80, 85, 90, 95].map((p) => (
              <option key={p} value={p}>
                {p}% used
              </option>
            ))}
          </select>
        </Row>
      </Section>

      <BudgetSection />
    </>
  )
}

function BudgetSection() {
  const o = useStore((s) => s.hub!.options)
  const admin = useStore((s) => !!s.me?.admin)
  const [value, setValue] = useState(o.dailyBudget ? String(o.dailyBudget) : '')
  const save = (): void => {
    const n = Number(value.replace(/[$,\s]/g, '') || 0)
    if (Number.isFinite(n) && n >= 0) hub.setOptions({ dailyBudget: n })
  }
  return (
    <Section
      title="Daily spending cap"
      hint="For paid API use: Claude Code lines on an API key (not a plan), and what OpenCode records for paid providers. At 80% you get a heads-up; at the cap, Switchboard stops the lines that are spending until you raise it. Subscriptions and local models never count."
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-fog">Cap per day (US dollars)</span>
            <input
              className="field !w-[160px] tabular-nums"
              inputMode="decimal"
              placeholder="No cap"
              value={value}
              disabled={!admin}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && save()}
            />
          </label>
          <button className="btn" disabled={!admin || Number(value || 0) === o.dailyBudget} onClick={save}>
            Save
          </button>
        </div>
        <p className="text-[13px] text-fog" aria-live="polite">
          Today so far: <span className="tabular-nums text-chalk">${o.spentToday.toFixed(2)}</span>
          {o.dailyBudget > 0 ? <span className="text-smoke"> of ${o.dailyBudget.toFixed(2)}</span> : <span className="text-smoke"> (no cap)</span>}
        </p>
      </div>
    </Section>
  )
}

const KEYS: { id: ResearchKey; name: string; adds: string; get: string }[] = [
  { id: 'tavily', name: 'Tavily', adds: 'search, extract, crawl and deep research', get: 'https://app.tavily.com' },
  { id: 'exa', name: 'Exa', adds: 'multi-step deep research and advanced search', get: 'https://dashboard.exa.ai' },
  { id: 'jina', name: 'Jina', adds: 'arXiv and SSRN search, PDF figures and tables', get: 'https://jina.ai' }
]

/** Settings → Research: which MCP servers Research lines (Ctrl ⇧ R) get, and free API keys. */
export function ResearchTab() {
  const r = useStore((s) => s.hub?.options.research)
  const admin = useStore((s) => !!s.me?.admin)
  if (!r) return null
  return (
    <>
      <Section
        title="Research tools"
        hint={
          <>
            Research lines (Ctrl ⇧ R) get these MCP servers on top of the agent’s own web search, and write a report with sources. Only Research lines get them; your agents’ own settings don’t change. {!admin && ONLY_ADMIN}
          </>
        }
      >
        <ul className="flex flex-col gap-5">
          {r.servers.map((s) => (
            <li key={s.id}>
              <Row label={s.name} hint={`${s.what}${s.needs && s.enabled && !s.ready ? '. Add its free key below.' : ''}`}>
                {s.docs && (
                  <a className="icon-btn" href={s.docs} target="_blank" rel="noreferrer" aria-label={`${s.name} docs`} title={`${s.name} docs`}>
                    <ExternalLink size={14} />
                  </a>
                )}
                <Switch label={s.name} on={s.enabled} disabled={!admin} onChange={(v) => hub.setOptions({ research: { servers: { [s.id]: v } } })} />
              </Row>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Free API keys" hint="Optional. Each unlocks more of its server. Keys stay on this computer and only go to that server, from Research lines.">
        <div className="flex flex-col gap-5">
          {KEYS.map((k) => (
            <KeyRow key={k.id} k={k} set={r.keys[k.id]} disabled={!admin} />
          ))}
        </div>
      </Section>
    </>
  )
}

function KeyRow({ k, set, disabled }: { k: (typeof KEYS)[number]; set: boolean; disabled: boolean }) {
  const [value, setValue] = useState('')
  const save = (): void => {
    if (!value.trim()) return
    hub.setOptions({ research: { keys: { [k.id]: value.trim() } } })
    setValue('')
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`key-${k.id}`} className="text-[13px] text-chalk">
        {k.name} <span className="text-fog">· {k.adds}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={`key-${k.id}`}
          type="password"
          autoComplete="off"
          className="field mono min-w-0 flex-1"
          placeholder={set ? 'Saved. Paste a new key to replace it' : 'Paste the key'}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
        />
        <button className="btn" disabled={disabled || !value.trim()} onClick={save}>
          Save
        </button>
        {set && (
          <button className="btn btn-ghost" disabled={disabled} onClick={() => hub.setOptions({ research: { keys: { [k.id]: '' } } })}>
            Remove
          </button>
        )}
        <a className="text-[12.5px] text-fog underline decoration-rail-2 underline-offset-2 hover:text-chalk" href={k.get} target="_blank" rel="noreferrer">
          Get a key
        </a>
      </div>
    </div>
  )
}
