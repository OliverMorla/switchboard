import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { PATH_LABEL } from '@/lib/netpath'
import { createPortal } from 'react-dom'
import { m } from 'motion/react'
import { Check, ChevronDown, X } from 'lucide-react'
import type { PadSupport, StreamSettings } from '@shared/protocol'
import { BITRATES, colorDefaults, FRAME_RATES, FULL_COLOR_CODECS, fullColor, MAX_MBPS, modeDefaults, targetSize } from '@shared/stream'
import type { StreamStats } from '@/lib/stream'
import type { MouseMode } from '@shared/cursor'
import { Switch } from './ui'

const ease = [0.23, 1, 0.32, 1] as const

const MODES: { id: StreamSettings['mode']; title: string; desc: string }[] = [
  { id: 'balanced', title: 'Balanced', desc: 'For desktop work: sharp text, smooth motion.' },
  { id: 'gaming', title: 'Gaming', desc: 'Keeps the frame rate, sends sound, and turns on the captured mouse.' }
]

/** What the Mouse button says for each mode (shared/cursor.ts). */
export const MOUSE_LABEL: Record<MouseMode, string> = { direct: 'Direct mouse', separate: 'Two pointers', locked: 'Captured mouse' }

/** The mouse modes, for the bar's Mouse menu and Settings. `rtc`: the direct stream is up (Captured needs it). */
export function mouseChoices(host: string, rtc = true): Choice<MouseMode>[] {
  return [
    { v: 'direct', label: 'Direct', sub: 'One pointer, with no delay. Click outside the screen to use this computer.' },
    { v: 'separate', label: 'Two pointers', sub: `Yours, plus ${host}’s a moment behind it.` },
    { v: 'locked', label: 'Captured', sub: 'For games. Press Esc to release the mouse.', off: rtc ? undefined : 'Needs a direct connection' }
  ]
}

const CODEC_LABEL: Record<string, string> = { auto: 'Auto', h264: 'H.264', av1: 'AV1', vp9: 'VP9' }
const MIME: Record<string, string> = { h264: 'video/H264', av1: 'video/AV1', vp9: 'video/VP9' }

export interface Caps {
  recv: string[]
  sharp: boolean
}

/** One choice in a stream setting: what it's called, a short note, and why it can't be picked. */
export interface Choice<T> {
  v: T
  label: string
  sub?: string
  /** Why it can't be picked here; set means disabled. */
  off?: string
}

/** Every stream setting's choices, for the floating menu and the sheet alike. */
export function streamChoices(o: { settings: StreamSettings; caps: Caps | null; native: { w: number; h: number }; fit: { w: number; h: number }; host: string }) {
  const { settings, caps, native, fit, host } = o
  const can = new Set(caps?.recv ?? [])
  // A screen past 4K streams at 4K (stream.ts MAX_STREAM): say the size that's really sent.
  const sent = targetSize(native, { res: 0 })
  const capped = sent.w < native.w
  const res: Choice<number>[] = [{ v: 0, label: capped ? 'Full' : 'Native', sub: capped ? `${sent.w}×${sent.h}, the most hardware video handles` : `${native.w}×${native.h}` }]
  if (fit.w < native.w || fit.h < native.h) res.push({ v: -1, label: 'This screen', sub: `${Math.min(fit.w, native.w)}×${Math.min(fit.h, native.h)}` })
  for (const h of [2160, 1440, 1080, 720]) if (h < sent.h) res.push({ v: h, label: `${h}p` })
  const full = fullColor(settings)
  const codecs = (full ? [...FULL_COLOR_CODECS] : ['auto', 'h264', 'av1', 'vp9']) as StreamSettings['codec'][]
  return {
    mode: MODES.map((m): Choice<StreamSettings['mode']> => ({ v: m.id, label: m.title, sub: m.desc })),
    res,
    fps: FRAME_RATES.map((v): Choice<number> => ({ v, label: `${v} fps`, sub: v === 120 ? `Needs a 120 Hz display on ${host}` : undefined })),
    mbps: BITRATES.map((v): Choice<number> => (v ? { v, label: `${v} Mbps` } : { v, label: 'Auto', sub: 'Starts high and follows the connection' })),
    codec: codecs.map(
      (c): Choice<StreamSettings['codec']> => ({
        v: c,
        label: CODEC_LABEL[c]!,
        sub: c === 'auto' ? 'H.264, hardware-encoded almost everywhere' : c === 'av1' ? 'Fewest bits for the picture' : c === 'vp9' && full ? 'Encodes fastest in 4:4:4' : undefined,
        off: !full && c !== 'auto' && can.size > 0 && !can.has(MIME[c]!) ? 'This device can’t decode it' : undefined
      })
    ),
    color: [
      { v: '420', label: '4:2:0', sub: 'Hardware encoded, lowest delay' },
      { v: '444', label: '4:4:4', sub: `Full color for crisp text, encoded on ${host}’s processor`, off: caps?.sharp ? undefined : 'This device can’t decode full-color video' }
    ] as Choice<StreamSettings['color']>[]
  }
}

