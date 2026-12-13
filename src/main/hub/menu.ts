import type { ScreenMenu } from '../../shared/protocol'

/**
 * Agents ask their questions as menus drawn on the terminal ("Do you want to proceed? ❯ 1. Yes
 * 2. No"). This reads one off the screen, so the phone can show real buttons and voice mode can read
 * it out. It would rather miss a menu than invent one: a numbered list in a reply isn't a question.
 */

/** Box-drawing at the sides of a line, and trailing space. */
const bare = (l: string): string => l.replace(/^(\s*)[│┃|]/, '$1 ').replace(/[│┃|]\s*$/, '').trimEnd()
const isRule = (l: string): boolean => /^[\s╭╮╰╯├┤┌┐└┘]*[─━╌┄═▔▁-]{6,}[\s─━╌┄═▔▁╭╮╰╯├┤┌┐└┘-]*$/.test(l)
/** Dashed: Claude Code draws these around the command inside its question, not around the question. */
const isInner = (l: string): boolean => /[╌┄]{6,}/.test(l)
const blank = (l: string | undefined): boolean => !l || !l.trim()

const NUMBERED = /^(\s*)(?:([❯›▶>])\s*)?(\d{1,2})[.)]\s+(\S.*)$/
const POINTED = /^(\s*)[❯›]\s+(\S.*)$/
const FOOTER = /\b(?:esc|enter|tab|space)\b.{0,12}\bto\b|↑|↓|\bto (?:navigate|cancel|select|confirm)\b/i
/** An empty input box: the agent is waiting for a message, not for a choice. */
const PROMPT = /^\s*[❯›>]\s*$/

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s)

export function screenMenu(screen: string[]): ScreenMenu | null {
  const lines = screen.map(bare)
  while (lines.length && blank(lines.at(-1))) lines.pop()
  return numbered(lines) ?? pointed(lines)
}

/** The lines after a menu: a hint line makes it a menu; an input box or more text means it isn't one now. */
function ending(lines: string[], from: number): { footer: boolean; live: boolean } {
  const rest = lines.slice(from).filter((l) => !blank(l) && !isRule(l))
  return { footer: rest.slice(0, 5).some((l) => FOOTER.test(l)), live: rest.length <= 6 && !rest.some((l) => PROMPT.test(l)) }
}

/** The question above the first option, and what it's about further up. */
function above(lines: string[], first: number): { question: string; context?: string; boxed: boolean } {
  let i = first - 1
  while (i >= 0 && (blank(lines[i]) || isInner(lines[i]!))) i--
  if (i < 0 || isRule(lines[i]!)) return { question: '', boxed: true }
  const q: string[] = []
  while (i >= 0 && !blank(lines[i]) && !isRule(lines[i]!) && q.length < 6) q.unshift(lines[i--]!.trim())
  const ctx: string[] = []
  // Up to the rule that starts the menu, or the agent's last message.
  for (; i >= 0 && ctx.length < 80 && !/^\s*[⏺●•✻✶✢·▸✔]\s/.test(lines[i]!); i--) {
    if (isInner(lines[i]!)) ctx.unshift('')
    else if (isRule(lines[i]!)) break
    else ctx.unshift(lines[i]!)
  }
  // Longer than the screen: say that the start is missing, or half a command looks like all of it.
  if (i < 0 && !blank(lines[0]) && lines.length > 12) ctx.unshift('…')
  // Codex asks first, then shows the command right above the choices.
  const asks = /\?\s*$/.test(q.join(' ')) ? -1 : ctx.findIndex((l) => /\?\s*$/.test(l))
  const command = asks >= 0 ? q.splice(0) : []
  if (asks >= 0) {
    q.push(ctx[asks]!.trim())
    ctx.splice(0, asks + 1)
  }
  const pad = Math.min(...ctx.filter((l) => !blank(l)).map((l) => /^\s*/.exec(l)![0].length), 40)
  const context = [...ctx.map((l) => l.slice(pad)), ...(command.length ? ['', ...command] : [])].join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { question: clip(q.join(' '), 400), context: context ? clip(context, 2400) : undefined, boxed: false }
}

