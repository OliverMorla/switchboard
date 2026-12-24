import fs from 'node:fs'
import { parse } from 'yaml'
import type { AgentDef, Profile } from '../../shared/protocol'
import { BASE_KINDS } from '../../shared/kinds'

const ID_RE = /^[a-z][a-z0-9-]{0,23}$/
const MCP = ['claude', 'codex', 'opencode', 'gemini']
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const strings = (v: unknown, max = 40): string[] | undefined =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String).slice(0, max) : undefined

/** An argument list that must use `token` somewhere (`[--model, "{model}"]`). */
function placeholder(v: unknown, token: string): string[] | undefined {
  const a = strings(v, 10)
  return a?.some((x) => x.includes(token)) ? a : undefined
}

/** Validate one agents.yaml entry. Returns null (and why) when it can't be used. */
export function parseAgent(raw: unknown): { agent: AgentDef } | { error: string } {
  const r = (raw ?? {}) as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim().toLowerCase() : ''
  if (!ID_RE.test(id)) return { error: `"${String(r.id)}" isn't a valid id (lowercase letters, digits and dashes).` }
  if (id in BASE_KINDS) return { error: `"${id}" is reserved.` }
  const command = typeof r.command === 'string' ? r.command.trim() : ''
  if (!command) return { error: `${id} needs a command.` }
  const regexes = (v: unknown): string[] | undefined =>
    strings(v)?.filter((p) => {
      try {
        new RegExp(p, 'i')
        return true
      } catch {
        return false
      }
    })
  const limits = regexes(r.limits)
  const warn = regexes(r.warn)
  const declines = regexes(r.declines)
  const gates = regexes(r.gates)
  const inst = (r.install ?? {}) as Record<string, unknown>
  const str = (v: unknown, max = 400): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
  const install = { win: str(inst.win), mac: str(inst.mac), linux: str(inst.linux), url: str(inst.url) }
  return {
    agent: {
      id,
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 40) : id,
      command,
      args: strings(r.args),
      resume: strings(r.resume),
      resumeId: strings(r.resumeId),
      configEnv: typeof r.configEnv === 'string' && ENV_RE.test(r.configEnv) ? r.configEnv : undefined,
      personal: personalDirs(r.personal),
      quiet: quietEnv(r.quiet),
      quietArgs: strings(r.quietArgs),
      limits: limits?.length ? limits : undefined,
      fallback: strings(r.fallback)?.map((x) => x.toLowerCase()),
      color: typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : '#D9B36C',
      agent: r.agent !== false,
      mcp: MCP.includes(r.mcp as never) ? (r.mcp as AgentDef['mcp']) : undefined,
      warn: warn?.length ? warn : undefined,
      login: strings(r.login),
      status: strings(r.status),
      declines: declines?.length ? declines : undefined,
      gates: gates?.length ? gates : undefined,
      declineTo: strings(r.declineTo)?.map((x) => x.toLowerCase()),
      install: Object.values(install).some(Boolean) ? install : undefined,
      update: str(r.update),
      strengths: strings(r.strengths, 12),
      sessionId: placeholder(r.sessionId, '{id}'),
      fork: placeholder(r.fork, '{id}'),
      model: placeholder(r.model, '{model}'),
      effort: placeholder(r.effort, '{effort}'),
      defaults: choiceDefaults(r.defaults)
    }
  }
}

/** `defaults`: the model and effort a line starts with when nothing else picks one. */
function choiceDefaults(v: unknown): AgentDef['defaults'] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const d = v as Record<string, unknown>
  const ok = (x: unknown): string | undefined => (typeof x === 'string' && MODEL_RE.test(x.trim()) ? x.trim() : undefined)
  const out = { model: ok(d.model), effort: ok(d.effort) }
  return out.model || out.effort ? out : undefined
}

/** `quiet`: variable → value that turns off the CLI's telemetry for one launch. */
function quietEnv(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, d] of Object.entries(v as Record<string, unknown>)) if (ENV_RE.test(k) && (typeof d === 'string' || typeof d === 'number' || typeof d === 'boolean')) out[k] = String(d)
  return Object.keys(out).length ? out : undefined
}

/** `personal`: variable → folder (relative, no `..`) under each profile's own folder for this agent. */
function personalDirs(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, d] of Object.entries(v as Record<string, unknown>))
    if (ENV_RE.test(k) && typeof d === 'string' && /^[\w.-]+(\/[\w.-]+)*$/.test(d) && !d.split('/').includes('..')) out[k] = d
  return Object.keys(out).length ? out : undefined
}

