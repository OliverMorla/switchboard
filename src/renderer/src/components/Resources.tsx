import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from './ui/motion'
import { EyeOff, SlidersHorizontal, Thermometer, TriangleAlert } from 'lucide-react'
import { setUi, toast, useStore } from '@/lib/store'
import { ModeSwitch } from './ModeSwitch'
import type { ResourceInfo } from '@shared/protocol'
import { busiest, HIGH, isHot, linesIn, readings, roomSummary, share, size, usedOf, useHasResources, useResources } from '@/lib/resources'
import { Tip } from './ui/tooltip'

/**
 * How busy the hub's computer is. `ResourceHud` is the desktop's: four small meters at the foot of
 * the sidebar, details on click. `ResourceStrip` and `ResourceDetails` are its two halves, for
 * anywhere else (the phone): both read for themselves and only while they're on screen.
 */

/** No slide to the new width: new readings come every 3 seconds, and each slide redraws the window on every frame for a while. */
function Bar({ pct, high, label, text }: { pct?: number; high: boolean; label: string; text?: string }) {
  return (
    <span
      className="block h-[3px] overflow-hidden rounded-full bg-rail-2"
      {...(text ? { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct ?? 0, 'aria-valuetext': text } : { 'aria-hidden': true })}
    >
      <span className={`block h-full rounded-full ${high ? 'bg-flame' : 'bg-fog'}`} style={{ width: `${pct ?? 0}%` }} />
    </span>
  )
}

/** RAM, CPU, GPU and disk, side by side. `large` for the phone's text size. */
export function ResourceStrip({ large = false }: { large?: boolean }) {
  const list = readings(useResources())
  const temps = useStore((s) => s.ui.resourceTemps)
  return (
    // Never narrower than its numbers; in a narrow sidebar the temperature goes under the percentage.
    <span className="@container block w-full">
      <span className={`grid ${large ? 'res-strip gap-4' : 'gap-2 @min-[260px]:gap-3'}`} style={{ gridTemplateColumns: list.map((r) => `minmax(max-content, ${temps && r.temp !== undefined ? 1.4 : 1}fr)`).join(' ') }}>
        {list.map((r) => (
          <span key={r.id} className="flex min-w-0 flex-col">
            <span className={`flex items-center gap-1 leading-[1rem] text-fog ${large ? 'text-ui' : 'text-tag'}`}>
              {r.label}
              {(r.high || r.warn || (temps && r.hot)) && <TriangleAlert size={large ? 12 : 10} className="flex-none text-flame" aria-hidden />}
            </span>
            <span className={`mb-1 flex flex-1 flex-col whitespace-nowrap tabular-nums @min-[220px]:flex-row @min-[220px]:items-baseline @min-[220px]:gap-1 ${large ? 'text-h2 leading-[1.5rem]' : 'text-ui leading-[1.125rem]'}`}>
              <span className={r.high ? 'font-semibold text-flame' : 'font-medium text-chalk'}>{r.pct === undefined ? '–' : `${r.pct}%`}</span>
              {temps && r.temp !== undefined && <span className={`${large ? 'text-title' : 'text-meta'} ${r.hot ? 'font-semibold text-flame' : 'text-fog'}`}>{r.temp}°</span>}
            </span>
            <Bar pct={r.pct} high={r.high} label={r.label} />
          </span>
        ))}
      </span>
    </span>
  )
}

/** `long`: the name for screen readers, where the rows around it don't say the rest. */
function Line({ name, long = name, value, pct, high, sub, large }: { name: string; long?: string; value: string; pct?: number; high: boolean; sub?: ReactNode; large: boolean }) {
  return (
    <div>
      <div className={`mb-1.5 flex items-baseline gap-3 ${large ? 'text-body' : 'text-ui'}`}>
        <span className="min-w-0 flex-1 truncate text-chalk" title={long}>
          {name}
        </span>
        {high && (
          <span className="flex flex-none items-center gap-1 self-center font-medium text-flame">
            <TriangleAlert size={12} aria-hidden /> High
          </span>
        )}
        <span className="flex-none text-fog tabular-nums">{value}</span>
      </div>
      {pct !== undefined && <Bar pct={pct} high={high} label={long} text={value} />}
      {sub && <div className={`mt-1.5 text-fog empty:hidden ${large ? 'text-body' : 'text-meta'}`}>{sub}</div>}
    </div>
  )
}

