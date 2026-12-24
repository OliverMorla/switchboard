import { useEffect, useRef, useState } from 'react'
import type { PadState, ScreenInput } from '@shared/protocol'
import { MAX_PADS, padFromGamepad, samePad, scancodeOf } from '@shared/stream'
import { spotIn, viewerCursor, type CursorShape, type MouseMode } from '@shared/cursor'
import { hub } from '@/lib/client'
import type { ViewerStream } from '@/lib/stream'

/** MouseEvent.button → the button it is. */
const BUTTON = ['left', 'middle', 'right', 'back', 'forward'] as const
/** Spots go at most this often (ms): 250 a second, the last one always. */
const SPOT_MS = 4

/** A mouse or trackpad as the main pointer (a PC), rather than a touch screen. */
export function useFinePointer(): boolean {
  const [fine, setFine] = useState(() => matchMedia('(pointer: fine)').matches)
  useEffect(() => {
    const m = matchMedia('(pointer: fine)')
    const on = (): void => setFine(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return fine
}

/**
 * Mouse and keyboard from a PC, as if plugged into the other computer. Keys go as physical scancodes
 * while the picture has focus; Ctrl+Alt+Shift gives them back. The mouse (shared/cursor.ts):
 * - direct: the pointer goes where you point, and the other computer keeps its own out of the
 *   picture, so there is one pointer, yours (no delay), in the other computer's shape;
 * - separate: the same spots, with the other computer's pointer left in the picture;
 * - locked: a click captures the mouse (pointer lock) and sends raw movement, as games expect.
 */
export function DeskInput({
  send,
  control,
  mouse,
  surface,
  onRelease,
  onPaste,
  quiet,
  children
}: {
  send: (e: ScreenInput) => void
  control: boolean
  /** The mouse mode in use (`effectiveMouse`). */
  mouse: MouseMode
  surface: React.RefObject<HTMLElement | null>
  onRelease: () => void
  /** No "click to use…" hint: something else says why input can't reach the computer now. */
  quiet?: boolean
  /** Ctrl+V (⌘V on a Mac) outside Gaming mode: paste this device's clipboard on the other computer. */
  onPaste?: () => void
  children: React.ReactNode
}) {
  const pad = useRef<HTMLDivElement>(null)
  const [locked, setLocked] = useState(false)
  const [focused, setFocused] = useState(false)
  const sendRef = useRef(send)
  sendRef.current = send
  const pasteRef = useRef(onPaste)
  const locking = mouse === 'locked'
  pasteRef.current = locking ? undefined : onPaste

  // Keys: physical scancodes, repeats included (the other computer doesn't repeat injected keys).
  useEffect(() => {
    const el = pad.current
    if (!el || !control) return
    const held = new Set<string>()
    const releaseAll = (): void => {
      for (const code of held) {
        const k = scancodeOf(code)
        if (k) sendRef.current({ k: 'kb', sc: k.sc, ext: k.ext, down: false })
      }
      held.clear()
    }
    const down = (e: KeyboardEvent): void => {
      const k = scancodeOf(e.code)
      if (!k) return
      e.preventDefault()
      if (e.ctrlKey && e.altKey && e.shiftKey && /^(Control|Alt|Shift)/.test(e.code)) {
        releaseAll()
        if (document.pointerLockElement) document.exitPointerLock()
        el.blur()
        onRelease()
        return
      }
      if (pasteRef.current && e.code === 'KeyV' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        // The computer pastes once your text is on its clipboard (it presses Ctrl+V itself).
        if (!e.repeat) pasteRef.current()
        return
      }
      held.add(e.code)
      sendRef.current({ k: 'kb', sc: k.sc, ext: k.ext, down: true })
    }
    const up = (e: KeyboardEvent): void => {
      const k = scancodeOf(e.code)
      if (!k) return
      e.preventDefault()
      if (held.delete(e.code)) sendRef.current({ k: 'kb', sc: k.sc, ext: k.ext, down: false })
    }
    const vis = (): void => void (document.hidden && releaseAll())
    el.addEventListener('keydown', down)
    el.addEventListener('keyup', up)
    el.addEventListener('blur', releaseAll)
    document.addEventListener('visibilitychange', vis)
    return () => {
      releaseAll()
      el.removeEventListener('keydown', down)
      el.removeEventListener('keyup', up)
      el.removeEventListener('blur', releaseAll)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [control, onRelease])

  // Mouse: absolute spots, or raw movement while captured; buttons; smooth wheel.
  useEffect(() => {
    const el = pad.current
    if (!el || !control) return
    const acc = { dx: 0, dy: 0, sx: 0, sy: 0 }
    let moveTimer = 0
    // The last place the pointer was over the picture; turned into a spot only when one is sent.
    let spot: { cx: number; cy: number } | null = null
    let spotAt = 0
    let spotTimer = 0
    const isLocked = (): boolean => document.pointerLockElement === el
    // In use: clicked into, and this window has the focus. Until then the mouse only passes over,
    // so another remote tool (Parsec, say) keeps the pointer: like the keys, which need focus too.
    const engaged = (): boolean => document.hasFocus() && document.activeElement === el

    // Direct: the other computer's pointer out of the picture once you use the mouse here, and
    // yours in its shape. It stays out after a click elsewhere (it isn't moving then); it comes back
    // when someone there moves it, and when you change mode or stop.
    const host: { shape?: CursorShape; hidden: boolean } = { hidden: false }
    let asked = false
    const shapeIt = (): void => {
      const c = viewerCursor({ mode: mouse, engaged: engaged(), hostHidden: host.hidden, shape: host.shape })
      if (el.style.cursor !== c) el.style.cursor = c
    }
    const engage = (): void => {
      if (mouse === 'direct' && !asked && engaged()) {
        asked = true
        sendRef.current({ k: 'cursor', hide: true })
      }
      shapeIt()
    }
    // Shapes arrive a few times a second at most (on a change), so this is off the hot path.
    hub.onPointer = (p) => {
      host.shape = p.shape
      host.hidden = p.hidden === true
      shapeIt()
    }
    // Leaving Captured or Separate: say so too, in case the other computer still had it blank.
    if (mouse !== 'direct') sendRef.current({ k: 'cursor', hide: false })

    const flushMove = (): void => {
      moveTimer = 0
      const dx = Math.trunc(acc.dx)
      const dy = Math.trunc(acc.dy)
      if (!dx && !dy) return
      acc.dx -= dx
      acc.dy -= dy
      sendRef.current({ k: 'move', dx, dy })
    }
    const flushSpot = (): void => {
      spotTimer = 0
      const r = spot && surface.current?.getBoundingClientRect()
      const p = r && spot ? spotIn(r, spot.cx, spot.cy) : null
      spot = null
      if (!p) return
      spotAt = performance.now()
      sendRef.current({ k: 'to', x: +p.x.toFixed(5), y: +p.y.toFixed(5) })
    }
    const at = (e: MouseEvent): { cx: number; cy: number } => ({ cx: e.clientX, cy: e.clientY })

    const onMove = (e: PointerEvent): void => {
      if (isLocked()) {
        // Raw movement, gathered for a millisecond so a 1000 Hz mouse doesn't flood the link.
        acc.dx += e.movementX
        acc.dy += e.movementY
        if (!moveTimer) moveTimer = window.setTimeout(flushMove, 1)
        return
      }
      if (locking || !engaged()) return
      spot = at(e)
      // At most every SPOT_MS; the last spot always goes.
      if (performance.now() - spotAt >= SPOT_MS) flushSpot()
      else if (!spotTimer) spotTimer = window.setTimeout(flushSpot, SPOT_MS)
    }
    const onDown = (e: PointerEvent): void => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
      el.focus({ preventScroll: true })
      engage()
      if (locking && !isLocked()) {
        e.preventDefault()
        // Unadjusted: no acceleration from this computer on top of the other's.
        const req = el.requestPointerLock({ unadjustedMovement: true } as PointerLockOptions) as unknown as Promise<void> | undefined
        req?.catch?.(() => el.requestPointerLock())
        return
      }
      const b = BUTTON[e.button]
      if (!b) return
      e.preventDefault()
      if (!isLocked()) {
        spot = at(e)
        flushSpot()
        el.setPointerCapture(e.pointerId)
      }
      flushMove()
      sendRef.current({ k: 'button', b, down: true })
    }
    const onUp = (e: PointerEvent): void => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
      const b = BUTTON[e.button]
      if (!b) return
      flushMove()
      sendRef.current({ k: 'button', b, down: false })
    }
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      // A scroll is meant: bring the pointer under the mouse first, as hovering would have when in use.
      if (!engaged() && !isLocked()) {
        spot = at(e)
        flushSpot()
      }
      // Thirds of a notch: Chromium gives 100 px per notch, or 3 lines.
      const k = e.deltaMode === 1 ? 1 : e.deltaMode === 2 ? 9 : 3 / 100
      acc.sy += e.deltaY * k
      acc.sx += e.deltaX * k
      const dy = Math.round(acc.sy * 4) / 4
      const dx = Math.round(acc.sx * 4) / 4
      if (!dy && !dx) return
      acc.sy -= dy
      acc.sx -= dx
      sendRef.current({ k: 'scroll', dy, dx: dx || undefined })
    }
    const onLock = (): void => setLocked(isLocked())
    // Raw updates aren't held back to the display's frame rate (pointermove is, up to a frame):
    // less delay for spots and captured movement alike. Where there are none, pointermove.
    const raw = 'onpointerrawupdate' in window
    const moveEvent = (raw ? 'pointerrawupdate' : 'pointermove') as 'pointermove'
    // Focus comes and goes with clicks elsewhere and other windows: the pointer's shape follows.
    const onFocus = (): void => engage()
    const onBlur = (): void => shapeIt()
    el.addEventListener(moveEvent, onMove)
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('focus', onFocus)
    el.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('pointerlockchange', onLock)
    engage()
    return () => {
      el.removeEventListener(moveEvent, onMove)
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('focus', onFocus)
      el.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('pointerlockchange', onLock)
      clearTimeout(moveTimer)
      clearTimeout(spotTimer)
      if (isLocked()) document.exitPointerLock()
      hub.onPointer = null
      el.style.cursor = ''
      // Another mode, control gone or the viewer closed: the other computer shows its pointer again.
      if (asked) sendRef.current({ k: 'cursor', hide: false })
    }
  }, [control, mouse, locking, surface])

  const hint = !control || quiet ? null : locking ? (locked ? 'Press Esc to release the mouse' : 'Click to capture the mouse') : focused ? null : 'Click to use the mouse and keyboard'

  return (
    <div
      ref={pad}
      tabIndex={0}
      data-remote-surface
      role="application"
      aria-label="Remote screen. Keys and mouse go to the other computer; press Ctrl+Alt+Shift to stop."
      className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden outline-none ${locked ? 'cursor-none' : ''}`}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
      <LockHint text={hint} transient={locked} />
    </div>
  )
}

/** A quiet chip at the bottom: how to start, or (briefly) how to get out. */
function LockHint({ text, transient }: { text: string | null; transient: boolean }) {
  const [shown, setShown] = useState(text)
  useEffect(() => {
    setShown(text)
    if (!transient || !text) return
    const t = setTimeout(() => setShown(null), 2600)
    return () => clearTimeout(t)
  }, [text, transient])
  if (!shown) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+16px)] flex justify-center" aria-live="polite">
      <span className="glass rounded-full px-3.5 py-1.5 text-ui font-medium">{shown}</span>
    </div>
  )
}

/**
 * Controllers on this device, sent to the other computer as Xbox pads. Polled every 4 ms; a
 * state goes when it changes, and again every 100 ms so a lost one can't leave a button held.
 * Returns how many are connected.
 */
export function useGamepads(stream: React.RefObject<ViewerStream | null>, on: boolean): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!on || typeof navigator.getGamepads !== 'function') return
    const last = new Map<number, { s: PadState; at: number }>()
    let seen = 0
    const tick = (): void => {
      const now = performance.now()
      const live = new Set<number>()
      for (const g of navigator.getGamepads()) {
        if (!g || !g.connected || g.index >= MAX_PADS) continue
        live.add(g.index)
        const s = padFromGamepad(g, g.index)
        const prev = last.get(g.index)
        if (!prev || !samePad(prev.s, s) || now - prev.at > 100) {
          stream.current?.pad(s)
          last.set(g.index, { s, at: now })
        }
      }
      for (const i of [...last.keys()])
        if (!live.has(i)) {
          stream.current?.padOff(i)
          last.delete(i)
        }
      if (live.size !== seen) setCount((seen = live.size))
    }
    const timer = setInterval(tick, 4)
    return () => {
      clearInterval(timer)
      for (const i of last.keys()) stream.current?.padOff(i)
    }
  }, [on, stream])
  return on ? count : 0
}

type Rumbler = { playEffect?: (t: string, o: Record<string, number>) => Promise<unknown>; reset?: () => Promise<unknown> }

/** The game's rumble, on the controller here. XInput rumble lasts until changed, so it's renewed while on. */
export function makeRumble(): { set: (i: number, large: number, small: number) => void; stop: () => void } {
  const on = new Map<number, { large: number; small: number; timer: ReturnType<typeof setInterval> }>()
  const play = (i: number, large: number, small: number): void => {
    const act = (navigator.getGamepads?.()[i] as (Gamepad & { vibrationActuator?: Rumbler }) | null)?.vibrationActuator
    if (!act) return
    if (!large && !small) void act.reset?.()?.catch(() => {})
    else void act.playEffect?.('dual-rumble', { duration: 1200, strongMagnitude: large / 255, weakMagnitude: small / 255 })?.catch(() => {})
  }
  return {
    set(i, large, small) {
      clearInterval(on.get(i)?.timer)
      on.delete(i)
      play(i, large, small)
      if (large || small) on.set(i, { large, small, timer: setInterval(() => play(i, large, small), 1000) })
    },
    stop() {
      for (const [i, r] of on) {
        clearInterval(r.timer)
        play(i, 0, 0)
      }
      on.clear()
    }
  }
}