/** A setting change, with what each mode or color brings along. */
export function settingPatch(settings: StreamSettings, key: keyof StreamSettings, v: unknown): Partial<StreamSettings> {
  if (key === 'mode') return modeDefaults(v as StreamSettings['mode'], settings)
  if (key === 'color') return colorDefaults(v as StreamSettings['color'], settings)
  return { [key]: v }
}

/** Stream settings, as a sheet over the remote screen: at the side on a PC, from the bottom on a phone. */
export function StreamSheet({
  settings,
  onChange,
  caps,
  native,
  fit,
  host,
  rtc,
  audioFromHost,
  pads,
  padSupport,
  showStats,
  onShowStats,
  onClose
}: {
  settings: StreamSettings
  onChange: (patch: Partial<StreamSettings>) => void
  caps: Caps | null
  native: { w: number; h: number }
  fit: { w: number; h: number }
  host: string
  rtc: boolean
  audioFromHost?: boolean
  pads: number
  padSupport?: PadSupport
  showStats: boolean
  onShowStats: (v: boolean) => void
  onClose: () => void
}) {
  const full = fullColor(settings)
  const c = streamChoices({ settings, caps, native, fit, host })
  const pick = (key: keyof StreamSettings, v: unknown): void => onChange(settingPatch(settings, key, v))

  return (
    <m.section
      className="glass-sheet absolute z-20 flex flex-col overflow-hidden max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[82dvh] max-sm:rounded-t-[22px] sm:top-[calc(env(safe-area-inset-top)+64px)] sm:right-3 sm:bottom-3 sm:w-[360px] sm:rounded-[20px]"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16, transition: { duration: 0.14 } }}
      transition={{ duration: 0.22, ease }}
      aria-labelledby="stream-title"
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}
    >
      <header className="flex flex-none items-center justify-between gap-3 px-5 pt-4 pb-2">
        <h2 id="stream-title" className="text-title font-semibold tracking-[-0.01em] text-neutral-50">
          Stream
        </h2>
        <button className="glass-btn !h-9 !w-9" aria-label="Close stream settings" onClick={onClose}>
          <X size={16} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pt-2 pb-[calc(env(safe-area-inset-bottom)+20px)]">
        {!rtc && (
          <p className="rounded-[12px] bg-white/[0.06] p-3 text-ui leading-relaxed text-neutral-300">
            This connection sends pictures through Switchboard, because a direct one didn’t work. These settings apply the next time a direct connection works.
          </p>
        )}

        <Group label="Mode">
          <div className="flex flex-col gap-2" role="radiogroup" aria-label="Mode">
            {c.mode.map((m) => {
              const off = !!m.off
              const on = settings.mode === m.v
              return (
                <button
                  key={m.v}
                  role="radio"
                  aria-checked={on}
                  disabled={off}
                  className={`rounded-[14px] px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed ${
                    on ? 'bg-white/[0.12] shadow-[inset_0_0_0_1.5px_var(--color-flame)]' : 'bg-white/[0.05] hover:bg-white/[0.09]'
                  }`}
                  onClick={() => pick('mode', m.v)}
                >
                  <span className={`block text-body font-semibold ${off ? 'text-neutral-500' : 'text-neutral-50'}`}>{m.label}</span>
                  <span className={`mt-0.5 block text-ui leading-snug ${off ? 'text-neutral-500' : 'text-neutral-400'}`}>{m.off ?? m.sub}</span>
                </button>
              )
            })}
          </div>
        </Group>

        <Group label="Color" hint={full ? `Full color keeps small text and colored lines crisp. It’s encoded on ${host}’s processor, so it can add delay.` : 'Hardware-encoded video with the lowest delay.'}>
          <Chips label="Color" value={settings.color} options={c.color.map((o) => ({ v: o.v, label: o.label, disabled: !!o.off, why: o.off }))} onPick={(v) => pick('color', v)} />
        </Group>

        <Group label="Resolution">
          <Chips label="Resolution" value={settings.res} options={c.res} onPick={(v) => pick('res', v)} />
        </Group>

        <Group label="Frame rate" hint={settings.fps === 120 ? `120 fps needs a 120 Hz display on ${host}.` : undefined}>
          <Chips label="Frame rate" value={settings.fps} options={c.fps.map((o) => ({ v: o.v, label: o.label }))} onPick={(v) => pick('fps', v)} />
        </Group>

        <Bitrate mbps={settings.mbps} onChange={(mbps) => onChange({ mbps })} />

        <Group label="Codec" hint={full ? 'VP9 encodes faster; AV1 needs fewer bits for the same picture.' : 'Auto uses H.264, which is hardware-encoded on nearly every computer and decoded in hardware on phones.'}>
          <Chips label="Codec" value={settings.codec} options={c.codec.map((o) => ({ v: o.v, label: o.label, disabled: !!o.off, why: o.off }))} onPick={(v) => pick('codec', v)} />
        </Group>

        <div className="flex flex-col gap-4">
          <Toggle
            label="Sound"
            hint={settings.audio && rtc && audioFromHost === false ? `${host} isn’t sending sound. Sound comes from Windows computers.` : undefined}
            on={settings.audio}
            onChange={(audio) => onChange({ audio })}
          />
          <Toggle label="Show stats" on={showStats} onChange={onShowStats} />
        </div>

        <Group label="Controllers">
          <p className="text-ui leading-relaxed text-neutral-300">
            {padSupport === 'unsupported' ? (
              `Controllers work when ${host} runs Windows.`
            ) : padSupport === 'driver' ? (
              <>
                To use controllers, install the{' '}
                <a className="text-neutral-50 underline underline-offset-2" href="https://github.com/nefarius/ViGEmBus/releases/latest" target="_blank" rel="noreferrer">
                  ViGEmBus driver
                </a>{' '}
                on {host}, then reconnect.
              </>
            ) : pads ? (
              `${pads} connected, as Xbox controllers on ${host}.`
            ) : (
              'None connected. Press a button on a controller to connect it.'
            )}
          </p>
        </Group>
      </div>
    </m.section>
  )
}

