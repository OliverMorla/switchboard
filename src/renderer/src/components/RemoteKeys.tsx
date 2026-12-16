import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { CornerDownLeft, Delete, Mic, Square } from 'lucide-react'
import type { ScreenInput } from '@shared/protocol'
import { scancodeOf } from '@shared/stream'
import { toast } from '@/lib/store'
import { listen, type Listening } from '@/lib/voice'

type Send = (e: ScreenInput) => void

/** Hold a key this long before it repeats, then repeat this often (faster after a few). */
const REPEAT_AFTER_MS = 420
const REPEAT_MS = [90, 40] as const
/** Pressed shorter than this, the talk button stays on until you pause; held longer, until you let go. */
const HOLD_MS = 350
const ARMED_MS = 2500

/** Talk instead of typing: what you say is typed on the computer. */
function useTalk(send: Send): { on: boolean; heard: string; writing: boolean; press: () => void; release: () => void } {
  const [on, setOn] = useState(false)
  const [heard, setHeard] = useState('')
  const [writing, setWriting] = useState(false)
  const ear = useRef<Listening | null>(null)
  const since = useRef(0)
  useEffect(() => () => ear.current?.cancel(), [])
  const press = (): void => {
    if (ear.current) return ear.current.finish()
    since.current = performance.now()
    const l = (ear.current = listen({ onText: setHeard, onWriting: () => setWriting(true) }))
    setOn(true)
    l.text
      .then((t) => t && send({ k: 'text', s: t }))
      .catch((e: Error) => toast(e.message, 'error'))
      .finally(() => {
        ear.current = null
        since.current = 0
        setOn(false)
        setHeard('')
        setWriting(false)
      })
  }
  const release = (): void => {
    if (since.current && performance.now() - since.current > HOLD_MS) ear.current?.finish()
  }
  return { on, heard, writing, press, release }
}

/**
 * The keys a touch screen needs, without an on-screen keyboard over the picture. Held sideways they sit
 * in the black bars beside it (two at each corner, clear of the phone's camera); upright, below it.
 */
