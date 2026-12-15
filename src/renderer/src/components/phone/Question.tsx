import { useEffect, useState } from 'react'
import { Terminal } from 'lucide-react'
import type { ScreenMenu, SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'

/** The command or file a question is about, without the screen's gaps and indent. */
export function about(context?: string): string {
  const lines = (context ?? '').split('\n').filter((l) => l.trim())
  const body = lines.length > 1 && /^\w+ command$/i.test(lines[0]!.trim()) ? lines.slice(1) : lines
  const indent = Math.min(...body.map((l) => l.length - l.trimStart().length))
  return body.map((l) => l.slice(indent).trimEnd()).join('\n')
}

/** The answers to an agent's question, as buttons. Its own pick (where the cursor is) leads. */
export function QuestionOptions({ s, menu, inverted = false }: { s: SessionInfo; menu: ScreenMenu; inverted?: boolean }) {
  const [sent, setSent] = useState<number | null>(null)
  // Another question: the buttons work again.
  const key = `${menu.question}\0${menu.options.map((o) => o.label).join('\0')}`
  useEffect(() => setSent(null), [key])
  const pick = (i: number): void => {
    setSent(i)
    void hub.answer(s.id, i + 1, menu.options[i]!.label).then((ok) => !ok && setSent(null))
    // Still the same question a few seconds on: it didn't take, so let them try again.
    setTimeout(() => setSent((x) => (x === i ? null : x)), 4000)
  }
  return (
    <div className="mt-4 flex flex-col gap-2" role="group" aria-label={menu.question}>
      {menu.options.map((o, i) => (
        <button
          key={i}
          className={`wide-btn ${inverted ? (i === menu.at ? '!bg-panel !text-chalk' : '!bg-transparent !text-panel shadow-[inset_0_0_0_1.5px_var(--color-smoke)]') : ''}`}
          data-main={!inverted && i === menu.at}
          disabled={sent !== null}
          aria-busy={sent === i}
          onClick={() => pick(i)}
        >
          <span className="min-w-0">
            <span className="block">{o.label.replace(/\s*\((?:esc|[a-z])\)$/i, '')}</span>
            {o.desc && <span className={`mt-0.5 block text-[0.875rem] font-normal ${!inverted && i === menu.at ? '' : 'text-fog'}`}>{o.desc}</span>}
          </span>
          {sent === i && <span className="size-4 flex-none animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" aria-hidden />}
        </button>
      ))}
    </div>
  )
}

/** The question itself, at the end of a conversation. */
export function Question({ s, onTerminal }: { s: SessionInfo; onTerminal: () => void }) {
  const menu = s.menu
  if (!menu && !s.gate) return null
  return (
    <section aria-label={`@${s.name} asks`} className="rounded-[24px] bg-raise p-5">
      <h3 className="text-[1.125rem] leading-snug font-semibold tracking-[-0.012em]">{menu?.question ?? s.gate}</h3>
      {menu?.context && (
        <pre className="mt-3 max-h-[11.5em] overflow-auto overscroll-contain font-[family-name:var(--font-term)] text-[0.8125rem] leading-[1.6] break-words whitespace-pre-wrap text-fog select-text">{about(menu.context)}</pre>
      )}
      {menu && !menu.multi ? (
        <QuestionOptions s={s} menu={menu} />
      ) : (
        <button className="wide-btn mt-4 !justify-center" data-main onClick={onTerminal}>
          <span className="flex items-center gap-2">
            <Terminal size={18} aria-hidden /> Answer in the terminal
          </span>
        </button>
      )}
    </section>
  )
}