function Group({ title, large, children }: { title: string; large: boolean; children: ReactNode }) {
  return (
    <section>
      <h3 className={`mb-2.5 font-medium text-fog ${large ? 'text-body' : 'text-meta'}`}>{title}</h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  )
}

/** Who keeps the processor busy, and the way to its temperature where Windows needs a driver for it (that setting isn't on phones). */
function CpuSub({ i, offer }: { i: ResourceInfo; offer: boolean }) {
  const who = useStore((s) => busiest(i, s.sessions))
  const off = offer && i.cpuTemp === undefined && i.cpuSensor === 'off'
  const admin = useStore((s) => !!s.me?.admin)
  if (!who && !(off && admin)) return null
  return (
    <span className="flex flex-col items-start gap-1">
      {who && <span>{who}</span>}
      {off && admin && (
        <button className="min-h-6 text-left text-fog underline decoration-rail-2 underline-offset-2 hover:text-chalk" onClick={() => useStore.setState({ settings: 'limits' })}>
          Set up its temperature
        </button>
      )}
    </span>
  )
}

/** Everything that's known: memory on Windows and in WSL with their lines and caps, processor, graphics and every drive. */
export function ResourceDetails({ large = false }: { large?: boolean }) {
  const i = useResources()
  const temps = useStore((s) => s.ui.resourceTemps)
  if (!i) return <p className={`text-fog ${large ? 'text-body' : 'text-ui'}`}>Reading…</p>
  const room = roomSummary(i)
  const degrees = (part: 'cpu' | 'gpu' | 'disk', t?: number): string => (temps && t !== undefined ? `${t} °C${isHot(part, t) ? ', hot' : ''}` : '')
  return (
    <div className={`flex flex-col ${large ? 'gap-7' : 'gap-5'}`}>
      <p className={`flex gap-2.5 leading-relaxed text-chalk ${large ? 'text-body' : 'text-ui'}`}>
        {!room.ok && <TriangleAlert size={large ? 18 : 15} className="mt-[3px] flex-none text-flame" aria-hidden />}
        {room.text}
      </p>
      <Group title="Memory" large={large}>
        {i.envs.flatMap((e) => {
          const p = share(e.usedGb, e.totalGb)
          // A cap on the lines apart from the place's own size (Windows) gets its own bar.
          const cap = e.id === 'local' && e.capGb ? e.capGb : 0
          const c = share(e.capUsedGb ?? 0, cap)
          return [
            <Line
              key={e.id}
              large={large}
              name={e.name}
              value={e.running ? usedOf(e.usedGb, e.totalGb) : 'Not running'}
              pct={e.running ? p : undefined}
              high={e.running && p >= HIGH}
              sub={!e.running ? `Can take up to ${size(e.totalGb)}` : cap ? undefined : linesIn(e)}
            />,
            ...(cap ? [<Line key={`${e.id}-cap`} large={large} name={linesIn(e)} long={`${linesIn(e)} on ${e.name}`} value={`${usedOf(e.capUsedGb ?? 0, cap)} limit`} pct={c} high={c >= HIGH} />] : [])
          ]
        })}
      </Group>
      {(i.cpu !== undefined || i.gpus.length > 0) && (
        <Group title="Processor and graphics" large={large}>
          {i.cpu !== undefined && <Line large={large} name="Processor" value={[`${i.cpu}%`, degrees('cpu', i.cpuTemp)].filter(Boolean).join(', ')} pct={i.cpu} high={i.cpu >= HIGH} sub={<CpuSub i={i} offer={temps && !large} />} />}
          {i.gpus.map((g, n) => (
            <Line
              key={`${n}:${g.name}`}
              large={large}
              name={g.name}
              value={[g.pct !== undefined && `${g.pct}%`, degrees('gpu', g.temp)].filter(Boolean).join(', ')}
              pct={g.pct}
              high={(g.pct ?? 0) >= HIGH}
              sub={g.totalGb ? `${usedOf(g.usedGb ?? 0, g.totalGb)} of its own memory` : undefined}
            />
          ))}
        </Group>
      )}
      {i.disks.length > 0 && (
        <Group title="Disk space used" large={large}>
          {i.disks.map((d) => {
            const p = share(d.usedGb, d.totalGb)
            return <Line key={d.name} large={large} name={d.name} value={[usedOf(d.usedGb, d.totalGb), degrees('disk', d.temp)].filter(Boolean).join(', ')} pct={p} high={p >= HIGH} />
          })}
        </Group>
      )}
    </div>
  )
}

