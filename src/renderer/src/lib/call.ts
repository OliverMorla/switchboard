import type { ChatItem, SessionInfo } from '@shared/protocol'
import { hub } from './client'
import { chatOf, say, type Chat } from './feed'
import { limitLabel } from './lines'
import { needsTap, speakable, speakMenu, spokenChoice, spokenCommand } from './speakable'
import { useStore } from './store'
import { chime, hush, listen, readAloud, voicePrefs, VoiceProblem, type Listening } from './voice'

/** A hands-free conversation with one line: you talk, it works, the answer is read out, you talk again. */

export type Phase = 'listening' | 'writing' | 'working' | 'speaking' | 'paused' | 'problem'
export interface CallView {
  phase: Phase
  /** What you're saying, or said last. */
  heard: string
  /** What's being read out. */
  saying: string
  problem?: string
}

const SETTLE_MS = 1500
const NO_REPLY_MS = 12_000
/** What it said before a question reaches us just after the question does. */
const QUESTION_MS = 1200
const sign = (x: ChatItem): string => `${x.k}\0${x.at ?? ''}\0${x.text}`
const WANTS = { push: 'push', destroy: 'delete something', publish: 'publish or deploy', database: 'change a database', browser: 'use a website in Chrome', forget: 'delete something for good' }

export class Call {
  view: CallView = { phase: 'paused', heard: '', saying: '' }
  private ear: Listening | null = null
  private queue: string[] = []
  private last = ''
  /** Entries up to here were heard, or were there before the call. */
  private seen = { epoch: -1, id: -1, sig: '' }
  private asked = ''
  /** The last entry when it asked. */
  private askedFrom = -1
  private asking = { key: '', at: 0 }
  private tries = 0
  /** It's waiting for a tap, not for you to talk. */
  private onScreen = false
  private sentAt = 0
  private replied = true
  private quietSince = 0
  private turn = 0
  private closed = false
  private timer: ReturnType<typeof setInterval>

  constructor(
    readonly id: string,
    private show: (v: CallView) => void,
    private level: (n: number) => void,
    private over: () => void
  ) {
    this.timer = setInterval(() => this.look(), 400)
  }

  private get line(): SessionInfo | undefined {
    return useStore.getState().sessions[this.id]
  }

  private set(v: Partial<CallView>): void {
    if (this.closed) return
    this.view = { ...this.view, ...v }
    this.show(this.view)
  }

  begin(): void {
    const s = this.line
    if (!s) return this.over()
    this.catchUp(chatOf(this.id), true)
    if (this.question(s, 0)) void this.talk()
    else if (s.state === 'working' || s.state === 'starting') {
      this.replied = false
      this.set({ phase: 'working' })
    } else void this.hear()
  }

  /** Skip what's already there; only what comes next is read out. */
  private catchUp(c: Chat, skip: boolean): ChatItem[] {
    const tail = c.items.at(-1)
    if (c.epoch !== this.seen.epoch && !skip) {
      // Sent again from the start (the phone reconnected): ids are new, so find our place by what was said.
      const i = this.seen.sig ? c.items.findLastIndex((x) => sign(x) === this.seen.sig) : -1
      this.seen = { epoch: c.epoch, id: i >= 0 ? c.items[i]!.id : (tail?.id ?? -1), sig: this.seen.sig }
    }
    const fresh = skip ? [] : c.items.filter((x) => x.id > this.seen.id)
    if (tail) this.seen = { epoch: c.epoch, id: tail.id, sig: sign(tail) }
    else this.seen.epoch = c.epoch
    return fresh
  }

  /** Puts a new question in the queue. True when there's one. */
  private question(s: SessionInfo, wait = QUESTION_MS): boolean {
    const held = useStore.getState().approvals.find((a) => a.sessionId === this.id)
    const key = held ? `a:${held.id}` : s.menu ? `m:${s.menu.question}\0${s.menu.context ?? ''}\0${s.menu.options.map((o) => o.label).join('\0')}` : s.gate ? `g:${s.gate}` : s.limit && !s.limit.warn ? `l:${limitLabel(s.limit)}` : ''
    if (!key || key === this.asked) {
      if (!key) this.asked = ''
      return false
    }
    if (this.asking.key !== key) this.asking = { key, at: Date.now() }
    if (Date.now() - this.asking.at < wait) return false
    this.asked = key
    this.askedFrom = chatOf(this.id).items.at(-1)?.id ?? -1
    this.tries = 0
    this.queue.push(
      held ? `It wants to ${WANTS[held.rule]}. Allow or deny it on the screen.` : s.menu ? speakMenu(s.menu) : s.gate ? `It’s waiting for you on the screen: ${speakable(s.gate)}` : `It ${limitLabel(s.limit!)}. Choose what to do on the screen.`
    )
    return true
  }

  private busy(s: SessionInfo, c: Chat): boolean {
    if (s.state === 'working' || s.state === 'starting') return true
    if (c.pending.some((p) => Date.now() - p.at < 20_000)) return true
    return !this.replied && Date.now() - this.sentAt < NO_REPLY_MS
  }

