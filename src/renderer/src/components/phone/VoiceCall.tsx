import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { ChevronDown, Pause, Play, SlidersHorizontal, X } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { Call, type CallView, type Phase } from '@/lib/call'
import { useChat } from '@/lib/feed'
import { useStore } from '@/lib/store'
import { stayAwake } from '@/lib/voice'
import { MicPicker } from '../MicPicker'
import { VoiceLamp } from './Lamp'
import { about, QuestionOptions } from './Question'
import { Sheet } from './Sheet'
import { VoiceOptions } from './VoiceOptions'

const SAYS: Record<Phase, string> = { listening: 'Listening', writing: 'Got it', working: 'Working', speaking: 'Speaking', paused: 'Paused', problem: 'Can’t listen' }
const TAP: Record<Phase, string> = { listening: 'Tap when you’re done', writing: '', working: 'Tap to add something', speaking: 'Tap to interrupt', paused: 'Tap to talk', problem: 'Tap to try again' }

/** Hands-free: talk, and the answer is read out. The whole middle of the screen is the button. */
export function VoiceCall({ s, onClose }: { s: SessionInfo; onClose: () => void }) {
  useChat(s.id)
  const [view, setView] = useState<CallView>({ phase: 'paused', heard: '', saying: '' })
  const [options, setOptions] = useState(false)
  const level = useRef(0)
  const call = useRef<Call | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const me = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const c = (call.current = new Call(
      s.id,
      setView,
      (n) => (level.current = n),
      () => close.current()
    ))
    c.begin()
    const sleep = stayAwake()
    const opener = document.activeElement as HTMLElement | null
    me.current?.focus({ preventScroll: true })
    return () => {
      c.close()
      sleep()
      opener?.focus?.({ preventScroll: true })
    }
  }, [s.id])
  const tune = useCallback((open: boolean) => {
    if (open) call.current?.pause()
    setOptions(open)
  }, [])
  const { phase } = view
  const menu = s.menu && !s.menu.multi ? s.menu : null
  const said = phase === 'problem' ? view.problem : phase === 'speaking' ? view.saying : view.heard

  return (
    <motion.div
      ref={me}
      role="dialog"
      aria-modal="true"
      aria-label={`Voice with @${s.name}`}
      tabIndex={-1}
      className="absolute inset-0 z-30 flex flex-col bg-panel pt-[env(safe-area-inset-top)] outline-none split:grid split:grid-cols-2 split:grid-rows-[auto_minmax(0,1fr)_auto] split:pl-[env(safe-area-inset-left)]"
      initial={{ opacity: 0, scale: 1.02 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 1.02 }}
      transition={{ type: 'spring', bounce: 0, duration: 0.34 }}
      onKeyDown={(e) => e.key === 'Escape' && !options && onClose()}
    >
      <header className="flex flex-none items-center gap-1 px-2 pt-2 split:col-span-2">
        <button className="tap" aria-label="Back to the chat" onClick={onClose}>
          <ChevronDown size={24} />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-center text-[1rem] font-medium">{s.title}</h1>
        <button className="tap" aria-label="Voice and speed" onClick={() => tune(true)}>
          <SlidersHorizontal size={20} />
        </button>
      </header>

      <button className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 outline-offset-[-6px] split:row-span-2 split:pb-6" onClick={() => call.current?.tap()} aria-label={`${SAYS[phase]}. ${TAP[phase]}`}>
        <span className={`block transition-[width] duration-300 ${menu ? 'w-[min(34vw,18vh)] split:w-[34vh]' : 'w-[min(74vw,38vh)] split:w-[42vh]'}`}>
          <VoiceLamp phase={phase} level={level} />
        </span>
        <span className={`${menu ? 'mt-4' : 'mt-10 split:mt-4'} text-[length:min(1.5rem,40px)] leading-tight font-semibold tracking-[-0.02em]`}>{phase === 'working' && s.step ? s.step : SAYS[phase]}</span>
        <span className="mt-2 min-h-6 text-[1rem] text-smoke">{TAP[phase]}</span>
      </button>

      {menu ? (
        <div className="max-h-[52%] flex-none overflow-y-auto overscroll-contain px-5 pb-2 split:max-h-full split:self-center">
          <h2 className="text-[1.125rem] leading-snug font-semibold tracking-[-0.012em]">{menu.question}</h2>
          {menu.context && <pre className="mt-2 font-[family-name:var(--font-term)] text-[0.8125rem] leading-[1.6] break-words whitespace-pre-wrap text-fog">{about(menu.context)}</pre>}
          <QuestionOptions s={s} menu={menu} />
        </div>
      ) : (
        <p className="mx-auto h-[6.4em] w-full max-w-[34em] flex-none overflow-hidden px-8 text-center text-[1.0625rem] leading-[1.55] text-fog split:self-center" aria-live={phase === 'problem' ? 'assertive' : 'off'}>
          {tail(said ?? '')}
        </p>
      )}

      <div className="flex flex-none items-center justify-center gap-5 pt-4 pb-[calc(28px+var(--safe-b))] split:pt-2 split:pb-[calc(12px+var(--safe-b))]">
        <button className="flex h-16 min-w-[132px] items-center justify-center gap-2.5 rounded-full bg-raise-2 px-6 text-[1.0625rem] font-medium transition-transform active:scale-[0.97]" onClick={() => (phase === 'paused' || phase === 'problem' ? call.current?.tap() : call.current?.pause())}>
          {phase === 'paused' || phase === 'problem' ? <Play size={20} fill="currentColor" aria-hidden /> : <Pause size={20} fill="currentColor" aria-hidden />}
          {phase === 'paused' || phase === 'problem' ? 'Talk' : 'Pause'}
        </button>
        <button className="flex h-16 min-w-[132px] items-center justify-center gap-2.5 rounded-full bg-flame px-6 text-[1.0625rem] font-medium text-on-flame transition-transform active:scale-[0.97]" onClick={onClose}>
          <X size={22} aria-hidden /> End
        </button>
      </div>
      <div className="sr-only" role="status">
        {SAYS[phase]}
      </div>
      <Sheet open={options} onClose={() => tune(false)} title="Voice">
        <div className="px-2">
          <h3 className="mb-2 text-[0.875rem] text-smoke">Microphone</h3>
          <MicPicker />
          <VoiceOptions />
          <button
            className="mt-4 min-h-11 text-[0.9375rem] text-fog underline decoration-smoke underline-offset-4"
            onClick={() => {
              tune(false)
              onClose()
              useStore.setState({ settings: 'voice' })
            }}
          >
            Speech to text settings
          </button>
        </div>
      </Sheet>
    </motion.div>
  )
}

/** The end of a long sentence: that's where the voice is. */
const tail = (t: string): string => (t.length > 170 ? `…${t.slice(t.indexOf(' ', t.length - 165))}` : t)