export function QuickKeys({ send }: { send: Send }) {
  const talk = useTalk(send)
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), ARMED_MS)
    return () => clearTimeout(t)
  }, [armed])
  const key = (k: string, mods?: ('ctrl' | 'alt')[]) => (): void => send({ k: 'key', key: k, ...(mods && { mods }) })
  return (
    <motion.div
      role="toolbar"
      aria-label="Keys"
      className="rk"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={{ duration: 0.18 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="rk-side">
        <button
          className="rk-key"
          data-on={armed}
          aria-label={armed ? 'Close the window: tap again' : 'Alt F4, closes the window'}
          onClick={() => {
            // Closing the wrong window loses work, and this is a thumb's width from Alt Tab.
            if (armed) key('F4', ['alt'])()
            setArmed(!armed)
          }}
        >
          {armed ? 'Close?' : 'Alt F4'}
        </button>
        <button className="rk-key" aria-label="Alt Tab, the previous window" onClick={key('Tab', ['alt'])}>
          Alt Tab
        </button>
        <span className="rk-gap" />
        <button className="rk-key" aria-label="Control C, copy" onClick={key('c', ['ctrl'])}>
          Ctrl C
        </button>
        <button className="rk-key" aria-label="Control V, paste" onClick={key('v', ['ctrl'])}>
          Ctrl V
        </button>
      </div>
      <div className="rk-side">
        <button className="rk-key" onClick={key('a', ['ctrl'])}>
          Select all
        </button>
        <button
          className="rk-key"
          data-on={talk.on}
          aria-label={talk.on ? 'Stop talking' : 'Talk instead of typing'}
          aria-pressed={talk.on}
          onPointerDown={talk.press}
          onPointerUp={talk.release}
          onPointerCancel={talk.release}
          onClick={(e) => e.detail === 0 && talk.press()}
        >
          {talk.on ? <Square size={16} fill="currentColor" /> : <Mic size={20} />}
        </button>
        <span className="rk-gap" />
        <Repeat label="Backspace. Hold to keep deleting" press={key('Backspace')}>
          <Delete size={20} />
        </Repeat>
        <button className="rk-key" aria-label="Enter" onClick={key('Enter')}>
          <CornerDownLeft size={20} />
        </button>
      </div>
      <AnimatePresence>
        {talk.on && (
          <motion.p key="heard" className="rk-heard glass" role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {talk.writing ? 'Writing it down…' : talk.heard.slice(-140) || 'Listening…'}
          </motion.p>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

function Repeat({ label, press, children }: { label: string; press: () => void; children: React.ReactNode }) {
  const timer = useRef<number | undefined>(undefined)
  const stop = (): void => window.clearTimeout(timer.current)
  useEffect(() => stop, [])
  return (
    <button
      className="rk-key"
      aria-label={label}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        stop()
        press()
        let n = 0
        const again = (): void => {
          press()
          timer.current = window.setTimeout(again, REPEAT_MS[n++ < 8 ? 0 : 1])
        }
        timer.current = window.setTimeout(again, REPEAT_AFTER_MS)
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      // Pointer presses are sent on the way down; this is for a screen reader's tap.
      onClick={(e) => e.detail === 0 && press()}
    >
      {children}
    </button>
  )
}

const MODIFIER = /^(Control|Alt|Shift|Meta)/
/** A key whose release never arrived doesn't repeat for ever. */
const MAX_REPEATS = 250

/**
 * A real keyboard on a touch device (a pocket Bluetooth one, say): its keys go to the computer, with
 * nothing to tap first and no on-screen keyboard. Returns whether one has been used. Ctrl+Alt+Shift
 * hands the keys back to this device, and again to the computer.
 */
export function useRealKeyboard(on: boolean, send: Send): boolean {
  const [used, setUsed] = useState(false)
  const sendRef = useRef(send)
  sendRef.current = send
  const hit = useCallback((sc: { sc: number; ext: boolean }, down: boolean) => sendRef.current({ k: 'kb', sc: sc.sc, ext: sc.ext, down }), [])
  useEffect(() => {
    if (!on) return
    const held = new Set<string>()
    let timer = 0
    let aside = false
    // ⌘ works as Ctrl, as on the Apple keyboard it's on; on its own it's the Windows key.
    let command: 'alone' | 'used' | null = null
    const still = (): void => window.clearTimeout(timer)
    const releaseAll = (): void => {
      still()
      command = null
      for (const code of held) hit(scancodeOf(code)!, false)
      held.clear()
    }
    const elsewhere = (e: KeyboardEvent): boolean => aside || (e.target instanceof Element && !!e.target.closest('input,select,textarea,[role="dialog"]'))
    const down = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.altKey && e.shiftKey && MODIFIER.test(e.code)) {
        releaseAll()
        aside = !aside
        return toast(aside ? 'Your keyboard works on this device now. Ctrl+Alt+Shift gives it back to the computer.' : 'Your keyboard types on the computer.')
      }
      if (elsewhere(e) || e.isComposing) return
      const k = scancodeOf(e.code)
      if (!k && !e.key) return
      e.preventDefault()
      e.stopPropagation()
      setUsed(true)
      if (e.key === 'Meta') {
        command ??= 'alone'
        return
      }
      if (e.metaKey) {
        // Apple devices don't say when a key pressed with ⌘ is let go, so it's sent as one tap.
        command = 'used'
        const letter = /^Key([A-Z])$/.exec(e.code)?.[1]?.toLowerCase() ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? e.key
        return sendRef.current({ k: 'key', key: letter, mods: ['ctrl', ...(e.shiftKey ? (['shift'] as const) : []), ...(e.altKey ? (['alt'] as const) : [])] })
      }
      // A keyboard that doesn't say which key it was still says what it types.
      if (!k) return sendRef.current(e.key.length === 1 ? { k: 'text', s: e.key } : { k: 'key', key: e.key })
      held.add(e.code)
      hit(k, true)
      still()
      if (MODIFIER.test(e.code) || e.repeat) return
      // Not every phone repeats a held key, and the computer doesn't repeat one sent to it.
      let n = 0
      const again = (): void => {
        if (++n > MAX_REPEATS) return
        hit(k, true)
        timer = window.setTimeout(again, REPEAT_MS[1])
      }
      timer = window.setTimeout(again, REPEAT_AFTER_MS)
    }
    const up = (e: KeyboardEvent): void => {
      if (e.key === 'Meta') {
        if (command === 'alone') sendRef.current({ k: 'key', key: 'Escape', mods: ['ctrl'] })
        command = null
        return
      }
      if (!held.delete(e.code)) return
      e.preventDefault()
      e.stopPropagation()
      if (!MODIFIER.test(e.code)) still()
      hit(scancodeOf(e.code)!, false)
    }
    const hidden = (): void => void (document.hidden && releaseAll())
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', releaseAll)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      releaseAll()
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', releaseAll)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [on, hit])
  return used
}

/** What the hidden field always holds, so the phone's Backspace has something to delete (iOS says nothing about Backspace in an empty field). */
const KEEP = '\u200b'

/**
 * Typing with the phone's own keyboard. A field the computer's keys come out of: each letter, space,
 * Backspace and Return is sent as it's typed, and the field is emptied again. Focused straight from
 * a tap (`TypeIn.open`), which is the only way iOS shows its keyboard. Autocorrect and capitals are
 * off, since a correction would arrive as extra keys. `onOpen` says whether the keyboard is up.
 */
export function TypeIn({ send, host, field, onOpen }: { send: Send; host: string; field: React.RefObject<HTMLInputElement | null>; onOpen: (on: boolean) => void }) {
  const sendRef = useRef(send)
  sendRef.current = send
  useEffect(() => {
    const el = field.current
    if (!el) return
    const reset = (): void => {
      el.value = KEEP
      el.setSelectionRange(KEEP.length, KEEP.length)
    }
    reset()
    const before = (e: InputEvent): void => {
      // Letters made by composing (Japanese, Chinese, some Android keyboards) arrive when it ends.
      if (e.isComposing || e.inputType === 'insertCompositionText') return
      e.preventDefault()
      if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText' || e.inputType === 'insertFromPaste') {
        const s = e.data ?? e.dataTransfer?.getData('text/plain') ?? ''
        if (s) sendRef.current({ k: 'text', s })
      } else if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteWordBackward') sendRef.current({ k: 'key', key: 'Backspace', ...(e.inputType === 'deleteWordBackward' && { mods: ['ctrl'] }) })
      else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') sendRef.current({ k: 'key', key: 'Enter' })
      reset()
    }
    const composed = (e: CompositionEvent): void => {
      if (e.data) sendRef.current({ k: 'text', s: e.data })
      reset()
    }
    // Return in a one-line field is a key, not an input.
    const down = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape' || e.key.startsWith('Arrow')) {
        e.preventDefault()
        sendRef.current({ k: 'key', key: e.key })
      }
    }
    el.addEventListener('beforeinput', before)
    el.addEventListener('compositionend', composed)
    el.addEventListener('keydown', down)
    el.addEventListener('input', reset)
    return () => {
      el.removeEventListener('beforeinput', before)
      el.removeEventListener('compositionend', composed)
      el.removeEventListener('keydown', down)
      el.removeEventListener('input', reset)
    }
  }, [field])
  return (
    <input
      ref={field}
      aria-label={`Type on ${host}`}
      // Off screen but focusable: iOS opens its keyboard only for a field that can be seen as focused.
      className="pointer-events-none fixed top-0 left-0 h-px w-px opacity-0"
      type="text"
      inputMode="text"
      enterKeyHint="send"
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      spellCheck={false}
      onFocus={() => onOpen(true)}
      onBlur={() => onOpen(false)}
    />
  )
}