/** Parse agents.yaml text. Bad entries are skipped and reported, never fatal. */
export function parseCatalog(text: string): { agents: AgentDef[]; errors: string[] } {
  const errors: string[] = []
  let doc: unknown
  try {
    doc = parse(text)
  } catch (err) {
    return { agents: [], errors: [`agents.yaml: ${(err as Error).message.split('\n')[0]}`] }
  }
  if (doc == null) return { agents: [], errors }
  if (!Array.isArray(doc)) return { agents: [], errors: ['agents.yaml should be a list of agents.'] }
  const agents: AgentDef[] = []
  for (const raw of doc.slice(0, 60)) {
    const r = parseAgent(raw)
    if ('error' in r) errors.push(r.error)
    else if (!agents.some((a) => a.id === r.agent.id)) agents.push(r.agent)
  }
  return { agents, errors }
}

/** Built-in list first; the user's file replaces entries by id and adds new ones. */
export function mergeCatalogs(base: AgentDef[], user: AgentDef[]): AgentDef[] {
  const out = base.map((a) => user.find((u) => u.id === a.id) ?? a)
  for (const u of user) if (!out.some((a) => a.id === u.id)) out.push(u)
  return out
}

export function loadCatalog(builtinFile: string, userFile: string): { agents: AgentDef[]; errors: string[] } {
  const read = (f: string): string | null => {
    try {
      return fs.readFileSync(f, 'utf8')
    } catch {
      return null
    }
  }
  const base = parseCatalog(read(builtinFile) ?? '')
  const userText = read(userFile)
  const user = userText === null ? { agents: [], errors: [] } : parseCatalog(userText)
  return { agents: mergeCatalogs(base.agents, user.agents), errors: [...base.errors, ...user.errors] }
}

/** The arguments that resume a line's conversation, or null when its agent can't. */
export function resumeArgs(profile: Profile, agents: AgentDef[]): string[] | null {
  const a = agents.find((x) => x.id === profile.kind)
  if (!a?.resume?.length) return null
  // Don't double up when the line already resumes on its own (`claude --continue`, or a
  // specific past conversation opened from Chats: `claude --resume <id>` picks itself up).
  const flat = profile.args.join(' ')
  if (a.resume.every((r) => profile.args.includes(r))) return profile.args
  if (a.resumeId?.length && flat.includes(a.resumeId.filter((x) => !x.includes('{id}')).join(' '))) return profile.args
  return withArgs(profile, a.resume)
}

/** A model name or effort level as given by a person or an agent: plain characters only. */
export const MODEL_RE = /^[\w.:/@+=,[\]-]{1,80}$/

/** Arguments for `--model` / `--effort` style choices, or an error naming what the agent can't do. */
export function choiceArgs(agent: AgentDef | undefined, o: { model?: string; effort?: string }): { args: string[] } | { error: string } {
  const out: string[] = []
  const name = agent?.name ?? 'This agent'
  for (const k of ['model', 'effort'] as const) {
    const v = o[k]?.trim()
    if (!v) continue
    if (!MODEL_RE.test(v)) return { error: `“${v.slice(0, 40)}” isn’t a ${k} name.` }
    const tpl = agent?.[k]
    if (!tpl) return { error: k === 'effort' ? `${name} can’t be given an effort level when it starts${agent?.model ? ' (some take it in the model name)' : ''}.` : `${name} can’t be given a model when it starts.` }
    out.push(...tpl.map((x) => x.replace(`{${k}}`, v)))
  }
  return { args: out }
}

/**
 * The agent's default model and effort (agents.yaml `defaults`), for each one the line's own
 * arguments don't already set: a model or effort picked for the line, or in its profile, wins.
 */
export function defaultChoiceArgs(agent: AgentDef | undefined, args: string[]): string[] {
  const d = agent?.defaults
  if (!d) return []
  const flat = ` ${args.join(' ')} `
  const has = (tpl: string[], token: string): boolean => {
    const i = tpl.findIndex((x) => x.includes(token))
    const before = tpl[i]!.slice(0, tpl[i]!.indexOf(token))
    // `model_reasoning_effort={effort}` is its own marker; `--model {model}` is marked by the flag.
    if (before) return flat.includes(before)
    const flag = tpl[i - 1]
    return !!flag && (flat.includes(` ${flag} `) || flat.includes(` ${flag}=`))
  }
  const pick: { model?: string; effort?: string } = {}
  if (d.model && agent.model && !has(agent.model, '{model}')) pick.model = d.model
  if (d.effort && agent.effort && !has(agent.effort, '{effort}')) pick.effort = d.effort
  const r = choiceArgs(agent, pick)
  return 'args' in r ? r.args : []
}

/** Fill `{id}` in an argument list (session ids are checked like resume ids). */
export function idArgs(tpl: string[] | undefined, id: string): string[] | null {
  if (!tpl?.length || !/^[\w.-]{4,80}$/.test(id)) return null
  return tpl.map((x) => x.replace('{id}', id))
}

/** The arguments that open one past conversation, or null when the agent can't. */
export function resumeIdArgs(agent: AgentDef | undefined, id: string): string[] | null {
  if (!agent?.resumeId?.length || !/^[\w.-]{4,80}$/.test(id)) return null
  return agent.resumeId.map((x) => x.replace('{id}', id))
}