/** The sidebar's meters, with everything behind them on click. Hide it there or in Settings → Limits. */
export function ResourceHud() {
  const on = useStore((s) => s.ui.resourceHud)
  const can = useHasResources()
  return on && can ? <Hud /> : null
}

function Hud() {
  const [open, setOpen] = useState(false)
  const settings = useStore((s) => !!s.settings)
  // Its links lead there; it would stay on top of it.
  useEffect(() => void (settings && setOpen(false)), [settings])
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const host = useStore((s) => s.hub?.hostname)
  const list = readings(useStore((s) => s.resources))
  const temps = useStore((s) => s.ui.resourceTemps)

  useEffect(() => {
    if (!open) return
    panel.current?.focus({ preventScroll: true })
    const down = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      button.current?.focus()
    }
    window.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('keydown', key, true)
    }
  }, [open])

  const known = list.filter((r) => r.pct !== undefined)
  return (
    <div
      ref={box}
      className="relative flex-none border-t border-rail/70 px-3 py-2"
      // Tabbing on past its last button puts it away.
      onBlur={(e) => open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <ModeSwitch />
      <Tip label="How busy this computer is">
        <button
          ref={button}
          className="w-full rounded-[8px] px-2 pt-1.5 pb-2.5 text-left transition-colors hover:bg-raise aria-expanded:bg-raise"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={known.length ? `This computer: ${known.map((r) => `${r.long} ${r.pct}%${r.high ? ', high' : ''}${temps && r.temp !== undefined ? `, ${r.temp} degrees${r.hot ? ', hot' : ''}` : ''}${r.warn ? `, ${r.warn}` : ''}`).join('. ')}. Show details` : 'How busy this computer is'}
          onClick={() => setOpen((v) => !v)}
        >
          <ResourceStrip />
        </button>
      </Tip>
      <MotionGroup group="overlays">
        <AnimatePresence>
          {open && (
            <m.div
              id={id}
              role="dialog"
              aria-label={`How busy ${host ?? 'this computer'} is`}
              // Never up into the title bar: the window would take the clicks there as dragging it.
              className="no-drag absolute bottom-[calc(100%+6px)] left-3 z-50 flex max-h-[min(640px,calc(100vh-200px))] w-[320px] max-w-[calc(100vw-24px)] flex-col rounded-[12px] bg-raise shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)]"
              style={{ transformOrigin: 'bottom left' }}
              initial={{ opacity: 0, scale: 0.97, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
              transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
            >
              {/* Focusable, so the arrow keys scroll it. */}
              <div ref={panel} tabIndex={0} role="group" aria-label="Readings" className="min-h-0 flex-1 overflow-y-auto rounded-t-[12px] p-5 -outline-offset-2">
                <h2 className="mb-3 truncate text-title font-semibold tracking-[-0.01em]">{host ?? 'This computer'}</h2>
                <ResourceDetails />
              </div>
              <div className="flex flex-none gap-1 border-t border-rail-2 p-2">
                <button className="btn btn-ghost flex-1 !justify-start" onClick={() => (setOpen(false), useStore.setState({ settings: 'limits' }))}>
                  <SlidersHorizontal size={14} aria-hidden /> Memory limits
                </button>
                <Tip label="Show temperatures">
                  <button className="btn btn-ghost" aria-pressed={temps} aria-label="Show temperatures" onClick={() => setUi({ resourceTemps: !temps })}>
                    <Thermometer size={14} className={temps ? 'text-flame' : ''} aria-hidden />
                  </button>
                </Tip>
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setUi({ resourceHud: false })
                    toast('Hidden. Turn it back on in Settings → Limits.', 'info', { label: 'Undo', run: () => setUi({ resourceHud: true }) })
                  }}
                >
                  <EyeOff size={14} aria-hidden /> Hide
                </button>
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </MotionGroup>
    </div>
  )
}
