import { EventEmitter } from 'node:events'
import { plainTitle } from './linetitle'
import crypto from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import * as pty from 'node-pty'
import { Terminal, type IMarker } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import type { GitStatusInfo, Profile, Project, ScreenMenu, SessionInfo, SessionState, Shot } from '../../shared/protocol'
import { backgroundWork, detectStep } from './activity'
import { matchLimit } from './catalog'
import { screenMenu } from './menu'
import { endPty, freePty } from './pty-end'
import { dropStaleWraps } from './screen'
import { runsInWsl } from './sides'
import { findAuthLinks, findPorts } from './tailscale'
import { childEnv, expandHome, isDir, resolveSpawn, WINDOWS_PTY, wslHomeDir } from './env'
import { diag } from './diag'

const ECHO_WINDOW_MS = 300
const ACTIVE_WINDOW_MS = 1400
const MIN_WORK_MS = 2500
const HISTORY_EVERY_MS = 4000
/** First-run questions come right after start; later, the same words are only being quoted. */
const GATE_WINDOW_MS = 180_000
/** Messages held behind a first-run question this long after a start get a line in the diag log. */
const HELD_LONG_MS = 10 * 60_000

export interface SessionEvents {
  data: [string]
  changed: []
  attention: [string | undefined]
  history: [string[]]
  limit: [string]
  /** Finished a stretch of work (ms it took). */
  done: [number]
  /** The agent said no to the last request. */
  declined: [string]
  /** A process started for this line (its id, and whether it runs through wsl.exe). */
  spawned: [number, boolean]
}

/** What the hub needs to (re)start a line: the command line, folder and extra environment. */
export interface Launch {
  profile: Profile
  cwd?: string
  env: Record<string, string>
  /** Extra WSLENV entries (`NAME/u`, `NAME/p`) when the line runs through wsl.exe. */
  wslenv: string[]
}

export interface SessionOptions {
  id?: string
  personId: string
  name: string
  /** The line as the user set it up, before any project or resume changes. */
  base: Profile
  project?: Project
  cols: number
  rows: number
  /** Builds the spawn for a fresh start or a resume. */
  launch: (resume: boolean) => Launch
  canResume: boolean
  limits?: string[]
  /** "Close to your limit" patterns. */
  warn?: string[]
  /** "I can't help with that" patterns; none for shells. */
  declines?: string[]
  /** First-run questions (folder trust) a prompt must not be typed into; none for shells. */
  gates?: string[]
  label: string
  createdAt?: number
}

/**
 * Turns off what a program may have switched on in the terminal: the alternate screen (1047, which
 * leaves it without moving the cursor, unlike 1049), mouse
 * reporting (every mode and encoding), focus events, bracketed paste, application cursor keys and
 * keypad, and a hidden cursor. Written when a line's program ends, before the next one starts and
 * after a saved screen comes back. Without it a crashed or restored TUI leaves mouse reporting on,
 * and moving the mouse types text like `CBCBCACAC@C@` into whatever runs next.
 */
export const RESET_MODES = '\x1b[?1047l\x1b[?9l\x1b[?1000l\x1b[?1001l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l\x1b[?1004l\x1b[?2004l\x1b[?1l\x1b>\x1b[?25h'

/** What survives a hub restart. */
export interface LineRecord {
  id: string
  personId: string
  name: string
  base: Profile
  project?: Project
  cwd: string
  title: string
  userTitle: boolean
  createdAt: number
  lastActiveAt: number
  /** When a person last typed into it: the sidebar's Recent order (agent work doesn't move it). */
  usedAt?: number
  shots: Shot[]
  handedTo?: SessionInfo['handedTo']
  parent?: SessionInfo['parent']
  /** The agent's own id for this line's conversation, when known. */
  chatId?: string
  /** False while the conversation Switchboard named (`--session-id`) has had nothing sent to it. */
  chatStarted?: boolean
  paused?: boolean
  /** When it was pinned to the sidebar's Pinned section. */
  pinned?: number
  /** Its program was running at the last save; a line someone ended (or the whole hub, on purpose) isn't. */
  running?: boolean
}

/**
 * One live terminal. The PTY output is mirrored into a headless xterm so any client that
 * attaches later (a phone, another machine) gets the exact screen, not a raw replay.
 */
export class Session extends EventEmitter<SessionEvents> {
  readonly id: string
  readonly createdAt: number
  readonly personId: string
  /** Secret the `sb` command inside this line proves itself with. */
  readonly key = crypto.randomBytes(18).toString('base64url')
  /** Changed only when a line is switched to another past conversation (Switchboard drops old --resume arguments). */
  base: Profile
  project?: Project
  readonly label: string
  name: string
  profile: Profile
  cwd: string
  title: string
  userTitle = false
  /** When it was pinned to the top of the sidebar (Pinned); undefined when it isn't. */
  pinned?: number
  state: SessionState = 'starting'
  exitCode: number | null = null
  note?: string
  step?: string
  /** Set by `sb status`; wins over the guess from the screen until the agent goes idle. */
  stepFromAgent?: string
  git?: GitStatusInfo
  handedTo?: SessionInfo['handedTo']
  /** The line that opened this one, when an agent did. */
  parent?: SessionInfo['parent']
  limit?: SessionInfo['limit']
  /** The fuller usage window of this line's sign-in, from the hub's usage meter. */
  usage?: SessionInfo['usage']
  /** The model it's running, as its status line reports it (Claude Code) or as last switched to. */
  model?: string
  /** The model it switched to after one ran out: restarts and resumes keep it. */
  switchedTo?: string
  /** Paid API cost today (Claude Code on an API key), and the last running total it reported. */
  spent?: number
  costSeen?: number
  /** Its status line has shown plan usage, so its cost is a plan estimate, not paid. */
  onPlan = false
  ports: number[] = []
  declined?: SessionInfo['declined']
  private declineSeen?: string
  /** Sign-in links the CLI printed, newest last. */
  links: string[] = []
  restored = false
  /** Ended on purpose to free its memory, to be resumed later. */
  paused = false
  shots: Shot[] = []

