import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ShieldAlert } from 'lucide-react'
import type { ApprovalInfo, ApprovalKind } from '@shared/protocol'
import { hub } from '@/lib/client'
import { showSession, useStore } from '@/lib/store'

const WANTS: Record<ApprovalKind, string> = {
  push: 'wants to push',
  destroy: 'wants to delete',
  publish: 'wants to publish or deploy',
  database: 'wants to change a database',
  browser: 'wants to use a website in Chrome',
  forget: 'wants to delete for good'
}

function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Risky steps a Claude Code line is holding for your answer: git push, rm -rf, deploys, DROP
 * TABLE… Shown on every device you're signed in on; the first answer wins.
 */
export function Approvals() {
  const list = useStore((s) => s.approvals)
  const now = useNow(1000)
  const newest = list.at(-1)
  return (
    <>
      <div className="sr-only" role="alert" aria-live="assertive">
        {newest ? `@${newest.line} ${WANTS[newest.rule]}: ${newest.command.slice(0, 140)}. Allow or deny.` : ''}
      </div>
      <div className="pointer-events-none fixed right-[var(--panel-w)] bottom-0 left-0 z-[70] flex flex-col items-center gap-3 px-3 pb-[calc(16px+env(safe-area-inset-bottom))] md:items-end md:px-5">
        <AnimatePresence initial={false}>
          {list.map((a) => (
            <Card key={a.id} a={a} left={a.until - now} />
          ))}
        </AnimatePresence>
      </div>
    </>
  )
}

function Card({ a, left }: { a: ApprovalInfo; left: number }) {
  const [sent, setSent] = useState<'no' | 'yes' | 'line' | null>(null)
  const answer = (to: 'no' | 'yes' | 'line'): void => {
    setSent(to)
    hub.approve(a.id, to !== 'no', to === 'line' ? 'line' : undefined)
  }
  return (
    <motion.section
      layout
      aria-labelledby={`appr-${a.id}`}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8, transition: { duration: 0.15 } }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      className="pointer-events-auto flex w-full max-w-[440px] flex-col gap-3 rounded-[14px] bg-raise p-5 shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-flame)_45%,var(--color-rail-2)),var(--sb-shadow-lg)]"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert size={18} className="mt-0.5 flex-none text-flame" aria-hidden />
        <h2 id={`appr-${a.id}`} className="min-w-0 flex-1 text-[15px] leading-snug font-medium text-chalk">
          <button className="hover:underline" onClick={() => showSession(a.sessionId)}>
            @{a.line}
          </button>{' '}
          {WANTS[a.rule]}
          {a.project && <span className="font-normal text-fog"> in {a.project}</span>}
        </h2>
      </div>
      <pre className="max-h-[7.5em] overflow-auto rounded-[9px] bg-raise-2 px-3 py-2.5 font-[family-name:var(--font-term)] text-[13px] leading-[1.5] break-all whitespace-pre-wrap text-chalk">
        {a.command}
      </pre>
      {a.rule === 'forget' && <p className="text-[13px] leading-relaxed text-fog">This can’t be undone.</p>}
      {a.rule === 'browser' && (
        <p className="text-[13px] leading-relaxed text-fog">
          {a.reason && <span className="text-chalk">{a.reason} </span>}
          Allow lets @{a.line} read and use {a.reason?.includes('/') ? 'these pages' : 'this site'} in its own Chrome tab group until the line ends or you press Stop in Chrome.
          {a.wide && ' “All sites” does that for every site you’re signed in to, except your always-ask list.'}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className={`text-[13px] text-fog ${a.wide ? 'w-full' : 'mr-auto'}`}>No answer in {clock(left)} means no</span>
        <button className="btn min-h-10 px-4" disabled={sent !== null} onClick={() => answer('no')}>
          {sent === 'no' ? 'Denying…' : 'Deny'}
        </button>
        {a.wide && (
          <button className="btn min-h-10 px-4" disabled={sent !== null} onClick={() => answer('line')}>
            {sent === 'line' ? 'Allowing…' : 'All sites, this line'}
          </button>
        )}
        <button className="btn btn-primary min-h-10 px-4" disabled={sent !== null} onClick={() => answer('yes')}>
          {sent === 'yes' ? 'Allowing…' : 'Allow'}
        </button>
      </div>
    </motion.section>
  )
}
