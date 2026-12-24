import { useEffect, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Ear, EarOff, LoaderCircle, Mic, Plus, X } from 'lucide-react'
import { cleanWord, MAX_WAKE_WORDS, micOpen, PAUSE_RANGE, wakeLabel } from '@shared/wake'
import { canWake, setWakePrefs, toggleWake, useWake } from '@/lib/wake'
import { desktop } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { Group, Row, Section, Switch } from './ui'
import { Tip } from './ui/tooltip'

const title = (w: string): string => w.replace(/\b[a-z]/g, (c) => c.toUpperCase())

/**
 * The ear at the top right: the wake word on or off in one click, and what it's doing. A dot shows
 * whenever the microphone is open: steady while it waits for the word, pulsing while it hears you.
 */
export function WakeButton() {
  const on = useWake((s) => s.prefs.on)
  const words = useWake((s) => s.prefs.words)
  const st = useWake((s) => s.state)
  if (!canWake) return null
  const label = wakeLabel(st, words)
  const icon = st.phase === 'hearing' ? <Mic size={16} aria-hidden /> : st.phase === 'writing' ? <LoaderCircle size={16} className="wake-spin" aria-hidden /> : on && st.phase !== 'error' ? <Ear size={16} aria-hidden /> : <EarOff size={16} aria-hidden />
  return (
    <Tip label={on ? `${label}. Click to turn off` : `Wake word: say ${words.map((w) => `“${title(w)}”`).join(' or ')} to dictate. Click to turn on`} side="bottom">
      <button className="icon-btn no-drag relative" aria-label="Wake word" aria-pressed={on} data-on={on} data-wake={st.phase} onClick={toggleWake}>
        {icon}
        {micOpen(st.phase) && <span className="wake-dot" data-hearing={st.phase === 'hearing'} aria-hidden />}
        {st.phase === 'error' && <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-danger shadow-[0_0_0_2px_var(--color-panel)]" aria-hidden />}
      </button>
    </Tip>
  )
}

/** Says each change out loud to screen readers, and shows a pill while it's listening to you. */
export function WakeStatus() {
  const st = useWake((s) => s.state)
  const prefs = useWake((s) => s.prefs)
  const target = useStore((s) => (st.target ? s.sessions[st.target]?.name : undefined))
  const [said, setSaid] = useState('')
  // Announce changes, but not every start-up blip.
  useEffect(() => {
    if (!canWake || (st.phase === 'off' && !prefs.on && !said)) return
    const t = setTimeout(() => setSaid(st.phase === 'off' ? 'Wake word is off' : wakeLabel(st, prefs.words)), st.phase === 'starting' ? 600 : 0)
    return () => clearTimeout(t)
  }, [st.phase, st.paused.join(), st.error])
  if (!canWake) return null
  const pill = st.phase === 'hearing' || st.phase === 'writing'
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
      <AnimatePresence>
        {pill && (
          <m.div
            className="pointer-events-none fixed right-[var(--panel-w)] bottom-20 left-0 z-[60] flex justify-center px-4"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4, transition: { duration: 0.12 } }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            aria-hidden
          >
            <div className="flex max-w-[560px] items-center gap-3 rounded-full bg-raise-2 px-4 py-2.5 text-ui shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)]">
              <span className="mic-dot" />
              <span className="truncate text-chalk">{st.phase === 'writing' ? 'Writing it down…' : target ? `Listening · to @${target}` : 'Listening…'}</span>
              {st.phase === 'hearing' && <span className="flex-none text-smoke">{prefs.pauseSends ? 'Pause to send · “cancel” to drop' : '“Send” to send · pause to type it in'}</span>}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </>
  )
}

/** Settings → Voice → Wake word. */
export function WakeSettings() {
  const p = useWake((s) => s.prefs)
  const st = useWake((s) => s.state)
  const ready = useStore((s) => !!s.hub?.options.voice?.ready)
  const [draft, setDraft] = useState('')
  const [problem, setProblem] = useState('')
  if (!canWake) return null
  const add = (): void => {
    const w = cleanWord(draft)
    if (!w) return setProblem('Use a word or two, letters only, not one you say all the time.')
    if (p.words.includes(w)) return setProblem('It’s already on the list.')
    if (p.words.length >= MAX_WAKE_WORDS) return setProblem(`Up to ${MAX_WAKE_WORDS} words.`)
    setWakePrefs({ words: [...p.words, w] })
    setDraft('')
    setProblem('')
  }
  return (
    <Section
      title="Wake word"
      hint="Say the word, then talk: no key to hold. Spotting the word happens on this computer, and nothing it hears leaves it. Only what you say after the word goes to speech to text, the same as push-to-talk."
    >
      <div className="flex flex-col gap-4">
        <Group>
          <Row label="Listen for the wake word" hint={p.on ? wakeLabel(st, p.words) : 'Off. The microphone stays closed.'} hintTone={st.phase === 'error' ? 'danger' : undefined}>
            <Switch on={p.on} onChange={(on) => setWakePrefs({ on })} />
          </Row>
          <Row label="Words" hint="Two or three syllables work best. Say one, then what you want typed.">
            <ul className="flex flex-wrap gap-1.5" aria-label="Wake words">
              {p.words.map((w) => (
                <li key={w} className="flex h-8 items-center gap-1 rounded-full bg-raise-2 ps-3 pe-1 text-meta text-chalk">
                  {title(w)}
                  <button className="grid h-6 w-6 place-items-center rounded-full text-fog hover:bg-raise hover:text-chalk disabled:opacity-40" aria-label={`Remove ${title(w)}`} disabled={p.words.length < 2} onClick={() => setWakePrefs({ words: p.words.filter((x) => x !== w) })}>
                    <X size={13} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </Row>
          <div>
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                add()
              }}
            >
              <label htmlFor="wake-add" className="sr-only">
                Add a wake word
              </label>
              <input id="wake-add" className="field !h-9 max-w-[16rem] flex-1 !text-ui" placeholder="Add a word" autoComplete="off" spellCheck={false} value={draft} onChange={(e) => (setDraft(e.target.value), setProblem(''))} aria-describedby={problem ? 'wake-add-problem' : undefined} />
              <button className="btn !h-9" disabled={!draft.trim()}>
                <Plus size={14} aria-hidden /> Add
              </button>
            </form>
            {problem && (
              <p id="wake-add-problem" className="mt-2 text-meta text-danger" role="alert">
                {problem}
              </p>
            )}
          </div>
        </Group>
        <Group>
          <Row label="Pause length" hint={`Stop talking this long and it's done: ${(p.pauseMs / 1000).toFixed(1)} s.`}>
            <input type="range" className="w-40 accent-[var(--color-flame)]" min={PAUSE_RANGE.min} max={PAUSE_RANGE.max} step={100} value={p.pauseMs} aria-label="Pause length" aria-valuetext={`${(p.pauseMs / 1000).toFixed(1)} seconds`} onChange={(e) => setWakePrefs({ pauseMs: Number(e.target.value) })} />
          </Row>
          <Row label="A pause sends it" hint="Off: a pause types it in, and saying “send” at the end sends it. “Cancel” drops it either way.">
            <Switch on={p.pauseSends} onChange={(pauseSends) => setWakePrefs({ pauseSends })} />
          </Row>
          <Row label="Strictness" hint="Higher hears the word less often by mistake, but you may need to say it clearly.">
            <Strictness value={p.strictness} />
          </Row>
          <Row label="Sounds" hint="A soft chime when it starts and stops listening to you.">
            <Switch on={p.sound} onChange={(sound) => setWakePrefs({ sound })} />
          </Row>
        </Group>
        <p className="text-body leading-relaxed text-smoke">
          {ready
            ? 'After the word, what you say is recorded on this computer and written down by the speech server below. '
            : desktop?.platform === 'win32'
              ? 'There’s no speech server below, so after the word it uses Windows voice typing, which works only while Switchboard is in front. Add a server to use it from anywhere. '
              : 'After the word, what you say needs the speech server below to be written down. '}
          It pauses while push-to-talk is held, while the screen is locked or shared, and while the computer sleeps.
        </p>
      </div>
    </Section>
  )
}

/** Each change starts the spotter again, so it's kept until the slider is let go. */
function Strictness({ value }: { value: number }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = (): void => void (v !== value && setWakePrefs({ strictness: v }))
  return (
    <input
      type="range"
      className="w-40 accent-[var(--color-flame)]"
      min={0.1}
      max={0.9}
      step={0.05}
      value={v}
      aria-label="Strictness"
      aria-valuetext={v < 0.35 ? 'Eager' : v > 0.65 ? 'Strict' : 'Balanced'}
      onChange={(e) => setV(Number(e.target.value))}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  )
}
