import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Expand,
  FileUp,
  Gamepad2,
  Gauge,
  Keyboard,
  Minimize,
  Monitor,
  MousePointerClick,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import type { ScreenInput, StreamSettings } from '@shared/protocol'
import { cleanSettings } from '@shared/stream'
import { hub } from '@/lib/client'
import { deviceInfo } from '@/lib/device'
import { toast, useStore } from '@/lib/store'
import { loadSettings, saveSettings, screenFit, viewerCaps, ViewerStream, type StreamStats } from '@/lib/stream'
import { DeskInput, makeRumble, useFinePointer, useGamepads } from './RemoteInput'
import { StatsOverlay, StreamBarMenus, StreamSheet, type Caps } from './StreamPanel'
import { ClipTray, DropHint, pasteHere, SecureOverlay, TransferTray, useFileSend } from './ScreenExtras'
import { QuickKeys, useRealKeyboard } from './RemoteKeys'
import { loadTouchPad, saveTouchPad, TOUCH_SLOT, TouchPad } from './TouchPad'

const ease = [0.23, 1, 0.32, 1] as const
const TAP_MS = 240
const SLOP = 7
const HOLD_MS = 480
/** The expanded toolbar folds away after this long untouched. */
const BAR_IDLE_MS = 5000
const STATS = 'sb.streamStats'
const KEYS = 'sb.screenKeys'

/** The hub computer's screen on a phone: a live picture, a trackpad, the keys you need most, and your own keyboard if one is connected. */
export function RemoteScreen() {
  const st = useStore((s) => s.screen)
  return <AnimatePresence>{st?.open && <Viewer key="screen" />}</AnimatePresence>
}

