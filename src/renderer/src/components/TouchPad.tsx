import { useEffect, useRef } from 'react'
import type { PadState } from '@shared/protocol'
import { MAX_PADS, XB } from '@shared/stream'

/** The on-screen controller's slot: the last one, so controllers plugged into this device keep theirs. */
export const TOUCH_SLOT = MAX_PADS - 1
const STORE = 'sb.touchPad'
export const loadTouchPad = (): boolean => localStorage.getItem(STORE) === '1'
export const saveTouchPad = (on: boolean): void => localStorage.setItem(STORE, on ? '1' : '0')

/** Sticks: no movement inside this much of the radius, so a resting thumb doesn't drift. */
const DEAD = 0.08
/** A second touch this soon after a short first one clicks the stick (L3 / R3) while held. */
const DOUBLE_TAP_MS = 300
const KEEPALIVE_MS = 100

type Trigger = 'lt' | 'rt'
type Key = number | Trigger

const FACE: { bit: number; label: string; cls: string }[] = [
  { bit: XB.y, label: 'Y', cls: 'tp-y' },
  { bit: XB.x, label: 'X', cls: 'tp-x' },
  { bit: XB.b, label: 'B', cls: 'tp-b' },
  { bit: XB.a, label: 'A', cls: 'tp-a' }
]
const DPAD: { bit: number; label: string; cls: string }[] = [
  { bit: XB.up, label: 'Up', cls: 'tp-up' },
  { bit: XB.left, label: 'Left', cls: 'tp-left' },
  { bit: XB.right, label: 'Right', cls: 'tp-right' },
  { bit: XB.down, label: 'Down', cls: 'tp-down' }
]

const buzz = (): void => void navigator.vibrate?.(8)

/** D-pad bits for a thumb at (dx, dy) from its middle: eight directions, none near the middle. */
export function dpadBits(dx: number, dy: number, size: number): number[] {
  if (Math.hypot(dx, dy) < size * 0.12) return []
  const a = (Math.atan2(dy, dx) * 180) / Math.PI // 0 = right, 90 = down
  const sector = Math.round(((a + 360) % 360) / 45) % 8
  return [[XB.right], [XB.right, XB.down], [XB.down], [XB.down, XB.left], [XB.left], [XB.left, XB.up], [XB.up], [XB.up, XB.right]][sector]!
}

/**
 * A stick's report for a thumb at (x, y) in units of its radius (screen y points down): held to
 * the circle, still inside the dead zone, and with XInput's Y pointing up.
 */
export function stickAxes(x: number, y: number): { x: number; y: number; nx: number; ny: number } {
  const m = Math.hypot(x, y)
  if (m < DEAD) return { x: 0, y: 0, nx: 0, ny: 0 }
  const nx = m > 1 ? x / m : x
  const ny = m > 1 ? y / m : y
  // `|| 0` turns -0 into 0.
  const v = (n: number): number => Math.round(Math.max(-1, Math.min(1, n)) * (n < 0 ? 32768 : 32767)) || 0
  return { x: v(nx), y: v(-ny), nx, ny }
}

/**
 * An Xbox controller drawn over the remote screen, for phones and tablets: two sticks, a D-pad,
 * A B X Y, bumpers, triggers, View, Xbox and Menu. Every touch works at once; a thumb can slide
 * across the face buttons and the D-pad. The computer sees a real Xbox controller (ViGEmBus).
 */