function Group({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className="text-ui font-medium text-neutral-400">{label}</h3>
      {children}
      {hint && <p className="text-ui leading-snug text-neutral-400">{hint}</p>}
    </div>
  )
}

function Chips<T extends string | number>({
  label,
  value,
  options,
  onPick
}: {
  label: string
  value: T
  options: { v: T; label: string; sub?: string; disabled?: boolean; why?: string }[]
  onPick: (v: T) => void
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = o.v === value
        return (
          <button
            key={String(o.v)}
            role="radio"
            aria-checked={on}
            disabled={o.disabled}
            title={o.disabled ? (o.why ?? 'This device can’t decode it') : undefined}
            className={`flex min-h-9 items-center gap-1.5 rounded-[10px] px-3 text-ui font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:text-neutral-600 ${
              on ? 'bg-neutral-50 text-neutral-950' : 'bg-white/[0.07] text-neutral-200 hover:bg-white/[0.13]'
            }`}
            onClick={() => onPick(o.v)}
          >
            {o.label}
            {o.sub && <span className={on ? 'text-neutral-600' : 'text-neutral-400'}>{o.sub}</span>}
          </button>
        )
      })}
    </div>
  )
}

function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-body text-neutral-100">{label}</span>
        <Switch on={on} onChange={onChange} label={label} />
      </div>
      {hint && <p className="mt-1.5 text-ui leading-snug text-neutral-400">{hint}</p>}
    </div>
  )
}

