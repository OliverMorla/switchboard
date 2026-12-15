import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, Delete, Lock } from 'lucide-react'
import type { PersonInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { isTouch } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { PasskeySignIn } from './Passkeys'

const ease = [0.23, 1, 0.32, 1] as const

export function Avatar({ p, size = 28, className = '' }: { p: Pick<PersonInfo, 'name' | 'color'>; size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={`person-face grid flex-none place-items-center rounded-full font-semibold ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.42,
        color: p.color,
        background: `color-mix(in oklab, ${p.color} 16%, var(--color-raise))`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${p.color} 38%, transparent)`
      }}
    >
      {p.name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

/** "Who's working?" Shown when several people share this computer. */
export function PeoplePicker() {
  const people = useStore((s) => s.people)
  const host = useStore((s) => s.hub?.hostname)
  const [pin, setPin] = useState<PersonInfo | null>(null)
  const reduce = useReducedMotion()

  const choose = (p: PersonInfo): void => (p.hasPin ? setPin(p) : hub.signIn(p.id))

  return (
    <div className="flex h-full flex-col items-center justify-center px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <AnimatePresence mode="wait" initial={false}>
        {pin ? (
          <PinEntry key="pin" person={pin} back={() => setPin(null)} />
        ) : (
          <motion.div
            key="list"
            className="flex flex-col items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
          >
            <h1 className="text-center text-[26px] font-semibold tracking-[-0.025em] text-chalk sm:text-[30px]">Who’s working?</h1>
            <p className="mt-2 text-center text-[14px] text-fog">{host ? `Profiles on ${host}` : 'Pick your profile'}</p>
            <ul className="mt-10 flex max-w-[640px] flex-wrap justify-center gap-x-6 gap-y-7 sm:gap-x-9">
              {people.map((p, i) => (
                <motion.li
                  key={p.id}
                  initial={reduce ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.32, delay: 0.04 + i * 0.045, ease }}
                >
                  <button className="person-tile" onClick={() => choose(p)} autoFocus={i === 0 && !isTouch}>
                    <Avatar p={p} size={76} className="person-face" />
                    <span className="flex items-center gap-1.5 text-[14px] text-fog">
                      {p.name}
                      {p.hasPin && <Lock size={11} className="text-smoke" aria-label="Has a PIN" />}
                    </span>
                  </button>
                </motion.li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function PinEntry({ person, back }: { person: PersonInfo; back: () => void }) {
  const pinError = useStore((s) => s.pinError)
  const [passkeyError, setPasskeyError] = useState<string | null>(null)
  const error = passkeyError ?? pinError
  const [digits, setDigits] = useState('')
  const [shake, setShake] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!pinError) return
    setShake((n) => n + 1)
    setDigits('')
  }, [pinError])

  const submit = (v: string): void => {
    if (v.length >= 4) hub.signIn(person.id, v)
  }
  const push = (d: string): void => {
    const v = (digits + d).slice(0, 8)
    setDigits(v)
    setPasskeyError(null)
    useStore.setState({ pinError: null })
  }

  return (
    <motion.div
      className="flex w-full max-w-[300px] flex-col items-center"
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.22, ease }}
    >
      <button className="icon-btn mb-6 self-start" aria-label="Back to profiles" onClick={back}>
        <ArrowLeft size={16} />
      </button>
      <Avatar p={person} size={64} />
      <h1 className="mt-4 text-[20px] font-semibold tracking-[-0.02em]">{person.name}</h1>
      <PasskeySignIn person={person} onError={setPasskeyError} />
      <p className={`min-h-5 text-center leading-snug ${person.passkeys ? 'mt-4 text-[14px]' : 'mt-1 text-[13px]'}`} role="alert" aria-live="assertive">
        {error ? <span className="text-danger">{error}</span> : <span className="text-fog">{person.passkeys ? 'Or enter your PIN' : 'Enter your PIN'}</span>}
      </p>
      <motion.div
        key={shake}
        className="mt-5 flex h-4 items-center gap-3"
        animate={shake ? { x: [0, -8, 7, -5, 3, 0] } : undefined}
        transition={{ duration: 0.36, ease: 'easeOut' }}
        onClick={() => input.current?.focus()}
      >
        {Array.from({ length: Math.max(4, digits.length) }, (_, i) => (
          <span key={i} className="pin-dot" data-on={i < digits.length} />
        ))}
      </motion.div>
      <input
        ref={input}
        autoFocus={!isTouch}
        inputMode="numeric"
        autoComplete="off"
        aria-label={`PIN for ${person.name}`}
        className="sr-only"
        value={digits}
        onChange={(e) => {
          setDigits(e.target.value.replace(/\D/g, '').slice(0, 8))
          setPasskeyError(null)
          useStore.setState({ pinError: null })
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit(digits)
          if (e.key === 'Escape') back()
        }}
      />
      <div className="mt-8 grid w-full grid-cols-3 gap-2.5" aria-hidden={!isTouch}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} className="pin-key" tabIndex={-1} onClick={() => push(d)}>
            {d}
          </button>
        ))}
        <button className="pin-key !text-[13px] !text-fog" tabIndex={-1} onClick={() => setDigits((v) => v.slice(0, -1))} aria-label="Delete">
          <Delete size={18} className="mx-auto" />
        </button>
        <button className="pin-key" tabIndex={-1} onClick={() => push('0')}>
          0
        </button>
        <button className="pin-key ![background:var(--flame)] !text-[14px] !font-semibold !text-on-flame" tabIndex={-1} disabled={digits.length < 4} onClick={() => submit(digits)}>
          Open
        </button>
      </div>
    </motion.div>
  )
}
