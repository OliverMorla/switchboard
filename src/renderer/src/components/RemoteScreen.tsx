import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, ChevronUp, CornerDownLeft, Expand, Keyboard, Mic, Minimize, Monitor, MousePointerClick, X } from 'lucide-react'
import type { ScreenInput } from '@shared/protocol'
import { hub } from '@/lib/client'
import { deviceInfo } from '@/lib/device'
import { useStore } from '@/lib/store'

const ease = [0.23, 1, 0.32, 1] as const
const TAP_MS = 240
const SLOP = 7
const HOLD_MS = 480
/** The expanded toolbar folds away after this long untouched. */
const BAR_IDLE_MS = 5000

interface Recognition {
  continuous: boolean
  interimResults: boolean
  lang: string
  start(): void
  stop(): void
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onend: (() => void) | null
}
const Speech = (window as unknown as { webkitSpeechRecognition?: new () => Recognition; SpeechRecognition?: new () => Recognition }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition

/** Hold to talk: what you say is typed on the computer when you let go. */
function useHoldToTalk(send: (e: ScreenInput) => void): { listening: boolean; talk: (on: boolean) => void } {
  const [listening, setListening] = useState(false)
  const rec = useRef<Recognition | null>(null)
  const talk = (on: boolean): void => {
    if (!Speech) return
    if (!on) return rec.current?.stop()
    const r = new Speech()
    let said = ''
    r.continuous = true
    r.interimResults = false
    r.lang = navigator.language || 'en-US'
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i]!.isFinal) said += e.results[i]![0].transcript
    }
    r.onend = () => {
      setListening(false)
      if (said.trim()) send({ k: 'text', s: said.trim() })
    }
    rec.current = r
    try {
      r.start()
      setListening(true)
    } catch {
      setListening(false)
    }
  }
  return { listening, talk }
}

/** The hub computer's screen on a phone: a live picture, a trackpad, voice typing, and a keyboard if you need one. */
export function RemoteScreen() {
  const st = useStore((s) => s.screen)
  return <AnimatePresence>{st?.open && <Viewer key="screen" />}</AnimatePresence>
}