function Bitrate({ mbps, onChange }: { mbps: number; onChange: (v: number) => void }) {
  const id = useId()
  const auto = mbps === 0
  return (
    <div className="flex flex-col gap-3">
      <Toggle
        label="Automatic bitrate"
        hint={auto ? 'Starts high and adapts to the connection.' : 'A fixed ceiling. Higher looks better on a fast network and stutters on a slow one.'}
        on={auto}
        onChange={(v) => onChange(v ? 0 : 40)}
      />
      {!auto && (
        <div className="flex items-center gap-3">
          <label htmlFor={id} className="sr-only">
            Bitrate in megabits per second
          </label>
          <input
            id={id}
            type="range"
            min={5}
            max={MAX_MBPS}
            step={5}
            value={mbps}
            onChange={(e) => onChange(Number(e.target.value))}
            className="h-6 flex-1 accent-[var(--color-flame)]"
          />
          <output htmlFor={id} className="w-[72px] text-right text-ui font-medium tabular-nums text-neutral-50">
            {mbps} Mbps
          </output>
        </div>
      )}
    </div>
  )
}

const short = (name?: string): string | undefined => {
  if (!name) return undefined
  const m = /\(([^)]+)\)/.exec(name)
  return (m?.[1] ?? name).replace(/VideoEncodeAccelerator|VideoDecoder|Encoder$/g, '').trim() || name
}

/** Live numbers over the picture: what you're getting and what limits it. */
export function StatsOverlay({ s }: { s: StreamStats | null }) {
  const rows: [string, string][] = []
  if (s) {
    if (s.w && s.h) rows.push(['Picture', `${s.w}×${s.h}${s.fps ? `, ${Math.round(s.fps)} fps` : ''}`])
    if (s.mbps !== undefined) rows.push(['Bitrate', `${s.mbps.toFixed(1)} Mbps`])
    if (s.codec) rows.push(['Codec', `${CODEC_LABEL[s.codec.toLowerCase()] ?? s.codec.toUpperCase()} ${s.sharp ? '4:4:4' : '4:2:0'}`])
    if (s.enc || s.hwEncode !== undefined) rows.push(['Encoder', `${s.hwEncode ? 'Hardware' : 'Software'}${short(s.enc) ? ` (${short(s.enc)})` : ''}${s.encMs ? `, ${s.encMs.toFixed(1)} ms` : ''}`])
    if (s.decoder || s.hwDecode !== undefined) rows.push(['Decoder', `${s.hwDecode ? 'Hardware' : 'Software'}${s.decodeMs ? `, ${s.decodeMs.toFixed(1)} ms` : ''}`])
    if (s.rttMs !== undefined || s.path) rows.push(['Network', [s.path && PATH_LABEL[s.path], s.rttMs !== undefined && `${Math.round(s.rttMs)} ms round trip`, s.lossPct ? `${s.lossPct.toFixed(1)}% lost` : ''].filter(Boolean).join(', ')])
    if (s.bufferMs !== undefined) rows.push(['Buffer', `${Math.round(s.bufferMs)} ms`])
    if (s.limit && s.limit !== 'none') rows.push(['Held back by', s.limit === 'bandwidth' ? 'the network' : s.limit === 'cpu' ? 'the processor' : s.limit])
  }
  return (
    <div className="glass-sheet pointer-events-none absolute top-[calc(env(safe-area-inset-top)+64px)] left-3 z-10 rounded-[14px] px-3.5 py-3" role="group" aria-label="Stream stats">
      {rows.length ? (
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-ui tabular-nums">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-neutral-300">{k}</dt>
              <dd className="text-neutral-50">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-ui text-neutral-300">Measuring…</p>
      )}
    </div>
  )
}

/**
 * A setting in the floating bar, Parsec-style: the current value on a button, the choices in a
 * small glass menu under it. Drawn in a portal so the bar's scrolling can't clip it.
 */
