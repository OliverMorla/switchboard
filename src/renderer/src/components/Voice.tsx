import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { hub } from '@/lib/client'
import { desktop, isMac } from '@/lib/platform'
import { micId } from '@/lib/mic'
import { toast, useStore } from '@/lib/store'
import { earKind, listen, type Listening as Ear } from '@/lib/voice'

const HOLD_MS = 220

interface Recognition {
  continuous: boolean
  interimResults: boolean
  lang: string
  start(): void
  stop(): void
  abort(): void
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
type RecognitionCtor = new () => Recognition
const Speech = (window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: RecognitionCtor }).webkitSpeechRecognition

/** Browsers (phones, Chrome on another computer) can transcribe; the desktop app uses the OS's voice typing. */
export const canDictate = !!desktop || !!Speech

let rec: Recognition | null = null
let target: string | null = null
let finalText = ''
let viaOs = false
let recording: Ear | null = null
const setInterim = (t: string): void => interimListeners.forEach((l) => l(t))
const interimListeners = new Set<(t: string) => void>()

/** Start listening for the line `id`. */
export async function startDictation(id: string | null): Promise<void> {
  if (!id) return toast('Open a line to dictate into it.', 'error')
  if (useStore.getState().listening) return
  target = id
  finalText = ''
  if (desktop && earKind() === 'record' && micId()) {
    // A microphone was picked here: Windows voice typing would listen to another one.
    const l = (recording = listen({ onWriting: () => setInterim('Writing it down…') }))
    useStore.setState({ listening: true })
    return void l.text
      .then((t) => t && target && hub.input(target, t))
      .catch((e: Error) => toast(e.message, 'error'))
      .finally(() => {
        recording = null
        setInterim('')
        useStore.setState({ listening: false })
      })
  }
  if (desktop) {
    // Windows voice typing (Win+H) types straight into the focused terminal.
    viaOs = await desktop.dictate()
    if (viaOs) return useStore.setState({ listening: true })
    return toast(isMac ? 'Use macOS Dictation here: press Fn twice, or the key set in System Settings → Keyboard.' : 'Voice typing isn’t available on this computer.')
  }
  if (!Speech) return toast('This browser can’t transcribe speech. Use the microphone on your keyboard instead.', 'error')
  rec = new Speech()
  rec.continuous = true
  rec.interimResults = true
  rec.lang = navigator.language || 'en-US'
  rec.onresult = (e) => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!
      if (r.isFinal) finalText += r[0].transcript
      else interim += r[0].transcript
    }
    setInterim((finalText + interim).trim())
  }
  rec.onerror = (e) => {
    if (e.error !== 'aborted' && e.error !== 'no-speech') toast(e.error === 'not-allowed' ? 'Allow the microphone to dictate.' : `Voice typing stopped: ${e.error}`, 'error')
  }
  rec.onend = () => {
    const text = finalText.trim()
    if (text && target) hub.input(target, text)
    rec = null
    setInterim('')
    useStore.setState({ listening: false })
  }
  try {
    rec.start()
    useStore.setState({ listening: true })
  } catch {
    rec = null
  }
}

export function stopDictation(): void {
  if (!useStore.getState().listening) return
  if (recording) return recording.finish()
  if (viaOs) {
    viaOs = false
    void desktop?.dictate()
    useStore.setState({ listening: false })
    return
  }
  rec?.stop()
}

/** Hold the voice key (Right Alt by default) to dictate into the focused line. */
export function usePushToTalk(): void {
  const key = useStore((s) => s.voiceKey)
  useEffect(() => {
    if (key === 'off') return
    let timer: ReturnType<typeof setTimeout> | undefined
    let held = false
    const down = (e: KeyboardEvent): void => {
      if (e.code === key) {
        if (e.repeat || timer || held) return
        timer = setTimeout(() => {
          timer = undefined
          held = true
          const st = useStore.getState()
          void startDictation(st.panes[st.focused] ?? null)
        }, HOLD_MS)
        return
      }
      // Another key while it's down: it's a shortcut (or AltGr), not push-to-talk.
      if (timer) clearTimeout(timer)
      timer = undefined
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code !== key) return
      if (timer) clearTimeout(timer)
      timer = undefined
      if (held) {
        held = false
        e.preventDefault()
        stopDictation()
      }
    }
    const blur = (): void => {
      if (held) stopDictation()
      held = false
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', blur)
    }
  }, [key])
}

/** The "listening" pill, with what's been heard so far. */
export function Listening() {
  const on = useStore((s) => s.listening)
  const [text, setText] = useState('')
  useEffect(() => {
    interimListeners.add(setText)
    return () => void interimListeners.delete(setText)
  }, [])
  return (
    <AnimatePresence>
      {on && (
        <motion.div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed right-[var(--panel-w)] bottom-20 left-0 z-[60] flex justify-center px-4"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4, transition: { duration: 0.12 } }}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        >
          <div className="flex max-w-[520px] items-center gap-3 rounded-full bg-raise-2 px-4 py-2.5 text-[0.8125rem] shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)]">
            <span className="mic-dot" aria-hidden />
            <span className="truncate text-chalk">{text || (viaOs ? 'Listening with Windows voice typing' : 'Listening…')}</span>
            <span className="flex-none text-smoke">Release to stop</span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
