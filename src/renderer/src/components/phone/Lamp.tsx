import { useEffect, useRef, type RefObject } from 'react'
import type { Phase } from '@/lib/call'

const ROWS = 19

/**
 * The voice lamp: a switchboard's field of jacks. Your voice pushes rings out from the middle, the
 * agent's draws them in, and while it works a light goes round.
 */
export function VoiceLamp({ phase, level }: { phase: Phase; level: RefObject<number> }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const now = useRef(phase)
  now.current = phase
  useEffect(() => {
    const c = ref.current!
    const g = c.getContext('2d')!
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'off'
    let frame = 0
    let size = 0
    let smooth = 0
    /** How much each behaviour shows, so one melts into the next. */
    const mix = { talk: 0, read: 0, work: 0 }
    const measure = new ResizeObserver(([e]) => {
      const dpr = Math.min(3, devicePixelRatio || 1)
      size = e!.contentRect.width
      c.width = c.height = Math.round(size * dpr)
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
    })
    measure.observe(c)
    const draw = (ms: number): void => {
      frame = requestAnimationFrame(draw)
      if (!size) return
      const p = now.current
      const t = still ? 0 : ms / 1000
      smooth += (level.current - smooth) * (level.current > smooth ? 0.35 : 0.08)
      if (p === 'speaking') level.current *= 0.93
      mix.talk += ((p === 'listening' ? 1 : 0) - mix.talk) * 0.1
      mix.read += ((p === 'speaking' ? 1 : 0) - mix.read) * 0.1
      mix.work += ((p === 'working' || p === 'writing' ? 1 : 0) - mix.work) * 0.1
      const ink = getComputedStyle(c).color
      g.clearRect(0, 0, size, size)
      g.fillStyle = ink
      const step = size / ROWS
      const mid = (ROWS - 1) / 2
      for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < ROWS; x++) {
          const dx = x - mid
          const dy = y - mid
          const d = Math.hypot(dx, dy) / mid
          if (d > 1.03) continue
          const reach = 1 - d
          const ring = 0.5 + 0.5 * Math.cos(d * 9 - t * 5)
          const draws = 0.5 + 0.5 * Math.cos(d * 9 + t * 4)
          const turn = (((Math.atan2(dy, dx) / (2 * Math.PI) - t * 0.45) % 1) + 1) % 1
          const talk = (0.16 + smooth * 0.9) * (0.35 + 0.65 * ring) * (0.3 + reach) + (still ? 0.1 : 0)
          const read = (0.28 + smooth * 0.55) * (0.3 + 0.7 * draws) * (0.45 + 0.6 * reach)
          const work = Math.pow(turn, 5) * (d > 0.3 ? 0.75 : d * 2.2) + (still && d > 0.6 && d < 0.8 ? 0.5 : 0)
          const on = Math.min(1, mix.talk * talk + mix.read * read + mix.work * work)
          g.globalAlpha = 0.2 + 0.8 * on
          g.beginPath()
          g.arc((x + 0.5) * step, (y + 0.5) * step, step * (0.09 + 0.36 * on), 0, 7)
          g.fill()
        }
      }
    }
    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
      measure.disconnect()
    }
  }, [level])
  return <canvas ref={ref} className="block aspect-square w-full text-chalk" aria-hidden />
}
