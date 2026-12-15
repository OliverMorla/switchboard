import type { AgentDef, AgentKind, SessionState } from './protocol'

/** Kinds that aren't agents from agents.yaml. */
export const BASE_KINDS: Record<string, { label: string; color: string; agent: boolean }> = {
  shell: { label: 'Shell', color: '#AEB6C3', agent: false },
  wsl: { label: 'WSL', color: '#63C7D9', agent: false },
  custom: { label: 'Custom', color: '#D9B36C', agent: true }
}

/** Label, colour and agent-ness for any kind, from the agent catalog or the base kinds. */
export function kindMeta(kind: AgentKind, agents: AgentDef[]): { label: string; color: string; agent: boolean } {
  const a = agents.find((x) => x.id === kind)
  if (a) return { label: a.name, color: a.color, agent: a.agent }
  return BASE_KINDS[kind] ?? BASE_KINDS.custom!
}

/** Lamp colours offered in the line editor. */
export const LAMP_SWATCHES = ['#E8875D', '#D9B36C', '#6FD6A6', '#63C7D9', '#8EB1FF', '#B59CFF', '#FF8FB1', '#AEB6C3']

/** Colours offered for a person. */
export const PERSON_SWATCHES = ['#E8875D', '#8EB1FF', '#6FD6A6', '#B59CFF', '#FF8FB1', '#D9B36C', '#63C7D9']

/** A call sign from free text: lowercase letters, digits and dashes, starting with a letter. */
export function slugName(s: string): string {
  const v = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/-+/g, '-')
    .replace(/-$/, '')
    .slice(0, 24)
  return v || 'line'
}

export const NAME_RE = /^[a-z][a-z0-9-]{0,23}$/

/** First `@name` in a message and the text after it: `@codex fix it` → { to: 'codex', text: 'fix it' }. */
export function parseMention(input: string): { to: string; text: string } | null {
  const m = /^\s*@([a-z][a-z0-9-]{0,23})\b[\s,:]*([\s\S]*)$/i.exec(input)
  return m ? { to: m[1]!.toLowerCase(), text: m[2]!.trim() } : null
}

/** A plain device name from a user agent: "iPhone", "Windows PC"… */
export function uaDeviceName(ua: string, touch = false): string {
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'iPad'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows PC'
  if (/Linux/.test(ua)) return 'Linux computer'
  return 'A device'
}

/**
 * A line that asks you something you can answer: a question, a step to allow, or no quota left. The
 * phone's "Needs you" cards and the number on the app's icon count these.
 */
export const asksYou = (s: { state: SessionState; menu?: unknown; gate?: string; limit?: { warn?: boolean } }): boolean => s.state !== 'exited' && !!(s.menu || s.gate || (s.limit && !s.limit.warn))