function Viewer() {
  const st = useStore((s) => s.screen)!
  const host = useStore((s) => s.hub?.hostname ?? 'the computer')
  const signin = useStore((s) => s.hub?.signin)
  const files = useFileSend(host)
  const filePick = useRef<HTMLInputElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const vid = useRef<HTMLVideoElement>(null)
  const cvs = useRef<HTMLCanvasElement>(null)
  const surface = useRef<HTMLElement | null>(null)
  const stream = useRef<ViewerStream | null>(null)
  const [hasFrame, setHasFrame] = useState(false)
  const [keys, setKeys] = useState(() => localStorage.getItem(KEYS) !== '0')
  // The on-screen Xbox controller (phones and tablets); remembered on this device.
  const [touchPad, setTouchPad] = useState(loadTouchPad)
  const [portrait, setPortrait] = useState(() => matchMedia('(orientation: portrait)').matches)
  const fine = useFinePointer()
  const [settings, setSettings] = useState(loadSettings)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const [caps, setCaps] = useState<Caps | null>(null)
  const [sheet, setSheet] = useState(false)
  const [showStats, setShowStats] = useState(() => localStorage.getItem(STATS) === '1')
  const showStatsRef = useRef(showStats)
  showStatsRef.current = showStats
  const toggleStats = (v: boolean): void => {
    setShowStats(v)
    localStorage.setItem(STATS, v ? '1' : '0')
  }
  const [stats, setStats] = useState<StreamStats | null>(null)
  const [sharpOn, setSharpOn] = useState(false)
  const [muted, setMuted] = useState(false)
  const rtc = !!st.rtc
  const control = st.control
  const send = useCallback(
    (e: ScreenInput): void => {
      // Straight to the computer when the stream is up; through the hub otherwise.
      if (control && !stream.current?.input(e)) hub.screenInput(e)
    },
    [control]
  )

  useEffect(() => void viewerCaps().then(setCaps, () => setCaps(null)), [])

  // Frames arrive as JPEGs when there's no direct stream; show each, then ask for the next.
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

  // The direct stream: made when the computer's first offer arrives.
  const rumble = useMemo(makeRumble, [])
  useEffect(() => {
    hub.onSignal = (s) => {
      let v = stream.current
      if (!v) {
        if (s.kind !== 'offer') return
        v = stream.current = new ViewerStream(hub.screenSignal)
        v.attach(vid.current, cvs.current)
        // Only while they're on screen: a re-render a second is work the picture doesn't need.
        v.onStats = (x) => showStatsRef.current && setStats(x)
        v.onSharp = (on) => {
          setSharpOn(on)
          if (on) setHasFrame(true)
        }
        v.onNotice = (m) => toast(m, 'error')
        v.onRumble = (i, large, small) => {
          rumble.set(i, large, small)
          // The on-screen controller rumbles the phone itself (where the browser can).
          if (i === TOUCH_SLOT) void navigator.vibrate?.(large || small ? 1200 : 0)
        }
        const mine = v
        v.onPhase = (p) => {
          if (p !== 'failed' || stream.current !== mine) return
          toast('A direct connection didn’t work, so the picture comes through Switchboard instead: slower, and without sound.', 'error')
          hub.screenSignal({ kind: 'fallback', reason: 'no direct path' })
          mine.close()
          stream.current = null
          setSharpOn(false)
        }
      }
      v.signal(s).catch((e: Error) => console.error('[screen] signal', e))
    }
    return () => {
      hub.onSignal = null
      stream.current?.close()
      stream.current = null
      rumble.stop()
    }
  }, [rumble])

  // A new viewing session (Try again, or the computer reconnected) starts a new stream.
  useEffect(() => {
    if (st.viewing) return
    stream.current?.close()
    stream.current = null
    setSharpOn(false)
    setHasFrame(false)
    setStats(null)
  }, [st.viewing])

  // Whichever element shows the picture is what pointer positions are measured against.
  useLayoutEffect(() => {
    surface.current = rtc ? (sharpOn ? cvs.current : vid.current) : img.current
  })

  const change = (patch: Partial<StreamSettings>): void => {
    const next = cleanSettings({ ...settings, ...patch })
    setSettings(next)
    saveSettings(next)
    stream.current?.settings({ ...next, fit: screenFit() })
    if (next.audio && !settings.audio) setMuted(false)
  }

  const pads = useGamepads(stream, control && rtc && st.viewing)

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
  const displays = st.displays ?? []
  const at = displays.findIndex((d) => d.id === st.display)
  const nextDisplay = (): void => {
    if (displays.length < 2) return
    if (!rtc) setHasFrame(false)
    hub.screenPick(displays[(at + 1) % displays.length]!.id)
  }

  // The controls live in a glass pill over the screen; tap it to open the toolbar. It folds away
  // after a few seconds, unless you're changing settings.
  const root = useRef<HTMLDivElement>(null)
  const [bar, setBar] = useState(false)
  const [touched, setTouched] = useState(0)
  // A dropdown open in the bar keeps it from folding away under it.
  const [menuOpen, setMenuOpen] = useState(false)
  const poke = (): void => setTouched(Date.now())
  useEffect(() => {
    if (!bar || sheet || menuOpen) return
    const t = setTimeout(() => setBar(false), BAR_IDLE_MS)
    return () => clearTimeout(t)
  }, [bar, touched, sheet, menuOpen])

  // Browsers that can (Android, iPad, PCs) hide their own bars too. Gaming on a PC also takes
  // the keys the system would keep (Esc, Alt+Tab, the Windows key); hold Esc to leave.
  const canFull = typeof document !== 'undefined' && !!document.fullscreenEnabled
  const [full, setFull] = useState(false)
  useEffect(() => {
    const on = (): void => {
      setFull(!!document.fullscreenElement)
      const kb = (navigator as Navigator & { keyboard?: { lock?: () => Promise<void>; unlock?: () => void } }).keyboard
      if (document.fullscreenElement && fine && settingsRef.current.mode === 'gaming') void kb?.lock?.().catch(() => {})
      else kb?.unlock?.()
    }
    document.addEventListener('fullscreenchange', on)
    return () => {
      document.removeEventListener('fullscreenchange', on)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [fine])
  const toggleFull = (): void => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void root.current?.requestFullscreen({ navigationUI: 'hide' }).catch(() => {})
  }

  // Sound needs a tap on some browsers: start muted if playing with sound isn't allowed yet.
  const play = (): void => {
    const v = vid.current
    if (!v) return
    v.play().catch((e: Error) => {
      if (e.name !== 'NotAllowedError' || v.muted) return
      v.muted = true
      setMuted(true)
      void v.play().catch(() => {})
      toast('Sound is off until you turn it on with the speaker button.')
    })
  }

  const live = st.control && st.viewing
  const pick = displays[at] ?? displays.find((d) => d.primary) ?? displays[0]
  const shared = useMemo(() => ({ w: pick?.width || 1920, h: pick?.height || 1080 }), [pick?.width, pick?.height])
  const status = st.viewing ? (st.control ? host : `${host} · view only`) : 'Connecting…'
  const gaming = settings.mode === 'gaming'
  const sound = rtc && settings.audio && st.audio
  const padOn = live && rtc && touchPad && !fine
  const padNotice = (pads > 0 || padOn) && st.pads && st.pads !== 'ok'
  const togglePad = (): void => {
    if (!rtc) return toast('The gamepad needs a direct connection to the computer. Try the screen again, on the same network or tailnet.', 'error')
    const next = !touchPad
    setTouchPad(next)
    saveTouchPad(next)
    if (next) setBar(false)
  }
  const touch = live && !fine
  const keysOn = touch && keys && !padOn
  const real = useRealKeyboard(touch, send)
  const toggleKeys = (): void => {
    setKeys(!keys)
    localStorage.setItem(KEYS, keys ? '0' : '1')
    if (!keys && padOn) togglePad()
  }

  const picture = (
    <>
      <img
        ref={img}
        hidden={rtc}
        alt={`${host}’s screen`}
        className={`max-h-full max-w-full select-none object-contain transition-opacity duration-200 ${hasFrame && st.viewing ? 'opacity-100' : 'opacity-0'}`}
        draggable={false}
      />
      <video
        ref={vid}
        hidden={!rtc || sharpOn}
        aria-label={`${host}’s screen`}
        className={`max-h-full max-w-full select-none object-contain transition-opacity duration-200 ${hasFrame && st.viewing ? 'opacity-100' : 'opacity-0'}`}
        playsInline
        autoPlay
        muted={muted || !settings.audio}
        disablePictureInPicture
        onLoadedData={() => setHasFrame(true)}
        onCanPlay={play}
      />
      <canvas ref={cvs} hidden={!rtc || !sharpOn} role="img" aria-label={`${host}’s screen, in full color`} className="max-h-full max-w-full select-none" />
      {(waiting || st.error) && (
        <div className="absolute inset-0 grid place-items-center p-8 text-center">
          <div className="max-w-[320px]">
            {st.error ? (
              <>
                <p className="text-[0.9375rem] text-chalk">{st.error}</p>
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
                <p className="text-[0.9375rem] text-chalk">Waiting for {host}</p>
                <p className="mt-1.5 text-[0.8125rem] text-fog">The first time, allow this device on the computer.</p>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )

  return (
    <motion.div
      ref={root}
      className="fixed inset-0 z-[55] flex flex-col bg-black"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      transition={{ duration: 0.2, ease }}
      {...(live ? files.dropProps : {})}
    >
      {fine ? (
        <DeskInput send={send} control={live} gaming={gaming && rtc} surface={surface} onRelease={() => setBar(true)} onPaste={() => void pasteHere()}>
          {picture}
        </DeskInput>
      ) : (
        <Trackpad send={send} control={live} surface={surface} size={shared} top={padOn && portrait} dismiss={() => (sheet ? (setSheet(false), true) : bar ? (setBar(false), true) : false)}>
          {picture}
        </Trackpad>
      )}

      <div className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top)+8px)] z-10 flex flex-col items-center gap-2 px-2">
        <motion.div
          layout
          className="glass pointer-events-auto flex max-w-full items-center overflow-x-auto rounded-full p-1 [scrollbar-width:none]"
          style={{ borderRadius: bar ? 26 : 999 }}
          transition={{ duration: 0.24, ease }}
          onPointerDown={poke}
          role="toolbar"
          aria-label="Screen controls"
        >
          {!bar ? (
            <motion.button
              key="pill"
              layout="position"
              className="flex h-9 min-w-0 items-center gap-2 rounded-full pr-2.5 pl-3 text-[0.78125rem] font-medium"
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
            <motion.div key="bar" className="flex items-center max-[500px]:flex-wrap max-[500px]:justify-center min-[401px]:gap-0.5" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16, delay: 0.06 }}>
              <button className="glass-btn" aria-expanded aria-label="Hide controls" onClick={() => setBar(false)}>
                <ChevronUp size={18} />
              </button>
              {displays.length > 1 && st.viewing && (
                <button className="glass-btn min-[401px]:!inline-flex min-[401px]:!w-auto items-center gap-1.5 text-[0.78125rem] font-medium tabular-nums min-[401px]:px-3" onClick={nextDisplay}>
                  <Monitor size={17} aria-hidden />
                  <span className="max-[400px]:sr-only">
                    <span className="sr-only">Monitor </span>
                    {Math.max(1, at + 1)}/{displays.length}
                    <span className="sr-only">, show the next one</span>
                  </span>
                </button>
              )}
              {/* On a PC, every stream setting is a dropdown right here; a phone gets the sheet. */}
              {fine && rtc && st.viewing && (
                <>
                  <span className="mx-1 h-5 w-px flex-none bg-white/15" aria-hidden />
                  <StreamBarMenus settings={settings} onChange={change} caps={caps} native={shared} fit={screenFit()} host={host} onOpen={setMenuOpen} />
                  <button className="glass-btn" data-on={showStats} aria-label="Stats" aria-pressed={showStats} title="Frame rate, bitrate and delay" onClick={() => toggleStats(!showStats)}>
                    <Gauge size={17} />
                  </button>
                  <span className="mx-1 h-5 w-px flex-none bg-white/15" aria-hidden />
                </>
              )}
              {st.viewing && (
                <button className="glass-btn" data-on={sheet} aria-label={fine && rtc ? 'More stream settings' : 'Stream settings'} aria-pressed={sheet} onClick={() => setSheet((v) => !v)}>
                  <SlidersHorizontal size={17} />
                </button>
              )}
              {sound && (
                <button className="glass-btn" aria-label={muted ? 'Turn sound on' : 'Mute'} aria-pressed={!muted} onClick={() => setMuted((m) => !m)}>
                  {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
              )}
              {canFull && (
                <button className="glass-btn" aria-label={full ? 'Leave full screen' : 'Full screen'} aria-pressed={full} onClick={toggleFull}>
                  {full ? <Minimize size={17} /> : <Expand size={17} />}
                </button>
              )}
              {live && !fine && (
                <>
                  <button className="glass-btn" data-on={padOn} aria-label="Gamepad" aria-pressed={padOn} title="On-screen Xbox controller" onClick={togglePad}>
                    <Gamepad2 size={19} />
                  </button>
                  {/* Two fingers do the same; upright there's no room to spare. */}
                  {!portrait && (
                    <button className="glass-btn" aria-label="Right click" onClick={() => send({ k: 'click', b: 'right' })}>
                      <MousePointerClick size={18} />
                    </button>
                  )}
                  <button className="glass-btn" data-on={keysOn} aria-label="Quick keys" aria-pressed={keysOn} title="Select all, copy, paste, delete, Enter, Alt Tab and Alt F4" onClick={toggleKeys}>
                    <Keyboard size={18} />
                  </button>
                </>
              )}
              {live && (
                <>
                  <button className="glass-btn" aria-label="Paste from this device" title="Paste from this device (Ctrl+V)" onClick={() => void pasteHere()}>
                    <ClipboardPaste size={17} />
                  </button>
                  <button className="glass-btn" aria-label={`Send files to ${host}`} title={`Send files to ${host} (or drop them on the screen)`} onClick={() => filePick.current?.click()}>
                    <FileUp size={17} />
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
        <AnimatePresence>{real && <Connected key="kb" />}</AnimatePresence>
      </div>

      {padOn && <TouchPad pad={(p) => stream.current?.pad(p)} off={(i) => stream.current?.padOff(i)} />}
      <AnimatePresence>{keysOn && <QuickKeys key="keys" send={send} />}</AnimatePresence>
      <AnimatePresence>{st.viewing && st.secure && <SecureOverlay key="secure" url={signin} host={host} />}</AnimatePresence>
      <AnimatePresence>{files.dragging && <DropHint key="drop" host={host} />}</AnimatePresence>
      <input
        ref={filePick}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) files.sendFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <div className={`pointer-events-none absolute inset-x-0 z-10 flex flex-col items-center gap-2 px-4 ${keysOn && portrait ? 'bottom-[calc(env(safe-area-inset-bottom)+152px)]' : 'bottom-[calc(env(safe-area-inset-bottom)+16px)]'}`}>
        <ClipTray clip={st.clip} host={host} />
        <TransferTray transfers={files.transfers} dismiss={files.dismiss} />
      </div>
      {showStats && st.viewing && rtc && <StatsOverlay s={stats} />}
      {padNotice && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+64px)] z-10 flex justify-center px-4" role="status">
          <span className="glass max-w-[440px] rounded-[14px] px-4 py-2.5 text-center text-[0.8125rem] leading-snug">
            {st.pads === 'driver' ? `Controllers need the ViGEmBus driver on ${host}. Stream settings has the link.` : `Controllers work when ${host} runs Windows.`}
          </span>
        </div>
      )}
      <AnimatePresence>
        {sheet && (
          <StreamSheet
            key="sheet"
            settings={settings}
            onChange={change}
            caps={caps}
            native={shared}
            fit={screenFit()}
            host={host}
            rtc={rtc}
            audioFromHost={st.audio}
            pads={pads}
            padSupport={st.pads}
            showStats={showStats}
            onShowStats={toggleStats}
            onClose={() => setSheet(false)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>{portrait && st.viewing && !fine && <Hint key="hint" />}</AnimatePresence>
    </motion.div>
  )
}

/** A keyboard typed something: say where its keys go, once. */
function Connected() {
  const [show, setShow] = useState(true)
  useEffect(() => {
    const t = setTimeout(() => setShow(false), 3000)
    return () => clearTimeout(t)
  }, [])
  if (!show) return null
  return (
    <motion.p className="glass rounded-full px-4 py-2 text-[0.875rem]" role="status" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
      Keyboard connected
    </motion.p>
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
      <span className="rounded-full bg-raise-2/95 px-3.5 py-1.5 text-[0.78125rem] text-fog shadow-[0_0_0_1px_var(--color-rail-2)]">Turn your phone sideways for a bigger view</span>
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
  surface,
  size,
  top,
  children
}: {
  send: (e: ScreenInput) => void
  control: boolean
  dismiss: () => boolean
  /** Keep the picture at the top (the on-screen gamepad fills the bottom half in portrait). */
  top?: boolean
  /** The element showing the picture (image, video or canvas). */
  surface: React.RefObject<HTMLElement | null>
  /** The shared monitor in physical pixels: how far a swipe moves the pointer. */
  size: { w: number; h: number }
  children: React.ReactNode
}) {
  const pad = useRef<HTMLDivElement>(null)
  const dot = useRef<HTMLDivElement>(null)
  const pts = useRef(new Map<number, { x: number; y: number; t: number }>())
  const g = useRef({ start: 0, moved: false, max: 0, sx: 0, sy: 0, acc: { x: 0, y: 0 }, scroll: 0, dragging: false, hold: 0 as unknown as ReturnType<typeof setTimeout> })
  /** The pointer, as fractions of the shared monitor; `known` once the computer said where it is. */
  const cur = useRef({ x: 0.5, y: 0.5, known: false, sent: '', local: 0, dirty: true, rect: '' })
  const sizeRef = useRef(size)
  sizeRef.current = size

  // Draw the pointer and send its spot at most once per frame, outside React (no re-render per move).
  useEffect(() => {
    let raf = 0
    const tick = (): void => {
      const c = cur.current
      const el = dot.current
      const pic = surface.current
      const r = pic?.getBoundingClientRect()
      // The picture can change size (a video's first frame, another monitor) without the pad changing.
      const rk = r ? `${r.left},${r.top},${r.width},${r.height}` : ''
      if (rk !== c.rect) (c.rect = rk), (c.dirty = true)
      if (c.dirty && el && pad.current && r) {
        c.dirty = false
        const box = pad.current.getBoundingClientRect()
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
    return () => {
      cancelAnimationFrame(raf)
      hub.onCursor = null
      ro.disconnect()
    }
  }, [surface, send])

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
      className={`relative flex min-h-0 flex-1 touch-none justify-center overflow-hidden ${top ? 'items-start pt-[calc(env(safe-area-inset-top)+64px)]' : 'items-center'}`}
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