function Viewer() {
  const st = useStore((s) => s.screen)!
  const host = useStore((s) => s.hub?.hostname ?? 'the computer')
  const img = useRef<HTMLImageElement>(null)
  const [hasFrame, setHasFrame] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const [portrait, setPortrait] = useState(() => matchMedia('(orientation: portrait)').matches)
  const control = st.control
  const send = useCallback((e: ScreenInput): void => {
    if (control) hub.screenInput(e)
  }, [control])

  // Frames arrive as JPEGs; show each, then ask for the next.
  useEffect(() => {
    let url = ''
    hub.onFrame = (blob) => {
      const next = URL.createObjectURL(blob)
      const el = img.current
      if (!el) return URL.revokeObjectURL(next)
      el.onload = () => {
        if (url) URL.revokeObjectURL(url)
        url = next
        setHasFrame(true)
        hub.screenAck()
      }
      el.src = next
    }
    return () => {
      hub.onFrame = null
      if (url) URL.revokeObjectURL(url)
    }
  }, [])

  useEffect(() => {
    const m = matchMedia('(orientation: portrait)')
    const on = (): void => setPortrait(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])

  const stop = (): void => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    hub.screenStop()
  }
  const waiting = !st.viewing && !st.error
  const voice = useHoldToTalk(send)
  const displays = st.displays ?? []
  const at = displays.findIndex((d) => d.id === st.display)
  const nextDisplay = (): void => {
    if (displays.length < 2) return
    setHasFrame(false)
    hub.screenPick(displays[(at + 1) % displays.length]!.id)
  }

  // The controls live in a glass pill over the screen; tap it to open the toolbar. It folds away
  // after a few seconds, unless you're typing or talking.
  const root = useRef<HTMLDivElement>(null)
  const [bar, setBar] = useState(false)
  const [touched, setTouched] = useState(0)
  const poke = (): void => setTouched(Date.now())
  useEffect(() => {
    if (!bar || keyboard || voice.listening) return
    const t = setTimeout(() => setBar(false), BAR_IDLE_MS)
    return () => clearTimeout(t)
  }, [bar, keyboard, voice.listening, touched])

  // Browsers that can (Android, iPad) hide their own bars too.
  const canFull = typeof document !== 'undefined' && !!document.fullscreenEnabled
  const [full, setFull] = useState(false)
  useEffect(() => {
    const on = (): void => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', on)
    return () => {
      document.removeEventListener('fullscreenchange', on)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])
  const toggleFull = (): void => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void root.current?.requestFullscreen({ navigationUI: 'hide' }).catch(() => {})
  }

  const live = st.control && st.viewing
  const pick = displays[at] ?? displays.find((d) => d.primary) ?? displays[0]
  const shared = useMemo(() => ({ w: pick?.width || 1920, h: pick?.height || 1080 }), [pick?.width, pick?.height])
  const status = st.viewing ? (st.control ? host : `${host} · view only`) : 'Connecting…'

  return (
    <motion.div
      ref={root}
      className="fixed inset-0 z-[55] flex flex-col bg-black"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      transition={{ duration: 0.2, ease }}
    >
      <Trackpad send={send} control={live} img={img} size={shared} dismiss={() => (bar ? (setBar(false), true) : false)}>
        <img ref={img} alt={`${host}’s screen`} className={`max-h-full max-w-full select-none object-contain transition-opacity duration-200 ${hasFrame && st.viewing ? 'opacity-100' : 'opacity-0'}`} draggable={false} />
        {(waiting || st.error) && (
          <div className="absolute inset-0 grid place-items-center p-8 text-center">
            <div className="max-w-[320px]">
              {st.error ? (
                <>
                  <p className="text-[15px] text-chalk">{st.error}</p>
                  <div className="mt-5 flex justify-center gap-2">
                    <button className="btn" onClick={stop}>
                      Close
                    </button>
                    <button className="btn btn-primary" onClick={() => hub.screenStart(deviceInfo())}>
                      Try again
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="spinner mx-auto mb-4 block" />
                  <p className="text-[15px] text-chalk">Waiting for {host}</p>
                  <p className="mt-1.5 text-[13px] text-fog">The first time, allow this device on the computer.</p>
                </>
              )}
            </div>
          </div>
        )}
      </Trackpad>

      <div className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top)+8px)] z-10 flex justify-center px-2">
        <motion.div
          layout
          className="glass pointer-events-auto flex max-w-full items-center overflow-x-auto rounded-full p-1 [scrollbar-width:none]"
          style={{ borderRadius: 999 }}
          transition={{ duration: 0.24, ease }}
          onPointerDown={poke}
          role="toolbar"
          aria-label="Screen controls"
        >
          {!bar ? (
            <motion.button
              key="pill"
              layout="position"
              className="flex h-9 min-w-0 items-center gap-2 rounded-full pr-2.5 pl-3 text-[12.5px] font-medium"
              aria-expanded={false}
              aria-label={`${status}. Show controls`}
              onClick={() => (setBar(true), poke())}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
            >
              <span className={`h-2 w-2 flex-none rounded-full ${st.viewing ? 'bg-success' : 'bg-white/50'}`} />
              <span className="max-w-[42vw] truncate">{status}</span>
              <ChevronDown size={15} className="flex-none opacity-80" aria-hidden />
            </motion.button>
          ) : (
            <motion.div key="bar" className="flex items-center min-[401px]:gap-0.5" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16, delay: 0.06 }}>
              <button className="glass-btn" aria-expanded aria-label="Hide controls" onClick={() => setBar(false)}>
                <ChevronUp size={18} />
              </button>
              {displays.length > 1 && st.viewing && (
                <button className="glass-btn min-[401px]:!inline-flex min-[401px]:!w-auto items-center gap-1.5 text-[12.5px] font-medium tabular-nums min-[401px]:px-3" onClick={nextDisplay}>
                  <Monitor size={17} aria-hidden />
                  <span className="max-[400px]:sr-only">
                    <span className="sr-only">Monitor </span>
                    {Math.max(1, at + 1)}/{displays.length}
                    <span className="sr-only">, show the next one</span>
                  </span>
                </button>
              )}
              {canFull && (
                <button className="glass-btn" aria-label={full ? 'Leave full screen' : 'Full screen'} aria-pressed={full} onClick={toggleFull}>
                  {full ? <Minimize size={17} /> : <Expand size={17} />}
                </button>
              )}
              {live && Speech && (
                <button
                  className="glass-btn"
                  data-on={voice.listening}
                  aria-label="Hold to talk: types what you say"
                  onPointerDown={() => voice.talk(true)}
                  onPointerUp={() => voice.talk(false)}
                  onPointerCancel={() => voice.talk(false)}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  <Mic size={18} />
                </button>
              )}
              {live && (
                <>
                  <button className="glass-btn" aria-label="Enter" onClick={() => send({ k: 'key', key: 'Enter' })}>
                    <CornerDownLeft size={17} />
                  </button>
                  <button className="glass-btn" aria-label="Right click" onClick={() => send({ k: 'click', b: 'right' })}>
                    <MousePointerClick size={18} />
                  </button>
                  <button className="glass-btn" data-on={keyboard} aria-label="Keyboard" aria-pressed={keyboard} onClick={() => setKeyboard((v) => !v)}>
                    <Keyboard size={18} />
                  </button>
                </>
              )}
              <button className="glass-btn is-stop ml-1" aria-label="Stop" onClick={stop}>
                <X size={15} />
                <span className="max-[400px]:sr-only">Stop</span>
              </button>
            </motion.div>
          )}
        </motion.div>
      </div>

      <AnimatePresence>{portrait && st.viewing && <Hint key="hint" />}</AnimatePresence>
      <AnimatePresence initial={false}>{keyboard && st.control && <KeyPanel key="keys" send={send} />}</AnimatePresence>
    </motion.div>
  )
}

