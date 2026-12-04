import fs from 'node:fs'
import { parse } from 'yaml'

/** What a line is mostly doing, for choosing the model that's best at it. */
export type Task = 'coding' | 'agentic' | 'reasoning'

export interface ModelEntry {
  name: string
  /** agents.yaml id of the agent that runs it. */
  agent: string
  /** `--model` / `/model` value; unknown ones only rank agents. */
  id?: string
  /** The word a limit message names it by: "fable", "opus", "astra". */
  family: string
  scores: Record<Task | 'overall', number>
}

const VENDORS = new Set(['claude', 'gpt', 'gemini', 'grok', 'kimi', 'qwen', 'deepseek', 'muse'])
const ID_RE = /^[\w.:/@+=,[\]-]{1,80}$/

/** "Claude Fable 5.2" → "fable"; "GPT-6.2 Astra" → "astra". */
export function familyOf(name: string): string {
  return (
    name
      .toLowerCase()
      .split(/\s+/)
      .find((w) => /^[a-z]+$/.test(w) && !VENDORS.has(w)) ?? name.toLowerCase()
  )
}

const score = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : undefined)

/** Parse models.yaml. Bad entries are skipped. */
export function parseModels(text: string): ModelEntry[] {
  let doc: unknown
  try {
    doc = parse(text)
  } catch {
    return []
  }
  const list = (doc as { models?: unknown } | null)?.models
  if (!Array.isArray(list)) return []
  const out: ModelEntry[] = []
  for (const raw of list.slice(0, 200)) {
    const r = (raw ?? {}) as Record<string, unknown>
    const s = (r.scores ?? {}) as Record<string, unknown>
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : ''
    const agent = typeof r.agent === 'string' ? r.agent.trim().toLowerCase() : ''
    const overall = score(s.overall)
    if (!name || !agent || overall === undefined) continue
    const id = typeof r.id === 'string' && ID_RE.test(r.id.trim()) ? r.id.trim() : undefined
    out.push({
      name,
      agent,
      id,
      family: familyOf(name),
      // A board the model isn't on falls back to its overall score.
      scores: { overall, coding: score(s.coding) ?? overall, agentic: score(s.agentic) ?? overall, reasoning: score(s.reasoning) ?? overall }
    })
  }
  return out
}

export function loadModels(file: string): ModelEntry[] {
  try {
    return parseModels(fs.readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

/**
 * The task a line is on, from its title and what it's doing. Coding agents code unless the words
 * say they're planning or reviewing (reasoning) or driving tools, browsers and machines (agentic).
 */
export function taskOf(text: string): Task {
  const t = text.toLowerCase()
  if (/\b(plan|planning|design|architect\w*|research|review\w*|audit\w*|explain|investigat\w*|why|analy[sz]\w*|threat model)\b/.test(t)) return 'reasoning'
  if (/\b(deploy\w*|browser|desktop|install\w*|set ?up|setup|migrat\w*|automat\w*|scrap\w*|ops|ci|release|run(ning)?|terminal)\b/.test(t)) return 'agentic'
  return 'coding'
}

/** The model a `--model` value or a status line's `model.id` names (`claude-opus-5-5[1m]` too). */
export function modelById(models: ModelEntry[], agent: string, id: string | undefined): ModelEntry | undefined {
  if (!id) return undefined
  const v = id.toLowerCase()
  const mine = models.filter((m) => m.agent === agent)
  return mine.find((m) => m.id && (v === m.id || v.startsWith(m.id))) ?? mine.find((m) => v === m.family)
}

/**
 * A limit message about one model rather than the whole plan: "You've hit your Fable limit",
 * "Opus weekly limit reached". Returns that model's family, or null.
 */
export function limitedFamily(text: string, models: ModelEntry[], agent: string): string | null {
  const families = [...new Set(models.filter((m) => m.agent === agent).map((m) => m.family))]
  if (!families.length) return null
  const re = new RegExp(`(?<!/model\\s)\\b(${families.join('|')})(?:\\s+\\d+(?:\\.\\d+)?)?\\s+(?:weekly\\s+|session\\s+|daily\\s+|usage\\s+)?limit\\b`, 'i')
  return re.exec(text)?.[1]?.toLowerCase() ?? null
}

/** Best model of `agent` for `task` that can be switched to, skipping the ones that are out. */
export function nextModel(models: ModelEntry[], agent: string, task: Task, out: Set<string>): ModelEntry | undefined {
  return models
    .filter((m) => m.agent === agent && m.id && !out.has(m.id))
    .sort((a, b) => b.scores[task] - a.scores[task] || b.scores.overall - a.scores.overall)[0]
}

/** How good an agent is at `task`: the model it's pinned to, else its best listed one. */
export function agentScore(models: ModelEntry[], agent: string, task: Task, pinned?: string): number | undefined {
  const m = modelById(models, agent, pinned)
  if (m) return m.scores[task]
  const mine = models.filter((x) => x.agent === agent)
  return mine.length ? Math.max(...mine.map((x) => x.scores[task])) : undefined
}

/** The value after a `--model` style flag in an argument list (or inside a `bash -lic` script). */
export function pinnedModel(args: string[], tpl: string[] | undefined): string | undefined {
  const flag = tpl?.[tpl.findIndex((x) => x.includes('{model}')) - 1]
  if (!flag) return undefined
  const words = args.join(' ').split(/\s+/)
  const i = words.indexOf(flag)
  if (i >= 0) return words[i + 1]?.replace(/^['"]|['"]$/g, '')
  return words.find((w) => w.startsWith(`${flag}=`))?.slice(flag.length + 1)
}
