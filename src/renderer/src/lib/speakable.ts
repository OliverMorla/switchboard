import type { ScreenMenu } from '@shared/protocol'

/** What an agent wrote (Markdown), as something worth hearing: no code, no tables, no addresses. */
export function speakable(md: string): string {
  let t = md.replace(/\r/g, '')
  t = t.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*|$)/g, '$1There’s some code on the screen.\n')
  t = t.replace(/(^|\n)(?:\|[^\n]*\|[ \t]*(?:\n|$)){2,}/g, '$1There’s a table on the screen.\n')
  t = t
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<https?:\/\/[^>]+>|https?:\/\/\S+/g, 'a link')
    .replace(/`([^`\n]+)`/g, (_, c: string) => spokenCode(c))
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](?=\S)([^*_\n]*[^*_\s])[*_](?=[\s.,;:!?)]|$)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
  const lines = t.split('\n').map((l) =>
    l
      .replace(/^\s*(?:[-*_]\s*){3,}$/, '')
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*>\s?/, '')
      .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '')
      .replace(/^\s*(\d+)[.)]\s+/, '$1. ')
      .replace(/(?:^|\s)(~?(?:[\w.@-]+)?(?:\/[\w.@-]+){2,})/g, (m, p: string) => m.replace(p, p.split('/').pop()!))
      .trim()
  )
  // A line without an ending gets one, so the voice pauses between points.
  return lines
    .filter(Boolean)
    .map((l) => (/[.!?:;…]$/.test(l) ? l : `${l}.`))
    .join(' ')
    .replace(/[→⇒]/g, ' to ')
    .replace(/[•·✓✗✔✘]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `src/lib/a.ts` is said as its name; a short word as itself; a long expression not at all. */
function spokenCode(c: string): string {
  const t = c.trim()
  if (/^[\w.@~/\\-]+$/.test(t)) return t.split(/[\\/]/).filter(Boolean).pop() ?? t
  return t.length <= 40 ? t : 'some code'
}

/** Pieces short enough that a browser's voice doesn't stop halfway through, cut where it would pause anyway. */
export function sayChunks(text: string, max = 180): string[] {
  const out: string[] = []
  for (const s of text.match(/[^.!?…]+[.!?…]+["”’)]*\s*|[^.!?…]+$/g) ?? []) {
    let rest = s.trim()
    while (rest.length > max) {
      const cut = Math.max(rest.lastIndexOf(', ', max), rest.lastIndexOf(' ', max))
      const at = cut > max / 3 ? cut + 1 : max
      out.push(rest.slice(0, at).trim())
      rest = rest.slice(at).trim()
    }
    if (!rest) continue
    const last = out.at(-1)
    if (last && last.length + rest.length < max / 2) out[out.length - 1] = `${last} ${rest}`
    else out.push(rest)
  }
  return out
}

const label = (l: string): string => speakable(l.replace(/\((?:esc|y|n|p|a)\)/gi, '').replace(/^\[.?\]\s*/, '')).replace(/\.$/, '')

const HEAR_MAX = 240

/** What a question is about, to be read out: "Bash command: git push origin main." `whole` is false when some is left out. */
function aboutOf(m: ScreenMenu): { text: string; whole: boolean } {
  const all = (m.context ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join('. ').replace(/^(\w[\w ]{0,38})\. /, '$1: ')
  return all.length > HEAR_MAX ? { text: `${all.slice(0, HEAR_MAX)}, and more on the screen`, whole: false } : { text: all, whole: !all.startsWith('…') }
}

/** A question on the agent's screen, read out with its choices. */
export function speakMenu(m: ScreenMenu): string {
  if (m.multi) return `It has a question with several answers: ${speakable(m.question)} Pick them on the screen.`
  const { text } = aboutOf(m)
  return `It asks:${text ? ` ${text}.` : ''} ${speakable(m.question)} ${m.options.map((o, i) => `${i + 1}: ${label(o.label)}.`).join(' ')} Say the number.`
}

const NUMBERS: Record<string, number> = { one: 1, won: 1, first: 1, two: 2, to: 2, too: 2, second: 2, three: 3, third: 3, four: 4, for: 4, fourth: 4, five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, eight: 8, nine: 9 }

/**
 * Which option a spoken answer picks (1-based), or null. Strict on purpose: the whole answer has to be
 * a number, or an option word for word. "One thing, though…" must not approve a command.
 */
export function spokenChoice(said: string, m: ScreenMenu): number | null {
  const words = said.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
  const bare = words.replace(/^(?:(?:pick|choose|select|option|number|the)\s+)+/, '').replace(/\s+please$/, '')
  // "The second one", "first option".
  const t = /^(\w+) (?:one|option)$/.exec(bare)?.[1] ?? bare
  const n = /^\d$/.test(t) ? Number(t) : NUMBERS[t]
  if (n && n <= m.options.length) return n
  const same = m.options.findIndex((o) => label(o.label).toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim() === words)
  return same >= 0 ? same + 1 : null
}

const NO = /^(?:no\b|don.?t\b|cancel|reject|deny|stop|skip|not now|exit)/i
const HARD_TO_UNDO = /\brm\s+-|\bsudo\b|--force\b|--hard\b|\bpush\b|\bdrop\s+(?:table|database|schema)|\btruncate\b|\bdelete\b|\bremove-item\b|\bmkfs|\bdd\s+if|\bpublish\b|\bdeploy\b|\bkill\b|\bshutdown\b/i
const FOR_GOOD = /don.?t ask(?: me)? again|always|bypass|trust|allow all|all edits|auto|switch to|during this session/i
/** Asks to go ahead with something it doesn't name. */
const VAGUE = /\b(?:proceed|continue|allow|approve|permission|run this|this command)\b/i

/** Whether a choice is one to see before you make it: a yes to something hard to undo, for good, or that wasn't read out in full. */
export function needsTap(m: ScreenMenu, n: number): boolean {
  const l = m.options[n - 1]?.label ?? ''
  if (NO.test(l.trim())) return false
  return FOR_GOOD.test(l) || HARD_TO_UNDO.test(`${m.context ?? ''}\n${m.question}`) || !aboutOf(m).whole || (!m.context && VAGUE.test(m.question))
}

/** Things said to Switchboard, not to the agent. */
export function spokenCommand(said: string): 'end' | 'repeat' | 'stop' | null {
  const t = said.toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim()
  if (/^(?:hang up|end (?:the )?call|goodbye|bye|stop listening)$/.test(t)) return 'end'
  if (/^(?:repeat(?: that)?|say (?:that|it) again|what did (?:you|it) say)$/.test(t)) return 'repeat'
  if (/^(?:stop(?: it| that| working)?|cancel that)$/.test(t)) return 'stop'
  return null
}

/**
 * The words so far out of a browser's recognition results. Chrome on Android hands over each guess as
 * a result of its own that repeats everything before it; others hand over the next few words.
 */
export function mergeResults(parts: string[]): string {
  let all = ''
  for (const raw of parts) {
    const p = raw.trim()
    if (!p) continue
    if (p.toLowerCase().startsWith(all.toLowerCase())) all = p
    else if (!all.toLowerCase().endsWith(p.toLowerCase())) all = `${all} ${p}`
  }
  return all.trim()
}

/**
 * Hears when someone starts and stops talking, from the loudness of the microphone. The background
 * (a car is loud) is the quietest moment of the last two seconds: engines don't pause, voices do. So
 * steady noise never counts as talking, and a sentence's own pauses don't end it.
 */
export class Endpointer {
  private recent: { rms: number; dt: number }[] = []
  private span = 0
  private since = 0
  private loud = 0
  private quiet = 0
  talking = false
  constructor(private o: { startMs?: number; endMs?: number; giveUpMs?: number } = {}) {}

  /** Feed one loudness reading (RMS 0–1) and the time since the last. */
  push(rms: number, dt: number): 'start' | 'end' | 'nothing' | null {
    const { startMs = 150, endMs = 1500, giveUpMs = 15000 } = this.o
    this.recent.push({ rms, dt })
    this.span += dt
    while (this.span > 2000 && this.recent.length > 1) this.span -= this.recent.shift()!.dt
    this.since += dt
    // Listen to the room first.
    if (this.since < 250) return null
    const floor = Math.max(0.004, Math.min(...this.recent.map((r) => r.rms)))
    if (!this.talking) {
      this.loud = rms > floor * 2.4 ? this.loud + dt : Math.max(0, this.loud - dt)
      if (this.loud >= startMs) {
        this.talking = true
        this.quiet = 0
        return 'start'
      }
      return this.since >= giveUpMs ? 'nothing' : null
    }
    this.quiet = rms > floor * 1.8 ? 0 : this.quiet + dt
    return this.quiet >= endMs ? 'end' : null
  }
}