function Hint() {
  const [show, setShow] = useState(true)
  useEffect(() => {
    const t = setTimeout(() => setShow(false), 3500)
    return () => clearTimeout(t)
  }, [])
  if (!show) return null
  return (
    <motion.div
      className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top)+72px)] flex justify-center"
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
    >
      <span className="rounded-full bg-raise-2/95 px-3.5 py-1.5 text-[12.5px] text-fog shadow-[0_0_0_1px_var(--color-rail-2)]">Turn your phone sideways for a bigger view</span>
    </motion.div>
  )
}

/**
 * Trackpad gestures: drag moves the pointer, tap clicks, two-finger drag scrolls,
 * two-finger tap right-clicks, press and hold drags.
 *
 * The pointer is drawn here, on the phone, and follows your finger every screen refresh; the
 * computer is told the same spot (once per frame, as an absolute position) and draws its own
 * pointer there when the next picture arrives. Without this the pointer only moved as fast as
 * pictures came back, a few times a second over a phone connection.
 */
function Trackpad({
  send,
  control,
  dismiss,
  img,
  size,
  children
}: {
  send: (e: ScreenInput) => void
  control: boolean
  dismiss: () => boolean
  img: React.RefObject<HTMLImageElement | null>
  /** The shared monitor in physical pixels: how far a swipe moves the pointer. */
  size: { w: number; h: number }
  children: React.ReactNode
}) {
  const pad = useRef<HTMLDivElement>(null)
  const dot = useRef<HTMLDivElement>(null)
  const pts = useRef(new Map<number, { x: number; y: number; t: number }>())
  const g = useRef({ start: 0, moved: false, max: 0, sx: 0, sy: 0, acc: { x: 0, y: 0 }, scroll: 0, dragging: false, hold: 0 as unknown as ReturnType<typeof setTimeout> })
  /** The pointer, as fractions of the shared monitor; `known` once the computer said where it is. */
  const cur = useRef({ x: 0.5, y: 0.5, known: false, sent: '', local: 0, dirty: true })
  const sizeRef = useRef(size)
  sizeRef.current = size

  // Draw the pointer and send its spot at most once per frame, outside React (no re-render per move).
  useEffect(() => {
    let raf = 0
    const tick = (): void => {
      const c = cur.current
      const el = dot.current
      if (c.dirty && el && pad.current && img.current) {
        c.dirty = false
        const box = pad.current.getBoundingClientRect()
        const r = img.current.getBoundingClientRect()
        const inside = c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1
        el.hidden = !c.known || !inside || !r.width
        el.style.transform = `translate3d(${r.left - box.left + c.x * r.width}px, ${r.top - box.top + c.y * r.height}px, 0)`
      }
      const key = `${c.x.toFixed(5)},${c.y.toFixed(5)}`
      if (c.known && c.local && key !== c.sent) {
        c.sent = key
        send({ k: 'to', x: +c.x.toFixed(5), y: +c.y.toFixed(5) })
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    // Where the computer's pointer is: taken as the truth unless you're moving it right now.
    hub.onCursor = (x, y) => {
      const c = cur.current
      if (performance.now() - c.local < 700) return
      Object.assign(c, { x, y, known: true, dirty: true, sent: `${x.toFixed(5)},${y.toFixed(5)}` })
    }
    const redraw = (): void => void (cur.current.dirty = true)
    const ro = new ResizeObserver(redraw)
    if (pad.current) ro.observe(pad.current)
    const pic = img.current
    pic?.addEventListener('load', redraw)
    return () => {
      cancelAnimationFrame(raf)
      hub.onCursor = null
      ro.disconnect()
      pic?.removeEventListener('load', redraw)
    }
  }, [img, send])

  /** Send the latest spot now, before a click or a button, so it lands where the pointer is drawn. */
  const flush = (): void => {
    const c = cur.current
    const key = `${c.x.toFixed(5)},${c.y.toFixed(5)}`
    if (c.known && c.local && key !== c.sent) {
      c.sent = key
      send({ k: 'to', x: +c.x.toFixed(5), y: +c.y.toFixed(5) })
    }
  }
  const press = (down: boolean): void => {
    if (dot.current) dot.current.dataset.down = String(down)
  }
  const act = (e: ScreenInput): void => {
    flush()
    send(e)
  }

  const moveBy = (dx: number, dy: number, dt: number): void => {
    // A little acceleration: slow drags are precise, quick ones cross the screen.
    const speed = Math.hypot(dx, dy) / Math.max(4, dt) // px per ms
    const k = 1.6 + Math.min(2.6, speed * 1.2)
    const c = cur.current
    if (!c.known) {
      // The computer hasn't said where its pointer is yet: nudge it instead.
      const s = g.current
      s.acc.x += dx * k
      s.acc.y += dy * k
      const mx = Math.trunc(s.acc.x)
      const my = Math.trunc(s.acc.y)
      if (mx || my) {
        s.acc.x -= mx
        s.acc.y -= my
        send({ k: 'move', dx: mx, dy: my })
      }
      return
    }
    const { w, h } = sizeRef.current
    c.x = Math.max(0, Math.min(1, c.x + (dx * k) / w))
    c.y = Math.max(0, Math.min(1, c.y + (dy * k) / h))
    c.local = performance.now()
    c.dirty = true
  }

  const onDown = (e: React.PointerEvent): void => {
    // A touch while the toolbar is open only closes it, like tapping outside a menu.
    if (!pts.current.size && dismiss()) return
    if (!control) return
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp })
    const s = g.current
    if (pts.current.size === 1) {
      Object.assign(s, { start: performance.now(), moved: false, sx: e.clientX, sy: e.clientY, scroll: 0, dragging: false })
      clearTimeout(s.hold)
      s.hold = setTimeout(() => {
        if (!s.moved && pts.current.size === 1) {
          s.dragging = true
          navigator.vibrate?.(12)
          press(true)
          act({ k: 'button', b: 'left', down: true })
        }
      }, HOLD_MS)
    }
    s.max = Math.max(s.max, pts.current.size)
  }

  const onMove = (e: React.PointerEvent): void => {
    const prev = pts.current.get(e.pointerId)
    if (!prev || !control) return
    const dx = e.clientX - prev.x
    const dy = e.clientY - prev.y
    const dt = e.timeStamp - prev.t
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp })
    const s = g.current
    if (Math.hypot(e.clientX - s.sx, e.clientY - s.sy) > SLOP) {
      s.moved = true
      if (!s.dragging) clearTimeout(s.hold)
    }
    if (pts.current.size >= 2) {
      s.scroll += dy / pts.current.size
      const notches = Math.trunc(s.scroll / 24)
      if (notches) {
        s.scroll -= notches * 24
        act({ k: 'scroll', dy: -notches })
      }
    } else if (s.moved) moveBy(dx, dy, dt)
  }

  const onUp = (e: React.PointerEvent): void => {
    if (!pts.current.delete(e.pointerId) || !control) return
    const s = g.current
    if (pts.current.size) return
    clearTimeout(s.hold)
    const quick = performance.now() - s.start < TAP_MS && !s.moved
    if (s.dragging) {
      press(false)
      act({ k: 'button', b: 'left', down: false })
    } else if (quick) {
      press(true)
      setTimeout(() => press(false), 120)
      act({ k: 'click', b: s.max >= 2 ? 'right' : 'left' })
    }
    s.max = 0
    s.dragging = false
  }

  return (
    <div
      ref={pad}
      className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
      {control && <div ref={dot} className="remote-pointer" data-down="false" hidden aria-hidden />}
    </div>
  )
}