const shq = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

/**
 * Add arguments to the agent a profile runs. For `wsl.exe … bash -lic "…; claude"` lines they
 * go inside the shell script, after the agent's command.
 */
export function withArgs(profile: Profile, extra: string[]): string[] {
  const bin = profile.command.replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '').toLowerCase()
  const last = profile.args.at(-1)
  if (bin === 'wsl' && last && profile.args.at(-2) === '-lic') return [...profile.args.slice(0, -1), `${last} ${extra.map(shq).join(' ')}`]
  return [...profile.args, ...extra]
}

const unq = (s: string): string => (s.startsWith("'") && s.endsWith("'") ? s.slice(1, -1).replace(/'\\''/g, "'") : s)

/**
 * An OpenCode 2 launch of a profile saved with OpenCode 1's `--model <m>` (or `-m`): OpenCode 2's
 * terminal app has no such flag (only `opencode run` does) and prints its help instead. The model
 * goes in OPENCODE_CONFIG_CONTENT, merged over what is there already, and the line runs its own
 * server (`--standalone`), since the shared background one doesn't read this terminal's variables.
 * Checked against OpenCode 2.4.5 on 2026-12-23.
 */
export function openCode2Launch(p: Profile): Profile {
  let model: string | undefined
  let args = p.args
  const bin = p.command.replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '').toLowerCase()
  const last = args.at(-1)
  const script = bin === 'wsl' && !!last && args.at(-2) === '-lic'
  if (script) {
    // `wsl.exe … bash -lic "…; opencode --model x"`: the flag is inside the shell's command.
    const re = /(^|\s)(?:--model|-m)(?:=|\s+)('(?:[^']|'\\'')*'|[^\s;'"]+)/
    const m = re.exec(last!)
    if (m) {
      model = unq(m[2]!)
      args = [...args.slice(0, -1), last!.replace(re, '$1').replace(/\s{2,}/g, ' ').trimEnd()]
    }
  } else {
    const out: string[] = []
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!
      const eq = /^(?:--model|-m)=(.+)$/.exec(a)
      if (eq) model = eq[1]
      else if ((a === '--model' || a === '-m') && i + 1 < args.length) model = args[++i]
      else out.push(a)
    }
    if (model !== undefined) args = out
  }
  if (model === undefined) return p
  let env = p.env
  const have = p.env?.OPENCODE_CONFIG_CONTENT
  let base: Record<string, unknown> | null = {}
  try {
    const v = have ? (JSON.parse(have) as unknown) : {}
    base = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    base = null
  }
  // Config that isn't a JSON object stays as it was: it's someone's, and the model can't join it.
  if (base) env = { ...p.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...base, model }) }
  const own = (script ? args.at(-1)!.split(/\s+/) : args).includes('--standalone')
  if (!own) args = withArgs({ ...p, args }, ['--standalone'])
  return { ...p, args, env }
}

/** First line of `text` that matches one of the agent's usage-limit patterns. */
export function matchLimit(lines: string[], patterns: string[] | undefined): string | null {
  if (!patterns?.length) return null
  const res = patterns.map((p) => new RegExp(p, 'i'))
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim()
    if (l && res.some((r) => r.test(l))) return l.replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 200)
  }
  return null
}

/**
 * First-run questions an agent asks before it takes a prompt: folder trust, mostly. Typing a
 * prompt into one answers it with the keys of the prompt (Claude Code's trust menu starts on
 * "No, exit"; Cursor's quits on q), so a prompt waits until the user has answered.
 * Checked against Claude Code 2.1, Gemini CLI 0.72 and Cursor Agent on 2026-12-03.
 */
export const GATE_PATTERNS = [
  // Gemini CLI, Cursor Agent, Codex, older Claude Code.
  '\\bdo you trust the (files|contents) (in|of) this (folder|directory|workspace)',
  '\\bdo you trust this (folder|directory|workspace)\\b',
  // Claude Code: "Quick safety check: Is this a project you created or one you trust?"
  '\\bis this a project you created or one you trust\\b',
  // Cursor Agent's heading.
  '\\bworkspace trust required\\b',
  // Older Codex.
  '\\ballow codex to work in this folder\\b'
]

/**
 * How assistants usually say no. Matched only on the last lines once the agent goes quiet,
 * and only ever turned into an offer the user taps, so a rare false match costs one click.
 */
export const DECLINE_PATTERNS = [
  "\\bI (can['’]?t|cannot|won['’]?t|am not able to|['’]m not able to|am unable to|['’]m unable to) (help|assist) (you )?with (that|this|requests? like)",
  "\\bI (can['’]?t|cannot|won['’]?t) (do|provide|create|write|generate|produce) (that|this)\\b",
  "\\bI['’]m not (comfortable|going to) (help|helping|assist|assisting)",
  "\\bthis (request|task) (violates|goes against|isn['’]t something I can)"
]