export function BarSelect<T extends string | number>({
  name,
  value,
  text,
  choices,
  onPick,
  onOpen
}: {
  /** What the setting is, for screen readers and the menu's heading. */
  name: string
  value: T
  /** What the button shows. */
  text: string
  choices: Choice<T>[]
  onPick: (v: T) => void
  onOpen?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: 0, top: 0 })
  const id = useId()
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen

  const show = (on: boolean): void => {
    setOpen(on)
    onOpenRef.current?.(on)
  }
  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 268)), top: r.bottom + 8 })
  }, [open])
  useEffect(() => {
    if (!open) return
    // Land on the current choice; a press outside closes it.
    requestAnimationFrame(() => menu.current?.querySelector<HTMLElement>('[aria-checked=true]:not([disabled])')?.focus() ?? menu.current?.querySelector<HTMLElement>('[role=menuitemradio]:not([disabled])')?.focus())
    const down = (e: PointerEvent): void => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) {
        setOpen(false)
        onOpenRef.current?.(false)
      }
    }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [open])
  // Closing with the menu still open (the bar folded away): tell the bar it's shut.
  useEffect(() => () => void (open && onOpenRef.current?.(false)), [open])

  const keys = (e: React.KeyboardEvent): void => {
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      show(false)
      btn.current?.focus()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]:not([disabled])') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <>
      <button
        ref={btn}
        className="glass-btn !inline-flex !w-auto items-center gap-1 px-3 text-ui font-medium whitespace-nowrap tabular-nums"
        aria-label={`${name}: ${text}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => show(!open)}
      >
        {text}
        <ChevronDown size={13} className={`opacity-70 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open &&
        createPortal(
          <m.div
            ref={menu}
            id={id}
            role="menu"
            aria-label={name}
            className="glass-sheet fixed z-[60] w-[260px] rounded-[16px] p-1.5"
            style={at}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14, ease }}
            onKeyDown={keys}
          >
            <div className="px-2.5 pt-1.5 pb-1 text-meta font-medium text-neutral-400" aria-hidden>
              {name}
            </div>
            {choices.map((c) => {
              const on = c.v === value
              return (
                <button
                  key={String(c.v)}
                  role="menuitemradio"
                  aria-checked={on}
                  disabled={!!c.off}
                  className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left outline-none hover:bg-white/[0.08] focus-visible:bg-white/[0.12] disabled:cursor-not-allowed disabled:hover:bg-transparent"
                  onClick={() => {
                    if (!on) onPick(c.v)
                    show(false)
                    btn.current?.focus()
                  }}
                >
                  <span className="grid w-4 flex-none place-items-center text-[var(--color-flame)]">{on && <Check size={15} strokeWidth={2.5} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-ui font-medium tabular-nums ${c.off ? 'text-neutral-500' : 'text-neutral-50'}`}>{c.label}</span>
                    {(c.off ?? c.sub) && <span className="block text-meta leading-snug text-neutral-400">{c.off ?? c.sub}</span>}
                  </span>
                </button>
              )
            })}
          </m.div>,
          document.fullscreenElement ?? document.body
        )}
    </>
  )
}

/** The stream settings as dropdowns in the floating bar (on a PC). */
export function StreamBarMenus({
  settings,
  onChange,
  caps,
  native,
  fit,
  host,
  onOpen
}: {
  settings: StreamSettings
  onChange: (patch: Partial<StreamSettings>) => void
  caps: Caps | null
  native: { w: number; h: number }
  fit: { w: number; h: number }
  host: string
  onOpen: (open: boolean) => void
}) {
  const c = streamChoices({ settings, caps, native, fit, host })
  const label = <T,>(list: Choice<T>[], v: T, fallback: string): string => list.find((x) => x.v === v)?.label ?? fallback
  const pick =
    (key: keyof StreamSettings) =>
    (v: unknown): void =>
      onChange(settingPatch(settings, key, v))
  return (
    <div className="flex items-center" role="group" aria-label="Stream settings">
      <BarSelect name="Mode" value={settings.mode} text={label(c.mode, settings.mode, 'Balanced')} choices={c.mode} onPick={pick('mode')} onOpen={onOpen} />
      <BarSelect name="Resolution" value={settings.res} text={settings.res > 0 ? `${settings.res}p` : label(c.res, settings.res, 'Native')} choices={c.res} onPick={pick('res')} onOpen={onOpen} />
      <BarSelect name="Frame rate" value={settings.fps} text={`${settings.fps} fps`} choices={c.fps} onPick={pick('fps')} onOpen={onOpen} />
      <BarSelect name="Bitrate" value={settings.mbps} text={settings.mbps ? `${settings.mbps} Mbps` : 'Auto bitrate'} choices={c.mbps} onPick={pick('mbps')} onOpen={onOpen} />
      <BarSelect name="Codec" value={settings.codec} text={settings.codec === 'auto' ? 'Auto codec' : CODEC_LABEL[settings.codec]!} choices={c.codec} onPick={pick('codec')} onOpen={onOpen} />
      <BarSelect name="Color" value={settings.color} text={settings.color === '444' ? '4:4:4' : '4:2:0'} choices={c.color} onPick={pick('color')} onOpen={onOpen} />
    </div>
  )
}