  level = 0
  watched = false
  lastActiveAt = Date.now()
  /** When a person last typed into it (set by the hub; the agent's own work doesn't count). */
  usedAt = Date.now()
  lastOutputAt = 0
  startedAt = 0
  /**
   * The agent's own id for this line's conversation (`claude --session-id`, or found in its files),
   * so a restart resumes exactly this chat even when another line shares the folder.
   */
  chatId?: string
  /**
   * False while the conversation Switchboard named at launch (`--session-id`) has had nothing
   * sent to it: the agent hasn't written it yet, so resuming it by id would fail.
   */
  chatStarted = true
  /** Read once by the next fresh start: open that past chat, or a copy (fork) of it. */
  startWith?: { resume?: string; fork?: string }
  /** A first-run question on screen (folder trust): prompts wait in `held` until it's answered. */
  gate?: string
  /** The question on its screen, as a menu to pick from (agents only). */
  menu?: ScreenMenu

  private proc?: pty.IPty
  private viaWsl = false
  private mirror: Terminal
  private serializer = new SerializeAddon()
  /**
   * Modes the screen snapshot leaves out. Agents hide the cursor once at startup and then move it all
   * over the screen as they redraw; a window that attaches later must hide it too, or the cursor
   * jumps around while the agent works. SGR mouse encoding is lost the same way.
   */
  private cursorHidden = false
  private sgrMouse = false
  private cols: number
  private rows: number
  private outBuf = ''
  private flushTimer?: NodeJS.Timeout
  private tickBytes = 0
  private lastInputAt = 0
  private draft = false
  private lastWorkAt = 0
  private workStartedAt = 0
  private launch: SessionOptions['launch']
  private limits?: string[]
  private warn?: string[]
  private declines?: string[]
  private gates?: string[]
  /** Prompts that came while a gate was up, typed once it's answered. */
  private held: string[] = []
  private heldNoted = false
  /** Switchboard has typed a prompt into this run, so first-run questions are behind it. */
  private pastGates = false
  private canResume: boolean
  private limitSeen?: string
  private lastScanAt = 0
  private outputSinceScan = false
  private histMark?: IMarker
  private histDirty = false
  private histAt = 0
  private settled: { cb: () => void; until: number }[] = []

