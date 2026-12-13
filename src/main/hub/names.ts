import { NAME_RE, slugName } from '../../shared/kinds'
import type { AgentDef, Profile } from '../../shared/protocol'

/** The call sign a new line starts from: the agent id (`claude`), else the line's name. */
export function baseName(profile: Profile, agents: AgentDef[]): string {
  if (profile.remote || profile.ssh) return slugName(profile.name)
  if (agents.some((a) => a.id === profile.kind)) return profile.account ? slugName(`${profile.kind}-${profile.account}`) : profile.kind
  if (profile.kind === 'shell' || profile.kind === 'wsl') return profile.kind
  return slugName(profile.name)
}

/** `codex`, then `codex-2`, `codex-3`… skipping names already taken in the project. */
export function allocName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  const b = NAME_RE.test(base) ? base : slugName(base)
  if (!used.has(b)) return b
  for (let n = 2; ; n++) {
    const c = `${b.slice(0, 21)}-${n}`
    if (!used.has(c)) return c
  }
}

/** Check a call sign the user typed. Returns the clean name or why it can't be used. */
export function checkName(input: string, taken: Iterable<string>): { name: string } | { error: string } {
  const name = input.trim().replace(/^@/, '').toLowerCase()
  if (!NAME_RE.test(name)) return { error: 'Use lowercase letters, digits and dashes, starting with a letter.' }
  if (new Set(taken).has(name)) return { error: `@${name} is already taken in this project.` }
  return { name }
}