  /** Something may have changed: a reply, a question, or the work is done. */
  look(): void {
    if (this.closed) return
    const s = this.line
    if (!s) return this.over()
    const c = chatOf(this.id)
    if (c.status === 'loading') return
    if (this.seen.epoch === -1) this.catchUp(c, true)
    for (const x of this.catchUp(c, false)) {
      // You said no, or something stopped it: your turn again, with nothing to read out.
      if (x.k === 'note') this.replied = true
      if (x.k !== 'agent') continue
      const t = speakable(x.text)
      if (t) this.queue.push((this.last = t))
      this.replied = true
    }
    const was = this.asked
    this.question(s)
    // Answered by tapping: carry on as if it had been said.
    if (was && !this.asked && this.view.phase === 'paused' && this.onScreen) {
      this.wait()
      // What it did about your answer may have arrived first.
      this.replied = c.items.some((x) => x.id > this.askedFrom && (x.k === 'agent' || x.k === 'note'))
    }
    const { phase, heard } = this.view
    if (this.queue.length) {
      // Don't talk over someone in the middle of a sentence.
      if (phase === 'working' || phase === 'paused' || (phase === 'listening' && !heard)) void this.talk()
      return
    }
    if (phase !== 'working') return
    if (s.state === 'exited') return this.set({ phase: 'problem', problem: 'This line has ended. Resume it to keep talking.' })
    if (this.busy(s, c) || (this.asking.key && this.asking.key !== this.asked && (s.menu || s.gate))) this.quietSince = 0
    else if (!this.quietSince) this.quietSince = Date.now()
    else if (Date.now() - this.quietSince > SETTLE_MS) {
      this.quietSince = 0
      if (this.replied) return void this.hear()
      this.replied = true
      this.queue.push('It finished without saying anything.')
      void this.talk()
    }
  }

  private stopEar(): void {
    this.turn++
    this.ear?.cancel()
    this.ear = null
    this.level(0)
  }

  private async talk(): Promise<void> {
    this.stopEar()
    const mine = this.turn
    this.set({ phase: 'speaking' })
    for (let text = this.queue.shift(); text; text = this.queue.shift()) {
      this.set({ saying: text })
      const all = await readAloud(text, () => this.level(1))
      if (this.closed || mine !== this.turn || !all) return
    }
    this.level(0)
    this.next()
  }

  private next(): void {
    const s = this.line
    if (!s) return this.over()
    const tapOnly = !s.menu || s.menu.multi
    if (this.asked && tapOnly) {
      this.onScreen = true
      this.set({ phase: 'paused' })
    }
    else if (!this.asked && this.busy(s, chatOf(this.id))) this.set({ phase: 'working' })
    else void this.hear()
  }

  async hear(): Promise<void> {
    this.onScreen = false
    this.stopEar()
    hush()
    const mine = this.turn
    this.set({ phase: 'listening', heard: '', saying: '', problem: undefined })
    chime(true)
    const ear = (this.ear = listen({
      onText: (heard) => mine === this.turn && this.set({ heard }),
      onLevel: (n) => mine === this.turn && this.level(n),
      onWriting: () => mine === this.turn && this.set({ phase: 'writing' })
    }))
    try {
      const text = (await ear.text).trim()
      if (this.closed || mine !== this.turn) return
      this.ear = null
      this.level(0)
      if (!text) return this.set({ phase: 'paused', heard: '' })
      chime(false)
      this.set({ heard: text })
      await this.take(text)
    } catch (e) {
      if (this.closed || mine !== this.turn) return
      this.ear = null
      this.level(0)
      this.set({ phase: 'problem', problem: e instanceof VoiceProblem ? e.message : `Listening didn’t work: ${(e as Error).message}` })
    }
  }

  private tell(text: string): Promise<void> {
    this.queue.push(text)
    return this.talk()
  }

  private async take(text: string): Promise<void> {
    const s = this.line
    if (!s) return this.over()
    const cmd = spokenCommand(text)
    if (cmd === 'end') return this.over()
    if (cmd === 'repeat') return this.tell(s.menu ? speakMenu(s.menu) : this.last || this.lastReply() || 'There’s nothing to repeat yet.')
    const menu = s.menu
    if (cmd === 'stop' && !menu) {
      if (s.state !== 'working') return this.set({ phase: 'paused' })
      hub.interrupt(this.id)
      this.replied = true
      return this.tell('Stopped.')
    }
    if (menu) {
      const n = spokenChoice(text, menu)
      if (!n) {
        if (++this.tries > 2) return this.tell('Pick an answer on the screen.').then(() => undefined)
        return this.tell(`I heard “${text}”. Say the number of your answer.`)
      }
      if (needsTap(menu, n)) {
        this.set({ phase: 'speaking' })
        await this.tellThenPause('Check that one on the screen, then tap it.')
        return
      }
      this.wait()
      if (!(await hub.answer(this.id, n, menu.options[n - 1]!.label))) this.set({ phase: 'problem', problem: 'The question changed before your answer got there.' })
      return
    }
    this.wait()
    if (!(await say(this.id, text, [], { voice: true, brief: voicePrefs().brief }))) this.set({ phase: 'problem', problem: 'That didn’t go through. Tap to say it again.' })
  }

  private async tellThenPause(text: string): Promise<void> {
    this.stopEar()
    const mine = this.turn
    this.set({ phase: 'speaking', saying: text })
    await readAloud(text, () => this.level(1))
    if (this.closed || mine !== this.turn) return
    this.onScreen = true
    this.set({ phase: 'paused' })
  }

  private wait(): void {
    this.onScreen = false
    this.sentAt = Date.now()
    this.replied = false
    this.quietSince = 0
    this.set({ phase: 'working' })
  }

  private lastReply(): string {
    const x = chatOf(this.id).items.findLast((i) => i.k === 'agent')
    return x ? speakable(x.text) : ''
  }

  /** The lamp: done talking, or let me talk. */
  tap(): void {
    if (this.view.phase === 'listening') return this.ear?.finish()
    if (this.view.phase === 'writing') return
    this.queue = []
    void this.hear()
  }

  pause(): void {
    this.stopEar()
    hush()
    this.queue = []
    this.set({ phase: 'paused', heard: '' })
  }

  close(): void {
    this.closed = true
    clearInterval(this.timer)
    this.stopEar()
    hush()
  }
}
