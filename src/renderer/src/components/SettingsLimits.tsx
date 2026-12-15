import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { MEMORY_STEPS, type ApprovalRule, type MemoryInfo, type ResearchKey } from '@shared/protocol'
import { hub } from '@/lib/client'
import { setUi, toast, useStore } from '@/lib/store'
import { useHasResources, useResources } from '@/lib/resources'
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
      <MemorySection />
      <ReadingsSection />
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
            <span className="mb-1.5 block text-[0.78125rem] font-medium text-fog">Cap per day (US dollars)</span>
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
        <p className="text-[0.8125rem] text-fog" aria-live="polite">
          Today so far: <span className="tabular-nums text-chalk">${o.spentToday.toFixed(2)}</span>
          {o.dailyBudget > 0 ? <span className="text-smoke"> of ${o.dailyBudget.toFixed(2)}</span> : <span className="text-smoke"> (no cap)</span>}
        </p>
      </div>
    </Section>
  )
}

const gb = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)} GB`
const round1 = (n: number): number => Math.round(n * 10) / 10

/** The shared budget's state now, in a sentence. */
function sharedNow(m: MemoryInfo): string {
  const held = m.wslHeldGb !== undefined ? `WSL holds ${gb(m.wslHeldGb)} now, so lines on Windows may take ${gb(m.windowsGb)}` : `Lines on Windows may take ${gb(m.windowsGb)} now`
  const used = m.windowsUsedGb !== undefined && m.windowsProcesses ? ` and use ${gb(m.windowsUsedGb)}` : ''
  return `${held}${used}.${m.wslPending ? ` WSL still has its old size (${gb(m.wslNowGb ?? 0)}); its part applies once WSL restarts.` : ''}`
}

/** Windows lines and WSL together, or "Separate caps" (0). */
function SharedSelect({ m, disabled, onChange }: { m: MemoryInfo; disabled: boolean; onChange: (v: number) => void }) {
  return <CapSelect label="Memory for agents, Windows and WSL together" value={m.sharedGb ?? 0} start={m.sharedDefaultGb} total={m.totalGb} none="Separate caps" disabled={disabled} onChange={onChange} />
}

/** Caps to offer: the steps up to this computer's memory, plus the current one if it's in between. */
function capChoices(total: number, current: number): number[] {
  const list = MEMORY_STEPS.filter((n) => n <= Math.ceil(total))
  if (current > 0 && !list.includes(current)) list.push(current)
  return list.sort((a, b) => a - b)
}

/** `start`: what Switchboard starts with on this computer, marked in the list. */
function CapSelect({ label, value, start, total, none, disabled, onChange }: { label: string; value: number; start?: number; total: number; none: string; disabled: boolean; onChange: (v: number) => void }) {
  return (
    <select aria-label={label} className="field !h-9 !w-[170px]" value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
      {capChoices(total, value).map((n) => (
        <option key={n} value={n}>
          {n ? gb(n) : none}
          {n === start ? ' (default)' : ''}
        </option>
      ))}
    </select>
  )
}

/** What the two caps (or the shared budget) leave for everything else, in one sentence. */
function leftover(m: MemoryInfo): string {
  if (m.sharedGb) {
    const free = m.totalGb - m.sharedGb
    return free > 0.5
      ? `Agents can use about ${gb(m.sharedGb)} together, so about ${gb(round1(free))} of this computer’s ${gb(m.totalGb)} stays free for games and everything else.`
      : `Agents can use all of this computer’s ${gb(m.totalGb)}. Pick a smaller budget to keep room for games.`
  }
  const wsl = m.wslGb === null ? 0 : m.wslGb || m.totalGb / 2
  if (!m.windowsGb) return 'Lines on Windows have no cap, so together with WSL agents can still fill this computer’s memory.'
  const most = m.windowsGb + wsl
  const free = m.totalGb - most
  return free > 0.5
    ? `Agents can use at most ${gb(most)} together, so at least ${gb(free)} of this computer’s ${gb(m.totalGb)} stays free for games and everything else.`
    : `Agents can use up to ${gb(Math.min(most, m.totalGb))} together, which is all of this computer’s ${gb(m.totalGb)}. Lower one of the caps to keep room for games.`
}

/** Windows gives the processor's temperature only to a program with a driver for it: set that up, or take it out. */
function CpuSensorRow() {
  const i = useResources()
  const admin = useStore((s) => !!s.me?.admin)
  const host = useStore((s) => (s.hub?.local ? 'this computer' : (s.hub?.hostname ?? 'the computer')))
  const [busy, setBusy] = useState(false)
  if (!i?.cpuSensor || !admin) return null
  const on = i.cpuSensor === 'on'
  const set = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'cpuSensor', rid, on: !on }))
    setBusy(false)
    if (!r) return
    toast(r.message ?? 'Done')
    if (!on) setUi({ resourceTemps: true })
  }
  return (
    <Row
      label="Processor temperature"
      hint={
        busy
          ? `Windows asks for permission on ${host}. Then it takes about a minute.`
          : on
            ? i.cpuTemp !== undefined
              ? `${i.cpuTemp} °C now.`
              : 'Set up, but there’s no reading right now.'
            : 'Windows needs a driver for this one. Installs PawnIO and Libre Hardware Monitor’s sensor reader, with no window of its own. A few games with strict anti-cheat object to sensor drivers; you can remove it here.'
      }
    >
      <button className="btn" disabled={busy} onClick={() => void set()}>
        {busy ? 'Waiting…' : on ? 'Remove' : 'Set up'}
      </button>
    </Row>
  )
}

/** The small meters at the foot of the sidebar, on this device. Phones have no sidebar. */
function ReadingsSection() {
  const on = useStore((s) => s.ui.resourceHud)
  const temps = useStore((s) => s.ui.resourceTemps)
  if (!useHasResources()) return null
  return (
    <div className="max-[720px]:hidden">
      <Section title="Computer readings" hint="How busy the computer is while your lines work.">
        <div className="flex flex-col gap-5">
          <Row label="Show in the sidebar" hint="Memory, processor, graphics and disk, with details on click. Applies to this device only.">
            <Switch label="Show computer readings in the sidebar" on={on} onChange={(v) => setUi({ resourceHud: v })} />
          </Row>
          <Row label="Show temperatures" hint="Next to the percentages.">
            <Switch label="Show temperatures" on={temps} disabled={!on} onChange={(v) => setUi({ resourceTemps: v })} />
          </Row>
          <CpuSensorRow />
        </div>
      </Section>
    </div>
  )
}

/** The cap on Windows lines alone, for the setup guide. Nothing where memory can't be capped. */
export function WindowsCapRow() {
  const admin = useStore((s) => !!s.me?.admin)
  const [m, setM] = useState<MemoryInfo | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => void hub.memory().then((r) => r && setM(r)), [])
  if (!m?.supported) return null
  const save = (caps: { windowsGb?: number; sharedGb?: number }): void => {
    setBusy(true)
    void hub.setMemory(caps).then((r) => {
      setBusy(false)
      if (r) setM(r)
    })
  }
  if (m.sharedGb)
    return (
      <Row label="Memory for agents" hint="One budget for lines on Windows and WSL together, so games keep their room.">
        <SharedSelect m={m} disabled={!admin || busy} onChange={(v) => save({ sharedGb: v })} />
      </Row>
    )
  return (
    <Row label="Memory for lines on Windows" hint="A hard limit for all of them together, so games keep their room.">
      <CapSelect
        label="Memory for lines on Windows"
        value={m.windowsGb}
        start={m.windowsDefaultGb}
        total={m.totalGb}
        none="No cap"
        disabled={!admin || busy}
        onChange={(v) => save({ windowsGb: v })}
      />
    </Row>
  )
}

function MemorySection() {
  const admin = useStore((s) => !!s.me?.admin)
  const [m, setM] = useState<MemoryInfo | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    const load = (): void => void hub.memory().then((r) => live && r && setM(r))
    load()
    const t = setInterval(load, 5000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  const set = (caps: { windowsGb?: number; wslGb?: number; sharedGb?: number }): void => {
    setBusy(true)
    void hub.setMemory(caps).then((r) => {
      setBusy(false)
      if (r) setM(r)
    })
  }
  if (!m) return null
  if (!m.supported)
    return (
      <Section title="Memory for agents">
        <p className="text-[0.8125rem] text-fog">Switchboard can cap how much memory agents take on Windows. It can’t on this computer.</p>
      </Section>
    )
  const used =
    !m.windowsGb || m.windowsUsedGb === undefined
      ? ''
      : m.windowsProcesses
        ? `In use now: ${gb(m.windowsUsedGb)} across ${m.windowsProcesses} process${m.windowsProcesses === 1 ? '' : 'es'} (most at once: ${gb(m.windowsPeakGb ?? m.windowsUsedGb)}).${m.windowsUsedGb > m.windowsGb ? ' That’s over the cap: they keep what they have, but can’t take more until some is freed.' : ''}`
        : 'No lines are running on Windows now.'
  return (
    <Section
      title="Memory for agents"
      hint={
        <>
          Hard limits that Windows enforces, so a game or anything else you run keeps its room. An agent that needs more than its cap gets an out-of-memory error instead of slowing the whole computer. {!admin && ONLY_ADMIN}
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {m.sharedGb !== undefined && (
          <Row
            label="Windows and WSL together"
            hint={
              m.sharedGb
                ? `One budget for both. WSL can grow to all of it, and lines on Windows get what WSL leaves (at least 4 GB), looked at every 10 seconds. ${sharedNow(m)}`
                : 'Pick a size to give lines on Windows and WSL one budget instead of the two caps below.'
            }
          >
            <SharedSelect m={m} disabled={!admin || busy} onChange={(v) => set({ sharedGb: v })} />
          </Row>
        )}
        {!m.sharedGb && (
          <Row
            label="Lines on Windows"
            hint={`Every line Switchboard runs on Windows, together with the tools they start. Applies right away, also to running lines.${used ? ` ${used}` : ''}`}
          >
            <CapSelect label="Memory cap for lines on Windows" value={m.windowsGb} start={m.windowsDefaultGb} total={m.totalGb} none="No cap" disabled={!admin || busy} onChange={(v) => set({ windowsGb: v })} />
          </Row>
        )}
        {m.wslGb !== null && !m.sharedGb && (
          <Row
            label="WSL"
            hint={
              m.wslPending
                ? `Everything in WSL, set in .wslconfig. WSL still has ${gb(m.wslNowGb ?? 0)}; the new size applies once WSL restarts (wsl --shutdown, which ends every WSL line, or a restart of the computer).`
                : `Everything in WSL, set in .wslconfig. Applies the next time WSL starts.${m.wslNowGb !== undefined ? ` WSL has ${gb(m.wslNowGb)} now.` : ''}`
            }
          >
            <CapSelect label="Memory for WSL" value={m.wslGb} start={m.wslDefaultGb} total={m.totalGb} none={`WSL’s own (${gb(Math.round(m.totalGb / 2))})`} disabled={!admin || busy} onChange={(v) => set({ wslGb: v })} />
          </Row>
        )}
        <p className="max-w-[520px] text-[0.8125rem] text-fog" aria-live="polite">
          {leftover(m)}
        </p>
        {m.problem && (
          <p className="text-[0.8125rem] text-danger" role="alert">
            The cap on Windows lines isn’t working: {m.problem}
          </p>
        )}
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
      <label htmlFor={`key-${k.id}`} className="text-[0.8125rem] text-chalk">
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
        <a className="text-[0.78125rem] text-fog underline decoration-rail-2 underline-offset-2 hover:text-chalk" href={k.get} target="_blank" rel="noreferrer">
          Get a key
        </a>
      </div>
    </div>
  )
}
