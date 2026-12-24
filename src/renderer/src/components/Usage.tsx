import type { SessionInfo, UsageInfo, UsageWindow } from '@shared/protocol'
import { useStore } from '@/lib/store'
import { openActivity } from './Activity'
import { Tip } from './ui/tooltip'

/** Where a window resets, said plainly: "in 3 h 20 min", "Tue 14:00". */
export function resetText(at?: number, now = Date.now()): string | null {
  if (!at) return null
  const ms = at - now
  if (ms <= 0) return 'now'
  const min = Math.round(ms / 60_000)
  if (min < 60) return `in ${min} min`
  if (min < 24 * 60) return `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
  return new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

const hot = (pct: number): boolean => pct >= 80

/** A line's usage in its header: the fuller window of its sign-in, and paid cost today. */
export function UsageChip({ s }: { s: SessionInfo }) {
  const u = s.usage
  if (!u && !s.spent) return null
  const label = u ? `${u.window === '5h' ? '5-hour' : 'Weekly'} limit ${u.pct}% used${u.resetsAt ? `, resets ${resetText(u.resetsAt)}` : ''}` : ''
  const cost = s.spent ? `$${s.spent.toFixed(2)} paid API use today` : ''
  return (
    <Tip label={[label, cost].filter(Boolean).join(' · ')}>
      <button className="usage-chip" data-hot={u ? hot(u.pct) : false} aria-label={[label, cost].filter(Boolean).join('. ')} onClick={openActivity}>
        {u && (
          <>
            <span className="usage-track" aria-hidden>
              <span style={{ width: `${Math.max(4, u.pct)}%` }} />
            </span>
            <span className="tabular-nums">
              {u.window === '5h' ? '5h' : 'wk'} {u.pct}%
            </span>
          </>
        )}
        {s.spent ? <span className="tabular-nums">${s.spent.toFixed(2)}</span> : null}
      </button>
    </Tip>
  )
}

function Window({ name, w }: { name: string; w?: UsageWindow }) {
  if (!w) return null
  const pct = Math.round(w.usedPct)
  const reset = resetText(w.resetsAt)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-ui">
        <span className="text-fog">{name}</span>
        <span className="tabular-nums text-chalk">
          {pct}% used{reset && <span className="text-smoke"> · resets {reset}</span>}
        </span>
      </div>
      <div className="usage-bar" data-hot={hot(pct)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${name}: ${pct}% used`}>
        <span style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
    </div>
  )
}

/** Usage of each sign-in and paid spend today, for the Activity panel. */
export function UsageSection() {
  const usage = useStore((s) => s.usage)
  const spent = useStore((s) => s.hub?.options.spentToday ?? 0)
  const cap = useStore((s) => s.hub?.options.dailyBudget ?? 0)
  const admin = useStore((s) => !!s.me?.admin)
  const sorted = [...usage].sort((a: UsageInfo, b: UsageInfo) => a.label.localeCompare(b.label))
  return (
    <section className="px-5 pb-5" aria-labelledby="usage-h">
      <div className="mb-3 flex items-center justify-between">
        <h3 id="usage-h" className="text-meta font-medium text-fog">
          Usage
        </h3>
        {admin && (
          <button className="text-meta text-smoke hover:text-chalk" onClick={() => useStore.setState({ settings: 'limits', activity: null })}>
            Limits…
          </button>
        )}
      </div>
      {sorted.length === 0 ? (
        <p className="text-ui leading-relaxed text-smoke">Shows once a Claude Code line on a plan has replied, or a Codex line has run. Other agents don’t report usage.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {sorted.map((u) => (
            <div key={u.key} className="flex flex-col gap-2.5">
              <span className="text-ui text-chalk">{u.label}</span>
              <Window name="5-hour" w={u.fiveHour} />
              <Window name="Weekly" w={u.week} />
            </div>
          ))}
        </div>
      )}
      {(spent > 0 || cap > 0) && (
        <p className="mt-4 text-ui text-fog">
          Paid API use today: <span className="tabular-nums text-chalk">${spent.toFixed(2)}</span>
          {cap > 0 && <span className="text-smoke"> of ${cap.toFixed(2)}</span>}
        </p>
      )}
    </section>
  )
}