function numbered(lines: string[]): ScreenMenu | null {
  // The last option with the cursor on it.
  let cur = -1
  for (let i = lines.length - 1; i >= 0 && cur < 0; i--) if (NUMBERED.exec(lines[i]!)?.[2]) cur = i
  if (cur < 0) return null
  const num = (i: number): number => Number(NUMBERED.exec(lines[i]!)?.[3] ?? NaN)
  const rows = new Map<number, number>([[num(cur), cur]])
  // Neighbours by number, with a description (or a rule) between them at most.
  for (const dir of [-1, 1] as const) {
    let n = num(cur)
    let gap = 0
    for (let i = cur + dir; i >= 0 && i < lines.length && gap < 7; i += dir) {
      if (num(i) === n + dir) {
        n += dir
        rows.set(n, i)
        gap = 0
      } else gap++
    }
  }
  const count = rows.size
  if (count < 2 || !rows.has(1)) return null
  const order = Array.from({ length: count }, (_, k) => rows.get(k + 1))
  if (order.some((x) => x === undefined)) return null
  const at = order as number[]
  let last = at[count - 1]!
  const width = Math.max(...lines.map((l) => (isRule(l) ? l.length : 0)))
  const options = at.map((row, k) => {
    let label = NUMBERED.exec(lines[row]!)![4]!.trim()
    const desc: string[] = []
    const stop = at[k + 1] ?? lines.length
    for (let i = row + 1; i < stop && !blank(lines[i]) && !isRule(lines[i]!) && !FOOTER.test(lines[i]!); i++) {
      desc.push(lines[i]!.trim())
      if (k === count - 1) last = i
    }
    // Too long for one row: what's under it is the rest of it, not a description.
    for (let end = lines[row]!.length; width && desc.length; ) {
      const next = desc[0]!
      const cut = end >= width - 1
      // Wider than the rule: then the rule isn't as wide as the screen, and says nothing about wrapping.
      if (end > width || (!cut && end + 1 + next.split(' ')[0]!.length < width)) break
      label += (cut && !/\s$/.test(label) ? '' : ' ') + next
      end = lines[row]!.indexOf(NUMBERED.exec(lines[row]!)![4]!) + next.length
      desc.shift()
    }
    return { label: clip(label, 200), ...(desc.length ? { desc: clip(desc.join(' '), 300) } : {}) }
  })
  const end = ending(lines, last + 1)
  const top = above(lines, at[0]!)
  if (!end.live || (!end.footer && !/\?\s*$/.test(top.question)) || (top.boxed && !end.footer)) return null
  const multi = options.some((o) => /^(\[[ x✓✔]?\]|[☐☑☒◯◉])/i.test(o.label))
  return {
    question: top.question || 'Choose one',
    ...(top.context ? { context: top.context } : {}),
    options,
    at: num(cur) - 1,
    numbered: true,
    ...(multi ? { multi: true } : {})
  }
}

/** A menu without numbers ("❯ No, exit / Yes, I trust this folder"): only with its "Enter to confirm" line. */
function pointed(lines: string[]): ScreenMenu | null {
  let cur = -1
  for (let i = lines.length - 1; i >= 0 && cur < 0; i--) if (POINTED.test(lines[i]!)) cur = i
  if (cur < 0) return null
  const indent = POINTED.exec(lines[cur]!)![1]!.length
  const option = (i: number): string | null => {
    const l = lines[i]
    if (blank(l) || isRule(l!)) return null
    const m = /^(\s*)(\S.*)$/.exec(l!)!
    return m[1]!.length === indent + 2 ? m[2]! : null
  }
  let first = cur
  while (option(first - 1)) first--
  let last = cur
  while (option(last + 1)) last++
  if (last === first) return null
  const end = ending(lines, last + 1)
  if (!end.live || !end.footer || !lines.slice(last + 1).some((l) => /enter to (?:confirm|select)/i.test(l))) return null
  const top = above(lines, first)
  const options = Array.from({ length: last - first + 1 }, (_, k) => ({ label: clip(first + k === cur ? POINTED.exec(lines[cur]!)![2]!.trim() : option(first + k)!.trim(), 200) }))
  return { question: top.question || 'Choose one', ...(top.context ? { context: top.context } : {}), options, at: cur - first, numbered: false }
}
