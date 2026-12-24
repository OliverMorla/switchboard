import { useState } from 'react'
import { AlertTriangle, Info, X } from 'lucide-react'
import type { TailnetWarning } from '@shared/protocol'
import { openOutside } from '@/lib/platform'
import { Tip } from './ui/tooltip'

const KEY = 'sb.tailnetDismissed'

function dismissed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/**
 * What Tailscale says is wrong or worth knowing, above the Machines list. Errors and warnings stay
 * until they're fixed; notes (an update is out) can be put away, until the next one.
 */
export function TailnetWarnings({ warnings }: { warnings: TailnetWarning[] }) {
  const [gone, setGone] = useState(dismissed)
  const [all, setAll] = useState(false)
  // A machine's own key shows on its row already.
  const relevant = warnings.filter((w) => !w.id.startsWith('peer-') && (w.level !== 'info' || !gone.includes(w.id)))
  if (!relevant.length) return null
  const shown = all ? relevant : relevant.slice(0, 2)
  const hide = (id: string): void => {
    const next = [...gone.filter((x) => x !== id), id].slice(-20)
    localStorage.setItem(KEY, JSON.stringify(next))
    setGone(next)
  }
  return (
    <ul className="flex flex-col gap-1.5 px-3 pb-2" aria-label="Tailscale warnings">
      {shown.map((w) => {
        const Icon = w.level === 'info' ? Info : AlertTriangle
        return (
          <li key={w.id} className="flex items-start gap-2 text-meta leading-snug">
            <Icon size={13} aria-hidden className={`mt-0.5 flex-none ${w.level === 'error' ? 'text-danger' : w.level === 'warn' ? 'text-flame-ink' : 'text-fog'}`} />
            <span className="min-w-0 flex-1 text-fog">
              <span className="sr-only">{w.level === 'error' ? 'Problem: ' : w.level === 'warn' ? 'Warning: ' : 'Note: '}</span>
              {w.text}
              {w.actionUrl && (
                <>
                  {' '}
                  <button className="text-chalk underline underline-offset-2 hover:text-flame-ink" onClick={() => openOutside(w.actionUrl!)}>
                    {w.actionLabel ?? 'Fix it'}
                  </button>
                </>
              )}
            </span>
            {w.level === 'info' && (
              <Tip label="Dismiss">
                <button className="icon-btn !h-6 !w-6 flex-none" aria-label="Dismiss this note" onClick={() => hide(w.id)}>
                  <X size={11} />
                </button>
              </Tip>
            )}
          </li>
        )
      })}
      {relevant.length > shown.length && (
        <li>
          <button className="pl-[21px] text-meta text-smoke hover:text-chalk" onClick={() => setAll(true)}>
            {relevant.length - shown.length} more from Tailscale…
          </button>
        </li>
      )}
    </ul>
  )
}
