import { ipcMain, powerMonitor, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import { cleanPrefs, type WakePause } from '../shared/wake'
import { SAMPLE_RATE, type SpotterMessage, type SpotterReply } from './wake-spotter'

/**
 * The wake word, main process side: starts and stops the spotter's own process (wake-engine.ts), passes it
 * the window's microphone sound, and tells the window when the word was heard and when to hold off
 * (the screen locked, the computer asleep, the screen shared to another device).
 *
 * Only the window that turned it on is heard and answered. The sound goes window → here → the spotter,
 * all on this computer; none of it is kept or sent anywhere else.
 */

type MainPause = Extract<WakePause, 'locked' | 'asleep' | 'sharing'>
export type WakeEvent = { t: 'hit'; word: string } | { t: 'pause'; why: MainPause; on: boolean } | { t: 'error'; message: string }

const START_TIMEOUT = 20_000
/** The most sound taken in one message: a second. The window sends a tenth of a second at a time. */
const MAX_CHUNK = SAMPLE_RATE

export class WakeHost {
  private child: UtilityProcess | null = null
  private owner: WebContents | null = null
  private ready = false
  private paused = new Set<MainPause>()
  private waiting: ((r: { ok: true; engine: string } | { ok: false; error: string }) => void) | null = null

  constructor(private o: { script: string; models: string; log: (msg: string, extra?: Record<string, unknown>) => void }) {}

  register(): void {
    ipcMain.handle('sb:wake', (e, op: unknown, arg: unknown) => {
      if (op === 'start') return this.start(e.sender, arg)
      if (op === 'stop') return void (this.owner === e.sender && this.stop())
      if (op === 'reset') return void (this.owner === e.sender && this.post({ t: 'reset' }))
      if (op === 'pauses') return [...this.paused]
      return undefined
    })
    ipcMain.on('sb:wake-audio', (e, samples: unknown) => {
      if (e.sender !== this.owner || !this.ready || !(samples instanceof Float32Array) || samples.length > MAX_CHUNK || this.paused.size) return
      this.post({ t: 'audio', samples })
    })
    // Sleep and the lock screen: hold off, and close the microphone, until the computer is back.
    powerMonitor.on('suspend', () => this.pause('asleep', true))
    // Microphones come back a moment after the computer does.
    powerMonitor.on('resume', () => setTimeout(() => this.pause('asleep', false), 2000))
    powerMonitor.on('lock-screen', () => this.pause('locked', true))
    powerMonitor.on('unlock-screen', () => this.pause('locked', false))
    try {
      if (powerMonitor.getSystemIdleState(1) === 'locked') this.paused.add('locked')
    } catch {
      /* not on this system */
    }
  }

  /** This computer's screen is being shown on another device (main/screen.ts). */
  setSharing(on: boolean): void {
    if (on !== this.paused.has('sharing')) this.pause('sharing', on)
  }

  private pause(why: MainPause, on: boolean): void {
    if (on) this.paused.add(why)
    else this.paused.delete(why)
    if (on && this.ready) this.post({ t: 'reset' })
    this.send({ t: 'pause', why, on })
  }

  private send(e: WakeEvent): void {
    if (this.owner && !this.owner.isDestroyed()) this.owner.send('sb:wake-event', e)
  }

  private post(m: SpotterMessage): void {
    try {
      this.child?.postMessage(m)
    } catch {
      /* it just ended */
    }
  }

  private start(from: WebContents, raw: unknown): Promise<{ ok: true; engine: string } | { ok: false; error: string }> {
    const p = cleanPrefs({ ...(raw && typeof raw === 'object' ? raw : {}), on: true })
    if (this.owner && this.owner !== from && !this.owner.isDestroyed()) this.stop()
    this.owner = from
    from.once('destroyed', () => this.owner === from && this.stop())
    this.ready = false
    if (!this.child) this.fork()
    this.waiting?.({ ok: false, error: 'Started again.' })
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish({ ok: false, error: 'The wake-word engine didn’t start.' }), START_TIMEOUT)
      this.waiting = (r) => {
        clearTimeout(timer)
        resolve(r)
      }
      this.post({ t: 'start', words: p.words, strictness: p.strictness, models: this.o.models })
    })
  }

  private finish(r: { ok: true; engine: string } | { ok: false; error: string }): void {
    const w = this.waiting
    this.waiting = null
    w?.(r)
  }

  private fork(): void {
    const child = utilityProcess.fork(this.o.script, [], { serviceName: 'Switchboard wake word', stdio: 'ignore' })
    this.child = child
    child.on('message', (r: SpotterReply) => {
      if (r.t === 'ready') {
        this.ready = true
        this.o.log('the wake word is listening', { engine: r.engine })
        this.finish({ ok: true, engine: r.engine })
      } else if (r.t === 'hit') {
        this.send({ t: 'hit', word: String(r.word).slice(0, 40) })
      } else if (r.t === 'error') {
        this.o.log('the wake-word engine failed', { error: r.message })
        if (this.waiting) this.finish({ ok: false, error: r.message })
        else this.send({ t: 'error', message: r.message })
      }
    })
    child.on('exit', (code) => {
      if (this.child !== child) return
      this.child = null
      const was = this.ready
      this.ready = false
      if (this.waiting) this.finish({ ok: false, error: 'The wake-word engine stopped.' })
      else if (was) {
        this.o.log('the wake-word engine stopped', { code })
        this.send({ t: 'error', message: 'The wake-word engine stopped. Turn it on again to retry.' })
      }
    })
  }

  stop(): void {
    this.ready = false
    this.finish({ ok: false, error: 'Turned off.' })
    const c = this.child
    this.child = null
    if (c) {
      try {
        c.postMessage({ t: 'stop' } satisfies SpotterMessage)
      } catch {
        /* already gone */
      }
      setTimeout(() => c.kill(), 1000)
    }
    this.owner = null
  }
}

/**
 * The microphone is for Switchboard's own pages only, never for a page loaded some other way (Electron
 * would let any of them have it). Camera and screen are left to their own handlers.
 */
export function ownPage(url: string, devUrl = process.env.ELECTRON_RENDERER_URL): boolean {
  if (url.startsWith('file://')) return true
  if (!devUrl) return false
  try {
    return new URL(url).origin === new URL(devUrl).origin
  } catch {
    return false
  }
}

