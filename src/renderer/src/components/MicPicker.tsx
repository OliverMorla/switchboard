import { useCallback, useEffect, useRef, useState } from 'react'
import { listMics, micId, micProblem, openMic, setMic, type Mics } from '@/lib/mic'
import { desktop } from '@/lib/platform'

/** Sound this quiet for this long means the microphone isn't picking anything up. */
const HEARD = 0.012
const SILENT_MS = 3500

/** Pick the microphone and see that it hears you, before trusting it with a message. */
export function MicPicker() {
  const [{ list, system }, setMics] = useState<Mics>({ list: [] })
  const [id, setId] = useState(micId)
  const [test, setTest] = useState<{ on: boolean; heard: boolean; quiet: boolean; problem?: string }>({ on: false, heard: false, quiet: false })
  const bar = useRef<HTMLSpanElement>(null)
  const stop = useRef<() => void>(() => undefined)

  const refresh = useCallback(() => void listMics().then(setMics, () => setMics({ list: [] })), [])
  useEffect(() => {
    refresh()
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh)
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh)
      stop.current()
    }
  }, [refresh])

  const start = async (which: string): Promise<void> => {
    stop.current()
    let over = false
    let ctx: AudioContext | undefined
    let stream: MediaStream | undefined
    let raf = 0
    stop.current = () => {
      over = true
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
      void ctx?.close()
      stop.current = () => undefined
      if (bar.current) bar.current.style.transform = 'scaleX(0)'
    }
    setTest({ on: true, heard: false, quiet: false })
    try {
      stream = await openMic(which)
    } catch (e) {
      if (!over) setTest({ on: false, heard: false, quiet: false, problem: micProblem(e) })
      return
    }
    if (over) return stream.getTracks().forEach((t) => t.stop())
    refresh()
    ctx = new AudioContext()
    void ctx.resume()
    const meter = ctx.createAnalyser()
    meter.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(meter)
    const buf = new Float32Array(meter.fftSize)
    const from = performance.now()
    let heard = false
    let quiet = false
    const tick = (): void => {
      meter.getFloatTimeDomainData(buf)
      const rms = Math.sqrt(buf.reduce((n, x) => n + x * x, 0) / buf.length)
      if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, rms * 7).toFixed(3)})`
      if (!heard && rms > HEARD) setTest({ on: true, heard: (heard = true), quiet: false })
      if (!heard && !quiet && performance.now() - from > SILENT_MS) setTest({ on: true, heard: false, quiet: (quiet = true) })
      raf = requestAnimationFrame(tick)
    }
    tick()
  }
  const end = (): void => {
    stop.current()
    setTest({ on: false, heard: false, quiet: false })
  }

  if (!window.isSecureContext) return <p className="text-[0.9375rem] leading-relaxed text-fog">The microphone needs HTTPS. Turn on “HTTPS through Tailscale” in Settings → Devices on your computer.</p>
  if (!navigator.mediaDevices?.getUserMedia) return <p className="text-[0.9375rem] text-fog">This browser can’t use a microphone.</p>
  return (
    <div className="flex flex-col gap-3 text-[1rem]">
      <label htmlFor="mic-pick" className="sr-only">
        Microphone
      </label>
      <div className="flex gap-2">
        <select
          id="mic-pick"
          className="h-12 min-w-0 flex-1 rounded-[14px] bg-raise-2 px-3.5 text-chalk"
          value={list.some((m) => m.id === id) ? id : ''}
          onChange={(e) => {
            setId(e.target.value)
            setMic(e.target.value)
            if (test.on || test.problem) void start(e.target.value)
          }}
        >
          <option value="">{system ? `System default: ${system}` : 'System default'}</option>
          {list.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <button className="h-12 flex-none rounded-[14px] bg-raise-2 px-4 font-medium text-chalk" aria-pressed={test.on} onClick={() => (test.on ? end() : void start(id))}>
          {test.on ? 'Stop' : 'Test'}
        </button>
      </div>
      <span className={`block h-1.5 overflow-hidden rounded-full bg-raise-2 ${test.on ? '' : 'invisible'}`} aria-hidden>
        <span ref={bar} className="block h-full origin-left rounded-full bg-chalk" style={{ transform: 'scaleX(0)' }} />
      </span>
      <p className="min-h-[1.5em] text-[0.9375rem] leading-normal text-fog" role="status">
        {test.problem ?? (test.heard ? 'It hears you.' : test.quiet ? 'Nothing heard yet. Check that it isn’t muted, or pick another one.' : test.on ? 'Say something.' : '')}
      </p>
      {desktop && system && <Everywhere picked={list.find((m) => m.id === id)?.name ?? system} system={system} onChanged={(name) => setMics((m) => ({ ...m, system: name }))} />}
    </div>
  )
}

/** Claude Code and other apps can't be told which microphone to use: they hear the system's. Say which that is, and offer to change it. */
function Everywhere({ picked, system, onChanged }: { picked: string; system: string; onChanged: (name: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  useEffect(() => setProblem(undefined), [picked])
  const same = picked === system
  const use = async (): Promise<void> => {
    setBusy(true)
    const error = await desktop!.systemMic(picked).catch(() => 'Couldn’t change it here. Pick it in your sound settings.')
    setBusy(false)
    setProblem(error)
    if (!error) onChanged(picked)
  }
  return (
    <div className="flex flex-col items-start gap-3 border-t border-rail pt-4 text-[0.875rem] leading-relaxed text-fog" role="status">
      <p>{same ? 'Claude Code’s voice mode and your other apps listen to this one too.' : `Claude Code’s voice mode and your other apps listen to ${system}, not this one.`}</p>
      {!same && (
        <button className="btn !h-9 !px-4" disabled={busy} onClick={() => void use()}>
          {busy ? 'Changing…' : 'Use this one everywhere'}
        </button>
      )}
      {problem && (
        <p className="text-danger">
          {problem}{' '}
          <button className="min-h-6 underline underline-offset-4" onClick={() => void desktop!.soundSettings()}>
            Open sound settings
          </button>
        </p>
      )}
    </div>
  )
}