const KEYS: [string, ScreenInput][] = [
  ['esc', { k: 'key', key: 'Escape' }],
  ['tab', { k: 'key', key: 'Tab' }],
  ['⌫', { k: 'key', key: 'Backspace' }],
  ['⏎', { k: 'key', key: 'Enter' }],
  ['←', { k: 'key', key: 'ArrowLeft' }],
  ['↑', { k: 'key', key: 'ArrowUp' }],
  ['↓', { k: 'key', key: 'ArrowDown' }],
  ['→', { k: 'key', key: 'ArrowRight' }],
  ['ctrl c', { k: 'key', key: 'c', mods: ['ctrl'] }],
  ['ctrl v', { k: 'key', key: 'v', mods: ['ctrl'] }],
  ['alt tab', { k: 'key', key: 'Tab', mods: ['alt'] }],
  ['win', { k: 'key', key: 'Escape', mods: ['ctrl'] }]
]

function KeyPanel({ send }: { send: (e: ScreenInput) => void }) {
  const [text, setText] = useState('')
  const { listening, talk } = useHoldToTalk(send)

  const submit = (enter: boolean): void => {
    if (text) send({ k: 'text', s: text })
    if (enter) send({ k: 'key', key: 'Enter' })
    setText('')
  }

  return (
    <motion.div
      className="flex-none border-t border-rail/70 bg-panel"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0, transition: { duration: 0.14 } }}
      transition={{ duration: 0.2, ease }}
    >
      <div className="flex gap-2 px-2.5 pt-2.5">
        <input
          autoFocus
          className="field !h-10 !text-[15px]"
          value={text}
          placeholder="Type, or use your keyboard’s mic"
          enterKeyHint="send"
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), submit(true))}
        />
        {Speech && (
          <button
            className="screen-btn flex-none"
            data-on={listening}
            aria-label="Hold to talk"
            onPointerDown={() => talk(true)}
            onPointerUp={() => talk(false)}
            onPointerCancel={() => talk(false)}
          >
            <Mic size={18} />
          </button>
        )}
        <button className="btn btn-primary !h-10 flex-none" onClick={() => submit(false)} disabled={!text}>
          Type
        </button>
      </div>
      <div className="keybar !border-t-0">
        {KEYS.map(([label, e]) => (
          <button key={label} onClick={() => send(e)}>
            {label}
          </button>
        ))}
      </div>
    </motion.div>
  )
}