export function TouchPad({ pad, off }: { pad: (s: PadState) => void; off: (slot: number) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const held = useRef(new Map<number, Set<Key>>())
  const sticks = useRef({ lx: 0, ly: 0, rx: 0, ry: 0, l3: false, r3: false })
  const last = useRef<{ s: PadState; at: number } | null>(null)

  const state = (): PadState => {
    let b = 0
    let lt = 0
    let rt = 0
    for (const keys of held.current.values())
      for (const k of keys) {
        if (k === 'lt') lt = 255
        else if (k === 'rt') rt = 255
        else b |= k
      }
    const st = sticks.current
    if (st.l3) b |= XB.ls
    if (st.r3) b |= XB.rs
    return { i: TOUCH_SLOT, b, lt, rt, lx: st.lx, ly: st.ly, rx: st.rx, ry: st.ry }
  }

  /** Send the controller's state when it changed (and every so often, like a plugged-in one). */
  const push = (force = false): void => {
    const s = state()
    const p = last.current?.s
    const same = !!p && p.b === s.b && p.lt === s.lt && p.rt === s.rt && p.lx === s.lx && p.ly === s.ly && p.rx === s.rx && p.ry === s.ry
    if (same && !force) return
    if (p && (s.b & ~p.b || (s.lt && !p.lt) || (s.rt && !p.rt))) buzz()
    pad(s)
    last.current = { s, at: performance.now() }
    // Pressed looks, straight on the elements: no re-render on every move.
    for (const el of root.current?.querySelectorAll<HTMLElement>('[data-key]') ?? []) {
      const k = el.dataset.key!
      const on = k === 'lt' ? s.lt > 0 : k === 'rt' ? s.rt > 0 : (s.b & Number(k)) !== 0
      if (el.dataset.down !== String(on)) el.dataset.down = String(on)
    }
  }

  useEffect(() => {
    const timer = setInterval(() => {
      if (last.current && performance.now() - last.current.at >= KEEPALIVE_MS) push(true)
    }, KEEPALIVE_MS)
    push(true)
    return () => {
      clearInterval(timer)
      off(TOUCH_SLOT)
    }
    // Mounted once per gamepad session; pad/off come from the stream, which outlives it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** What one finger holds now; an empty set lets go. */
  const hold = (id: number, keys: Key[]): void => {
    if (keys.length) held.current.set(id, new Set(keys))
    else held.current.delete(id)
    push()
  }

  /** Pointer handlers for a zone that maps a point inside it to the keys it presses. */
  const zone = (hit: (x: number, y: number, r: DOMRect) => Key[]): Handlers => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      hold(e.pointerId, hit(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (held.current.has(e.pointerId) || e.buttons) hold(e.pointerId, hit(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => hold(e.pointerId, []),
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => hold(e.pointerId, [])
  })
  const button = (k: Key) => zone(() => [k])

  // A B X Y: the buttons a point is on, with some reach so a thumb between two presses both.
  const faceHit = (x: number, y: number, r: DOMRect): Key[] => {
    const out: Key[] = []
    for (const el of root.current?.querySelectorAll<HTMLElement>('.tp-face [data-key]') ?? []) {
      const b = el.getBoundingClientRect()
      const d = Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2))
      // Its own size, not the pressed (scaled-down) one: holding a button mustn't shrink its reach.
      if (d <= el.offsetWidth * 0.68) out.push(Number(el.dataset.key))
    }
    if (!out.length) {
      // Off every button but inside the cluster: the nearest one.
      let best: { k: number; d: number } | null = null
      for (const el of root.current?.querySelectorAll<HTMLElement>('.tp-face [data-key]') ?? []) {
        const b = el.getBoundingClientRect()
        const d = Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2))
        if (!best || d < best.d) best = { k: Number(el.dataset.key), d }
      }
      if (best && best.d < r.width / 2) out.push(best.k)
    }
    return out
  }

  // D-pad: the direction from its middle, in eight parts, so diagonals press two.
  const dpadHit = (x: number, y: number, r: DOMRect): Key[] => dpadBits(x - (r.left + r.width / 2), y - (r.top + r.height / 2), r.width)

  return (
    <div ref={root} className="touch-pad" role="group" aria-label="Gamepad" onContextMenu={(e) => e.preventDefault()}>
      <Stick side="left" sticks={sticks} push={push} />
      <Stick side="right" sticks={sticks} push={push} />

      <div className="tp-dpad" role="group" aria-label="D-pad" {...zone(dpadHit)}>
        {DPAD.map((d) => (
          <span key={d.bit} className={`tp-dir ${d.cls}`} data-key={d.bit} aria-label={d.label} role="button" />
        ))}
      </div>

      <div className="tp-face" role="group" aria-label="A, B, X and Y" {...zone(faceHit)}>
        {FACE.map((f) => (
          <span key={f.bit} className={`tp-btn ${f.cls}`} data-key={f.bit} role="button" aria-label={f.label}>
            {f.label}
          </span>
        ))}
      </div>

      <div className="tp-middle">
        <span className="tp-small" data-key={XB.back} role="button" aria-label="View" {...button(XB.back)}>
          <ViewGlyph />
        </span>
        <span className="tp-small tp-guide" data-key={XB.guide} role="button" aria-label="Xbox button" {...button(XB.guide)}>
          <GuideGlyph />
        </span>
        <span className="tp-small" data-key={XB.start} role="button" aria-label="Menu" {...button(XB.start)}>
          <MenuGlyph />
        </span>
      </div>

      {/* Last, so the sticks' wide touch areas never cover them. */}
      <Shoulder side="left" bumper={button(XB.lb)} trigger={button('lt')} />
      <Shoulder side="right" bumper={button(XB.rb)} trigger={button('rt')} />
    </div>
  )
}

/** Pointer handlers a zone hands its element. */
type Handlers = {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void
  onPointerCancel: (e: React.PointerEvent<HTMLElement>) => void
}

function Shoulder({ side, bumper, trigger }: { side: 'left' | 'right'; bumper: Handlers; trigger: Handlers }) {
  const l = side === 'left'
  return (
    <div className={`tp-shoulder tp-shoulder-${side}`}>
      <span className="tp-trigger" data-key={l ? 'lt' : 'rt'} role="button" aria-label={l ? 'Left trigger' : 'Right trigger'} {...trigger}>
        {l ? 'LT' : 'RT'}
      </span>
      <span className="tp-bumper" data-key={l ? XB.lb : XB.rb} role="button" aria-label={l ? 'Left bumper' : 'Right bumper'} {...bumper}>
        {l ? 'LB' : 'RB'}
      </span>
    </div>
  )
}

/** An analog stick: drag from its middle; double-tap and hold to click it. */
function Stick({
  side,
  sticks,
  push
}: {
  side: 'left' | 'right'
  sticks: React.RefObject<{ lx: number; ly: number; rx: number; ry: number; l3: boolean; r3: boolean }>
  push: () => void
}) {
  const knob = useRef<HTMLSpanElement>(null)
  const base = useRef<HTMLDivElement>(null)
  const finger = useRef<number | null>(null)
  const tap = useRef({ downAt: 0, upAt: 0, moved: false })
  const l = side === 'left'

  /** Thumb at (x, y) in radii from the middle. */
  const set = (x: number, y: number, click?: boolean): void => {
    const s = sticks.current
    const a = stickAxes(x, y)
    if (l) {
      s.lx = a.x
      s.ly = a.y
      if (click !== undefined) s.l3 = click
    } else {
      s.rx = a.x
      s.ry = a.y
      if (click !== undefined) s.r3 = click
    }
    if (knob.current) knob.current.style.transform = `translate(${a.nx * 75}%, ${a.ny * 75}%)`
    if (base.current && click !== undefined) base.current.dataset.down = String(click)
    push()
  }

  const move = (e: React.PointerEvent<HTMLElement>): void => {
    const r = base.current!.getBoundingClientRect()
    const rad = r.width / 2
    const x = (e.clientX - (r.left + rad)) / rad
    const y = (e.clientY - (r.top + rad)) / rad
    if (Math.hypot(x, y) > 0.25) tap.current.moved = true
    set(x, y)
  }

  return (
    <div
      className={`tp-stick-zone tp-stick-${side}`}
      role="slider"
      aria-label={l ? 'Left stick' : 'Right stick'}
      aria-valuetext="Drag to move, double-tap and hold to click"
      onPointerDown={(e) => {
        if (finger.current !== null) return
        finger.current = e.pointerId
        e.currentTarget.setPointerCapture(e.pointerId)
        const now = performance.now()
        const t = tap.current
        // A real first tap (short, still) ended just now; none yet doesn't count.
        const click = t.upAt > 0 && now - t.upAt < DOUBLE_TAP_MS && t.upAt - t.downAt < DOUBLE_TAP_MS && !t.moved
        t.downAt = now
        t.moved = false
        if (click) set(0, 0, true)
        move(e)
      }}
      onPointerMove={(e) => e.pointerId === finger.current && move(e)}
      onPointerUp={(e) => {
        if (e.pointerId !== finger.current) return
        finger.current = null
        tap.current.upAt = performance.now()
        set(0, 0, false)
      }}
      onPointerCancel={(e) => {
        if (e.pointerId !== finger.current) return
        finger.current = null
        set(0, 0, false)
      }}
    >
      <div ref={base} className="tp-stick" data-key={l ? XB.ls : XB.rs}>
        <span ref={knob} className="tp-knob" />
      </div>
    </div>
  )
}

function ViewGlyph() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="2.5" y="3.5" width="10" height="8" rx="1.5" />
      <rect x="7.5" y="8.5" width="10" height="8" rx="1.5" />
    </svg>
  )
}

function MenuGlyph() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 6h12M4 10h12M4 14h12" />
    </svg>
  )
}

/** A plain round "home" mark for the guide button (not the console maker's logo). */
function GuideGlyph() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="10" cy="10" r="6.5" />
      <circle cx="10" cy="10" r="2" fill="currentColor" stroke="none" />
    </svg>
  )
}