  constructor(o: SessionOptions) {
    super()
    this.id = o.id ?? crypto.randomBytes(5).toString('hex')
    this.createdAt = o.createdAt ?? Date.now()
    this.personId = o.personId
    this.name = o.name
    this.base = o.base
    this.profile = o.base
    this.project = o.project
    this.launch = o.launch
    this.limits = o.limits
    this.warn = o.warn
    this.declines = o.declines
    this.gates = o.gates
    this.canResume = o.canResume
    this.label = o.label
    this.cwd = o.project?.where === 'local' ? o.project.path : expandHome(o.base.cwd)
    this.title = o.project?.name ?? o.base.name
    this.cols = clamp(o.cols, 20, 500)
    this.rows = clamp(o.rows, 5, 200)
    this.mirror = new Terminal({ cols: this.cols, rows: this.rows, scrollback: 5000, allowProposedApi: true, windowsPty: WINDOWS_PTY })
    this.mirror.loadAddon(this.serializer)
    const decset = (on: boolean) => (params: (number | number[])[]): boolean => {
      for (const p of params) {
        if (p === 25) this.cursorHidden = !on
        else if (p === 1006) this.sgrMouse = on
      }
      return false // the terminal still handles it
    }
    this.mirror.parser.registerCsiHandler({ prefix: '?', final: 'h' }, decset(true))
    this.mirror.parser.registerCsiHandler({ prefix: '?', final: 'l' }, decset(false))
    const reset = (): boolean => ((this.cursorHidden = false), (this.sgrMouse = false), false)
    this.mirror.parser.registerEscHandler({ final: 'c' }, reset) // RIS
    this.mirror.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, () => ((this.cursorHidden = false), false)) // DECSTR
    this.mirror.onTitleChange((t) => this.onTitle(t))
    this.mirror.onBell(() => this.ring())
    // OSC 9 (iTerm2 / Windows Terminal) and OSC 777 (rxvt) desktop notifications.
    this.mirror.parser.registerOscHandler(9, (data) => {
      if (!/^\d;/.test(data)) this.ring(data) // 9;4;… is a progress report, not a notification
      return true
    })
    this.mirror.parser.registerOscHandler(777, (data) => {
      const [kind, title, body] = data.split(';')
      if (kind === 'notify') this.ring([title, body].filter(Boolean).join(' · '))
      return true
    })
  }

  get projectTag(): SessionInfo['project'] {
    const p = this.project
    return p ? { id: p.id, name: p.name, where: p.where, display: p.display } : undefined
  }

  /** Lines in the same project (or the same folder outside projects) share one set of call signs. */
  get group(): string {
    return this.project?.id ?? `cwd:${this.cwd}`
  }

  start(resume = false): void {
    const l = this.launch(resume)
    this.profile = l.profile
    this.exitCode = null
    this.draft = false
    this.note = undefined
    this.limit = undefined
    this.restored = false
    this.paused = false
    this.gate = undefined
    this.menu = undefined
    this.held = []
    this.heldNoted = false
    this.pastGates = false
    // A new process: its first status line sets the cost baseline (a resumed chat may carry its old total).
    this.costSeen = undefined
    this.onPlan = false
    const spec = resolveSpawn(l.profile.command, l.profile.args)
    if (!spec) {
      this.state = 'exited'
      this.exitCode = 127
      this.emitOut(
        `\r\n\x1b[38;2;232;135;93m  ${l.profile.command} isn't installed on this computer, or isn't on PATH.\x1b[0m\r\n` +
          `\x1b[2m  Edit this line in Settings → Lines.\x1b[0m\r\n`
      )
      this.emit('changed')
      return
    }
    const viaWsl = /(^|[\\/])wsl(\.exe)?$/i.test(spec.file)
    this.viaWsl = viaWsl
    const own = { ...(l.profile.env ?? {}) }
    // wsl.exe passes values as-is, so `~/x` has to be spelled out for Linux.
    const wslHome = wslHomeDir()
    if (viaWsl && wslHome) for (const [k, v] of Object.entries(own)) if (v.startsWith('~/')) own[k] = `${wslHome}/${v.slice(2)}`
    const env = childEnv(own, l.env, !viaWsl)
    // wsl.exe only forwards the variables WSLENV names.
    if (viaWsl) {
      const names = [...Object.keys(own).map((k) => `${k}/u`), ...l.wslenv]
      if (names.length) env.WSLENV = [env.WSLENV, ...names].filter(Boolean).join(':')
    }
    const cwd = l.cwd && isDir(l.cwd) ? l.cwd : isDir(this.cwd) ? this.cwd : expandHome('~')
    this.cwd = l.cwd ?? this.cwd
    try {
      this.proc = pty.spawn(spec.file, spec.args, { name: 'xterm-256color', cols: this.cols, rows: this.rows, cwd, env })
    } catch (err) {
      this.state = 'exited'
      this.exitCode = 1
      this.emitOut(`\r\n\x1b[31m  Couldn't start ${l.profile.command}: ${(err as Error).message}\x1b[0m\r\n`)
      this.emit('changed')
      return
    }
    this.state = 'idle'
    this.startedAt = Date.now()
    this.lastOutputAt = 0
    const proc = this.proc
    this.emit('spawned', proc.pid, viaWsl)
    proc.onData((d) => {
      if (this.proc !== proc) return
      this.emitOut(d)
      this.tickBytes += d.length
      const now = Date.now()
      this.lastOutputAt = now
      this.outputSinceScan = true
      this.histDirty = true
      if (now - this.lastInputAt > ECHO_WINDOW_MS) {
        if (now - this.lastWorkAt > ACTIVE_WINDOW_MS) this.workStartedAt = now
        this.lastWorkAt = now
      }
    })
    proc.onExit(({ exitCode }) => {
      freePty(proc)
      if (this.proc !== proc) return
      this.proc = undefined
      this.flush()
      this.state = 'exited'
      this.exitCode = exitCode
      this.step = undefined
      // Prompts held for a question the agent quit on (Claude Code's "No, exit") go with it.
      if (this.held.length) diag.info('line', 'held messages dropped: the line ended', { line: this.id, held: this.held.length })
      this.gate = undefined
      this.menu = undefined
      this.held = []
      this.emitOut(`${RESET_MODES}\r\n\x1b[2m  ${this.paused ? 'Line paused' : this.endText(exitCode)} · ${this.enterHint}\x1b[0m\r\n`)
      this.mirror.write('', () => this.flushHistory(true))
      this.emit('changed')
    })
    this.emit('changed')
  }

  get alive(): boolean {
    return !!this.proc
  }

  /** The running process's id. */
  get pid(): number | undefined {
    return this.proc?.pid
  }

  /** Runs through wsl.exe (in WSL's virtual machine, not on Windows itself). */
  get inWsl(): boolean {
    return !!this.proc && this.viaWsl
  }

  /** ssh itself ends with 255 when it couldn't connect or lost the connection. */
  private endText(code: number): string {
    const host = this.base.ssh?.host
    return !host ? `Line ended · exit ${code}` : code === 255 ? `Not connected to ${host}` : `Signed out of ${host}`
  }

  /** What Enter does in this line once it has ended (the hub resumes it on Enter). */
  get enterHint(): string {
    if (this.base.ssh) return 'press Enter to connect again'
    return this.canResume ? 'press Enter to resume the conversation' : 'press Enter to start it again'
  }

  get resumable(): boolean {
    return this.canResume
  }

  /**
   * What pausing it now would cut off, if anything. A line that finished while nobody watched is
   * `waiting` (its lamp asks you to look), which by itself is nothing to lose.
   */
  get busyWith(): 'work' | 'question' | 'background' | undefined {
    if (this.state === 'working' || this.state === 'starting') return 'work'
    if (this.state === 'waiting' && !this.gates?.length) return 'question' // its questions can't be read off the screen
    const lines = this.screenLines()
    if (this.gate || screenMenu(lines)) return 'question'
    return backgroundWork(lines) ? 'background' : undefined
  }

  /** Text typed at its prompt and not sent yet: it goes when the process does. */
  get drafting(): boolean {
    return this.draft
  }

  write(data: string): void {
    if (!this.proc) return
    this.lastInputAt = Date.now()
    this.lastActiveAt = this.lastInputAt
    if (this.state === 'waiting') this.setState('idle')
    // Enter sends it, Ctrl+C and Ctrl+U clear it; arrows, mouse and focus reports type nothing.
    if (/[\r\x03\x15]$/.test(data)) this.draft = false
    else if (!data.startsWith('\x1b') || data.startsWith('\x1b[200~')) this.draft ||= /[^\x00-\x1f\x7f]/.test(data)
    if ((this.limit || this.declined) && /[\r\n]/.test(data)) this.dismissLimit()
    // Enter outside a first-run question sends the agent something: its chat exists from here.
    if (!this.gate && /\r/.test(data)) this.chatStarted = true
    this.proc.write(data)
  }

  /** Type a message into the agent and submit it, as if pasted. */
  type(text: string): void {
    if (!this.proc) return
    this.pastGates = true
    this.chatStarted = true
    const paste = this.mirror.modes.bracketedPasteMode
    const proc = this.proc
    // A long prompt goes in pieces, as a terminal pastes: one big write overflows the terminal's input
    // buffer on the way (about 4 KB through WSL), and the agent only ever sees the start of it.
    // Only the text is cut: the paste's start and end marks ride whole on the first and last piece.
    // Windows' console host loses an end mark cut in two (`\x1b[201` then `~`), so the agent never
    // sees the paste end, takes the Enter as one more line of it, and the message sits unsent.
    const pieces = paste ? chunks(text, TYPE_CHUNK - 12) : chunks(text.replace(/\r?\n/g, ' '), TYPE_CHUNK)
    if (paste) {
      pieces[0] = `\x1b[200~${pieces[0] ?? ''}`
      pieces[pieces.length - 1] += '\x1b[201~'
    }
    diag.info('line', 'typing a message', { line: this.id, chars: text.length, pieces: pieces.length, paste })
    const next = (i: number): void => {
      if (this.proc !== proc) return
      if (i < pieces.length) {
        this.write(pieces[i]!)
        return void setTimeout(() => next(i + 1), pieces.length > 1 ? TYPE_GAP_MS : 0)
      }
      // Give the TUI a moment to take the paste before pressing Enter: longer for a long prompt,
      // which it takes a while to lay out (an Enter that arrives mid-paste is swallowed).
      const enterIn = Math.min(1500, 160 + Math.round(text.length / 20))
      setTimeout(() => this.proc === proc && this.write('\r'), enterIn)
      // Still sitting in the input box, the screen not moving, a moment later: the Enter was lost, so
      // press it again. (An Enter on an empty prompt does nothing, so a spare one is harmless.) A long
      // or many-line paste shows as a stand-in instead of its text: Claude Code's "[Pasted text #1 +9
      // lines]", Codex's "[Pasted Content 1525 chars]".
      const tail = text.replace(/\s+/g, ' ').trim().slice(-24)
      const screen = (): string => this.recentLines(12).join(' ').replace(/\s+/g, ' ')
      let settled = ''
      setTimeout(() => (settled = screen()), enterIn + 1000)
      setTimeout(() => {
        if (this.proc !== proc || this.state === 'working' || this.state === 'exited' || tail.length < 8) return
        const now = screen()
        if (now !== settled || !(now.includes(tail) || (paste && PASTE_STAND_IN.test(now)))) return
        diag.info('line', 'message still in the input box: Enter again', { line: this.id, chars: text.length })
        this.write('\r')
      }, enterIn + 2500)
    }
    next(0)
  }

  /**
   * Type a prompt, unless the agent is asking a first-run question like folder trust: typing into
   * that answers it (Claude Code's trust menu starts on "No, exit"). Then the prompt waits until
   * the user answers, and this returns the question.
   */
  typeWhenReady(text: string): string | undefined {
    if (!this.proc) {
      diag.info('line', 'message dropped: the line is not running', { line: this.id, chars: text.length, state: this.state })
      return undefined
    }
    const gate = this.findGate(Date.now())
    if (gate) {
      this.held.push(text)
      diag.info('line', 'message held behind a question', { line: this.id, chars: text.length, held: this.held.length })
      return gate
    }
    this.type(text)
    return undefined
  }

  /**
   * A message from the chat view. Agents take one at any time (while busy, they queue it), so it
   * doesn't wait for quiet, except right after a start. `images` are pasted on their own first, which
   * is how Codex attaches a picture. Returns the first-run question that holds it back, if any.
   */
  message(text: string, images: string[] = []): string | undefined {
    const proc = this.proc
    if (!proc) return undefined
    const now = Date.now()
    const go = (): void => {
      if (this.proc !== proc) return
      if (this.findGate(Date.now())) {
        this.held.push(text)
        return void diag.info('line', 'message held behind a question', { line: this.id, chars: text.length, held: this.held.length })
      }
      images.forEach((p, i) => setTimeout(() => this.proc === proc && this.write(`\x1b[200~${/\s/.test(p) ? `"${p}"` : p}\x1b[201~`), i * 250))
      setTimeout(() => this.proc === proc && this.type(images.length ? ` ${text}` : text), images.length * 250)
    }
    if (now - this.startedAt < 6000 || !this.lastOutputAt) {
      this.whenSettled(go)
      return this.findGate(now)
    }
    const gate = this.findGate(now)
    if (!gate && screenMenu(this.screenLines())) {
      // A question is up: Esc turns it down, then the message says what to do instead.
      this.write('\x1b')
      setTimeout(go, 700)
    } else go()
    return gate
  }

  /** Pick an option of the question on screen. False when it's no longer the one that was shown. */
  answer(n: number, label: string): boolean {
    const proc = this.proc
    const m = proc && screenMenu(this.screenLines())
    if (!m || m.multi || m.options[n - 1]?.label !== label) return false
    const same = (): boolean => {
      const x = this.proc === proc ? screenMenu(this.screenLines()) : null
      return x?.question === m.question && x.options.length === m.options.length
    }
    if (m.numbered && n <= 9) {
      this.write(String(n))
      // Some menus only move the cursor there; Enter confirms it.
      setTimeout(() => same() && screenMenu(this.screenLines())?.at === n - 1 && this.write('\r'), 700)
    } else {
      const steps = n - 1 - m.at
      const arrow = this.mirror.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b['
      for (let i = 0; i < Math.abs(steps); i++) setTimeout(() => same() && this.write(`${arrow}${steps > 0 ? 'B' : 'A'}`), i * 60)
      setTimeout(() => same() && screenMenu(this.screenLines())?.at === n - 1 && this.write('\r'), Math.abs(steps) * 60 + 250)
    }
    return true
  }

  /** Run `cb` once the line has started and its output has gone quiet (or after `timeout`). */
  whenSettled(cb: () => void, timeout = 20000): void {
    this.settled.push({ cb, until: Date.now() + timeout })
  }

  /** Calls back once the program has printed something, has ended, or `ms` have gone by. */
  whenOutput(ms: number, cb: () => void): void {
    const until = Date.now() + ms
    const check = (): void => void (this.lastOutputAt || !this.proc || Date.now() > until ? cb() : setTimeout(check, 250).unref())
    check()
  }

  /** When it last printed something that wasn't the echo of what was typed. */
  get lastWork(): number {
    return this.lastWorkAt
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows }
  }

  resize(cols: number, rows: number): void {
    cols = clamp(cols, 20, 500)
    rows = clamp(rows, 5, 200)
    if (cols === this.cols && rows === this.rows) return
    this.cols = cols
    this.rows = rows
    this.mirror.resize(cols, rows)
    try {
      this.proc?.resize(cols, rows)
    } catch {
      /* process may be exiting */
    }
  }

  /** Resolve with a serialized screen that is exactly in step with the output stream. */
  snapshot(cb: (data: string, cols: number, rows: number) => void): void {
    this.flush()
    this.mirror.write('', () => cb(this.serialize(3000), this.cols, this.rows))
  }

  /** The screen to keep across a hub restart. */
  saveScreen(): string {
    return this.serialize(1500)
  }

  /** The screen and every mode a fresh terminal needs to show it as the agent left it. */
  private serialize(scrollback: number): string {
    dropStaleWraps(this.mirror)
    return this.serializer.serialize({ scrollback }) + (this.sgrMouse ? '\x1b[?1006h' : '') + (this.cursorHidden ? '\x1b[?25l' : '')
  }

  /** Put back a screen saved before the hub restarted. */
  restoreScreen(data: string): void {
    this.mirror.write(data + RESET_MODES + `\r\n\x1b[2m  Switchboard restarted · this line ${this.paused ? 'is paused' : 'stopped'} · ${this.enterHint}\x1b[0m\r\n`, () => this.markHistory())
  }

  /** Plain text of the visible screen. */
  screenLines(): string[] {
    const buf = this.mirror.buffer.active
    const out: string[] = []
    for (let i = buf.baseY; i < buf.baseY + this.rows; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '')
    return out
  }

  /** The folder the line's program is in now (after a `cd`), where the OS tells us (Linux). */
  liveCwd(): string | undefined {
    const pid = this.proc?.pid
    if (!pid || process.platform !== 'linux') return undefined
    try {
      return fs.readlinkSync(`/proc/${pid}/cwd`)
    } catch {
      return undefined
    }
  }

  /** The last `n` printed lines, scrollback included, with wrapped rows joined back together. */
  printedLines(n: number): string[] {
    const buf = this.mirror.buffer.active
    const end = buf.baseY + this.rows
    const out: string[] = []
    for (let i = Math.max(0, end - n); i < end; i++) {
      const line = buf.getLine(i)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped && out.length) out[out.length - 1] += text
      else out.push(text)
    }
    return out
  }

  /** The screen with wrapped rows joined back into the lines the program printed (long URLs). */
  logicalLines(): string[] {
    const buf = this.mirror.buffer.active
    const out: string[] = []
    for (let i = buf.baseY; i < buf.baseY + this.rows; i++) {
      const line = buf.getLine(i)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped && out.length) out[out.length - 1] += text
      else out.push(text)
    }
    return out
  }

  /** Plain text of the last `n` lines up to the cursor, scrollback included. */
  recentLines(n: number): string[] {
    const buf = this.mirror.buffer.active
    const end = buf.baseY + buf.cursorY + 1
    const out: string[] = []
    for (let i = Math.max(0, end - n); i < end; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '')
    return out
  }

  /** Plain text of the last `n` lines down to the last non-blank row, scrollback included (`sb read`). */
  textLines(n: number): string[] {
    const buf = this.mirror.buffer.active
    let end = buf.baseY + this.rows
    while (end > 0 && !(buf.getLine(end - 1)?.translateToString(true).trim() ?? '')) end--
    const out: string[] = []
    for (let i = Math.max(0, end - n); i < end; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '')
    return out
  }

  /** End the program to free its memory, to pick the conversation up later. Only for agents that can. */
  pause(): void {
    if (!this.proc || !this.canResume) return
    this.paused = true
    this.kill()
  }

  kill(): void {
    if (this.proc) endPty(this.proc)
  }

  restart(resume = false): void {
    if (this.proc) {
      const old = this.proc
      this.proc = undefined
      endPty(old)
    }
    this.handedTo = undefined
    this.emitOut(`${RESET_MODES}\r\n\x1b[2m  ${resume ? 'Resuming…' : this.base.ssh ? 'Connecting…' : 'Restarting…'}\x1b[0m\r\n`)
    this.start(resume)
  }

  /** Ends the line for good. Resolves once its program has gone. */
  dispose(): Promise<void> {
    this.flushHistory(true)
    const proc = this.proc
    const gone = proc ? new Promise<void>((resolve) => proc.onExit(() => resolve())) : Promise.resolve()
    this.kill()
    // What it still prints and its exit are nobody's business now: the mirror and the saved history are closed.
    this.proc = undefined
    clearTimeout(this.flushTimer)
    this.mirror.dispose()
    this.removeAllListeners()
    return gone
  }

  rename(title: string): void {
    const t = title.trim().slice(0, 80)
    this.userTitle = !!t
    this.title = t || this.project?.name || this.base.name
    this.emit('changed')
  }

  setWatched(watched: boolean): void {
    this.watched = watched
    if (watched && this.state === 'waiting') this.setState('idle')
  }

  /**
   * The usage meter says this line's sign-in is close to a limit: offer the handover like the
   * agent's own warning would. Once dismissed, the same text (window and reset time) stays quiet.
   */
  nearLimit(text: string): void {
    if (this.limit || text === this.limitSeen) return
    this.limit = { text, at: Date.now(), warn: true }
    this.emit('limit', text)
    this.emit('changed')
  }

  dismissLimit(): void {
    if (!this.limit && !this.declined) return
    if (this.limit) this.limitSeen = this.limit.text
    if (this.declined) this.declineSeen = this.declined.text
    this.limit = undefined
    this.declined = undefined
    this.emit('changed')
  }

  /**
   * Is a first-run question on screen? Looked for only early in a run, before Switchboard has typed
   * anything into it, so a conversation that quotes one doesn't count; once seen, it's followed
   * until it's gone.
   */
  private findGate(now: number): string | undefined {
    if (!this.gates?.length || !this.proc) return undefined
    if (!this.gate && (this.pastGates || now - this.startedAt > GATE_WINDOW_MS)) return undefined
    // The question itself: up to its question mark, without the box it's drawn in.
    const hit = matchLimit(this.screenLines(), this.gates)?.replace(/\?.*$/, '?').replace(/[^\p{L}\p{N}?.!)]+$/u, '') || undefined
    const was = this.gate
    if (hit === was) return hit
    this.gate = hit
    if (hit && !was) {
      if (this.state !== 'working') this.ring(hit)
      else this.emit('changed')
    } else if (hit) {
      this.note = this.state === 'waiting' ? hit : this.note
      this.emit('changed')
    } else {
      if (this.state === 'waiting' && this.note === was) this.setState('idle')
      this.emit('changed')
      if (this.held.length) this.whenSettled(() => this.typeHeld())
    }
    return hit
  }

  /** The gate is answered: type what waited, one prompt per quiet moment. */
  private typeHeld(): void {
    if (!this.proc || !this.held.length || this.findGate(Date.now())) return
    this.type(this.held.shift()!)
    if (this.held.length) this.whenSettled(() => this.typeHeld())
  }

  /** After a stretch of work: did the agent end by saying no? */
  private checkDeclined(now: number): void {
    if (!this.declines?.length || this.limit) return
    const lines = this.screenLines()
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop()
    const hit = matchLimit(lines.slice(-12), this.declines)
    if (!hit || hit === this.declineSeen || hit === this.declined?.text) return
    this.declined = { text: hit, at: now }
    this.emit('declined', hit)
    this.emit('changed')
  }

  /** Called by the hub every 200 ms. Returns true when the lamp level changed visibly. */
  tick(now: number): boolean {
    const target = this.tickBytes ? Math.min(1, Math.log10(1 + this.tickBytes) / 3.6) : 0
    this.tickBytes = 0
    const prev = this.level
    this.level = target > this.level ? target : this.level * 0.72
    if (this.level < 0.02) this.level = 0

    if (this.state !== 'exited' && this.state !== 'starting') {
      const active = now - this.lastWorkAt < ACTIVE_WINDOW_MS
      if (active && this.state !== 'working' && now - this.workStartedAt > 600) {
        this.lastActiveAt = now
        this.setState('working')
      } else if (!active && this.state === 'working') {
        const worked = this.lastWorkAt - this.workStartedAt
        if (this.gate) this.ring(this.gate)
        else if (worked > MIN_WORK_MS && !this.watched) this.ring()
        else this.setState('idle')
        if (worked > 45_000) this.emit('done', worked)
        this.checkDeclined(now)
      }
    }

    if (this.outputSinceScan && now - this.lastScanAt > 1000) this.scan(now)
    if (this.histDirty && now - this.histAt > HISTORY_EVERY_MS) this.flushHistory()
    if (this.held.length && !this.heldNoted && now - this.startedAt > HELD_LONG_MS) {
      this.heldNoted = true
      diag.info('line', 'messages still held behind a question', { line: this.id, held: this.held.length, gate: !!this.gate, minutes: Math.round((now - this.startedAt) / 60_000) })
    }
    if (this.settled.length) {
      const quiet = this.alive && this.lastOutputAt > 0 && now - this.lastOutputAt > 900 && now - this.startedAt > 1500
      const ready = this.settled.filter((s) => quiet || now > s.until)
      this.settled = this.settled.filter((s) => !ready.includes(s))
      for (const s of ready) s.cb()
    }
    return Math.abs(prev - this.level) > 0.04 || (prev > 0 && this.level === 0)
  }

  /** Read the screen for what the agent is doing and whether it ran out of quota. */
  private scan(now: number): void {
    this.lastScanAt = now
    this.outputSinceScan = false
    const lines = this.screenLines()
    // A screen that isn't full yet has blank rows at the bottom; read what's above them.
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop()
    const step = this.state === 'working' ? (this.stepFromAgent ?? detectStep(lines)) : undefined
    let changed = step !== this.step
    this.step = step
    const tail = lines.slice(-14)
    const hit = matchLimit(tail, this.limits)
    const warned = hit ? null : this.limit ? null : matchLimit(tail, this.warn)
    const text = hit ?? warned
    if (text && text !== this.limitSeen && (text !== this.limit?.text || (hit && this.limit?.warn))) {
      this.limit = { text, at: now, ...(hit ? {} : { warn: true }) }
      changed = true
      this.emit('limit', text)
    }
    this.findGate(now)
    const menu = this.gates?.length ? (screenMenu(lines) ?? undefined) : undefined
    if (JSON.stringify(menu) !== JSON.stringify(this.menu)) {
      this.menu = menu
      changed = true
    }
    // Another computer's links and ports mean nothing on this one.
    const links = this.base.ssh ? [] : findAuthLinks(this.logicalLines())
    // Shown while the link is on screen; gone once the sign-in moves on.
    if (links.join() !== this.links.join()) {
      this.links = links
      changed = true
    }
    const ports = this.base.ssh ? [] : findPorts(lines)
    if (ports.some((p) => !this.ports.includes(p))) {
      this.ports = [...this.ports, ...ports.filter((p) => !this.ports.includes(p))].slice(-6)
      changed = true
    }
    if (changed) this.emit('changed')
  }

  setAgentStep(step: string | undefined): void {
    this.stepFromAgent = step?.trim().slice(0, 64) || undefined
    this.step = this.stepFromAgent ?? this.step
    this.emit('changed')
  }

  // ── History: lines that have scrolled into scrollback no longer change; store those. ──

  private markHistory(): void {
    this.histMark?.dispose()
    this.histMark = this.mirror.registerMarker(0)
  }

  flushHistory(final = false): void {
    this.histAt = Date.now()
    this.histDirty = false
    if (this.mirror.buffer.active.type !== 'normal' && !final) return
    const buf = this.mirror.buffer.normal
    const end = final ? buf.baseY + buf.cursorY + 1 : buf.baseY
    const mark = this.histMark
    const start = mark && !mark.isDisposed ? mark.line + 1 : 0
    if (end <= start) return
    const lines: string[] = []
    for (let i = start; i < end; i++) {
      const line = buf.getLine(i)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text
      else lines.push(text)
    }
    mark?.dispose()
    this.histMark = this.mirror.registerMarker(end - 1 - (buf.baseY + buf.cursorY))
    if (lines.some((l) => l.trim())) this.emit('history', lines)
  }

  /** Lines on screen that history hasn't stored yet (they may still change). */
  pendingLines(): string[] {
    const buf = this.mirror.buffer.normal
    const mark = this.histMark
    const start = mark && !mark.isDisposed ? mark.line + 1 : 0
    const out: string[] = []
    for (let i = start; i <= buf.baseY + buf.cursorY; i++) {
      const line = buf.getLine(i)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped && out.length) out[out.length - 1] += text
      else out.push(text)
    }
    return out
  }

  record(): LineRecord {
    return {
      id: this.id,
      personId: this.personId,
      name: this.name,
      base: this.base,
      project: this.project,
      cwd: this.cwd,
      title: this.title,
      userTitle: this.userTitle,
      createdAt: this.createdAt,
      lastActiveAt: this.lastActiveAt,
      usedAt: this.usedAt,
      shots: this.shots,
      handedTo: this.handedTo,
      parent: this.parent,
      chatId: this.chatId,
      ...(this.chatStarted ? {} : { chatStarted: false }),
      ...(this.paused ? { paused: true } : {}),
      ...(this.pinned ? { pinned: this.pinned } : {})
    }
  }

  info(): SessionInfo {
    return {
      id: this.id,
      name: this.name,
      profileId: this.base.id,
      kind: this.base.kind,
      color: this.base.color,
      title: this.title,
      ...(this.userTitle && { titled: true }),
      ...(this.pinned && { pinned: this.pinned }),
      cwd: this.cwd,
      state: this.state,
      exitCode: this.exitCode,
      createdAt: this.createdAt,
      lastActiveAt: this.lastActiveAt,
      usedAt: this.usedAt,
      agentKeys: !!this.base.agentKeys,
      note: this.note,
      project: this.projectTag,
      ssh: this.base.ssh,
      side: process.platform === 'win32' && !this.base.ssh ? (runsInWsl(this.base, this.project) ? 'wsl' : 'local') : undefined,
      step: this.step,
      git: this.git,
      handedTo: this.handedTo,
      parent: this.parent,
      limit: this.limit,
      usage: this.usage,
      spent: this.spent ? Math.round(this.spent * 100) / 100 : undefined,
      declined: this.declined,
      gate: this.gate,
      menu: this.menu,
      ports: this.ports.length ? this.ports : undefined,
      links: this.links.length ? this.links : undefined,
      resumable: this.canResume,
      chatId: this.chatId,
      restored: this.restored || undefined,
      paused: (this.paused && !this.proc) || undefined,
      shots: this.shots
    }
  }

  private setState(s: SessionState): void {
    if (this.state === s) return
    this.state = s
    if (s !== 'waiting') this.note = undefined
    if (s !== 'working') {
      this.step = undefined
      this.stepFromAgent = undefined
    }
    this.emit('changed')
  }

  private ring(note?: string): void {
    if (this.state === 'exited') return
    if (this.watched) {
      this.setState('idle')
      return
    }
    this.note = note?.slice(0, 160)
    const was = this.state
    this.state = 'waiting'
    this.step = undefined
    this.emit('changed')
    if (was !== 'waiting') this.emit('attention', this.note)
  }

  private onTitle(raw: string): void {
    if (this.userTitle) return
    // Agents prefix titles with spinners and glyphs; shells report their own exe path.
    const t = plainTitle(raw).replace(/^[^\p{L}\p{N}]+/u, '').trim()
    if (!t || /\.exe$/i.test(t) || t.includes(path.sep) || t.length > 80) return
    if (t === this.title) return
    // In a project, the project name beats a generic "Claude Code" title.
    if (this.project && isGenericTitle(t, this.base, this.label)) return
    this.title = t
    this.emit('changed')
  }

  /** A dim note from Switchboard on the line's screen (a scheduled run says why it started). */
  say(text: string): void {
    this.emitOut(`\x1b[2m  ${text}\x1b[0m\r\n`)
  }

  private emitOut(d: string): void {
    this.mirror.write(d)
    this.outBuf += d
    if (this.outBuf.length > 64 * 1024) this.flush()
    else this.flushTimer ??= setTimeout(() => this.flush(), 6)
  }

  private flush(): void {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    if (!this.outBuf) return
    const d = this.outBuf
    this.outBuf = ''
    this.emit('data', d)
  }
}

export function isGenericTitle(t: string, p: Profile, label: string): boolean {
  const x = t.toLowerCase()
  const base = p.command.replace(/\\/g, '/').split('/').pop()!.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()
  // Shell prompts set titles like "me@host: ~/projects/x".
  if (/^[\w.-]+@[\w.-]+:/.test(t)) return true
  return [label, p.name, base, 'bash', 'zsh', 'pwsh', 'powershell', 'wsl'].some((g) => g.toLowerCase() === x)
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)))
}

/** How a long prompt is typed: this many characters at a time, this far apart. */
const TYPE_CHUNK = 512
const TYPE_GAP_MS = 12
/** How an agent draws a long paste in its input box, in place of the text. */
const PASTE_STAND_IN = /\[Pasted (?:text #\d+|Content \d+ chars)/i

/** Splits text into pieces of at most `size`, never between the two halves of a surrogate pair. */
export function chunks(text: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + size)
    const c = text.charCodeAt(end - 1)
    if (end < text.length && c >= 0xd800 && c <= 0xdbff) end--
    out.push(text.slice(i, end))
    i = end
  }
  return out
}
