import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { GitChange } from '../../shared/protocol'

export interface BriefInput {
  from: { name: string; agent: string; title: string; step?: string }
  to: { name: string; agent: string }
  machine: string
  cwd: string
  project?: { name: string; display: string; where: 'local' | 'wsl' }
  branch?: string
  changes: GitChange[]
  changeCount: number
  /** Last screen of the line handing over, plain text. */
  last: string
  /** Why it's handing over. */
  reason: 'user' | 'limit' | 'agent' | 'declined'
  now?: Date
}

const pad = (n: number): string => String(n).padStart(2, '0')
export const stamp = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'line'

/** File name for a brief: `2026-11-28-1702-switchboard-claude-to-codex.md`. */
export function briefName(b: BriefInput): string {
  return `${stamp(b.now ?? new Date())}-${slug(b.project?.name ?? b.from.title)}-${b.from.name}-to-${b.to.name}.md`
}

/** A short brief in the same format the handoff skill writes, so `/pickup` reads it. */
export function buildBrief(b: BriefInput): string {
  const d = b.now ?? new Date()
  const when = `${stamp(d).slice(0, 10)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  const why =
    b.reason === 'limit'
      ? `@${b.from.name} reached its usage limit`
      : b.reason === 'agent'
        ? `@${b.from.name} asked to hand over`
        : b.reason === 'declined'
          ? `@${b.from.name} declined the last request, so the user is trying another model; its last messages below show what was asked`
          : 'handed over from Switchboard'
  const where = b.project ? `${b.project.display}${b.project.where === 'wsl' ? ' (WSL)' : ''}` : b.cwd
  const files = b.changes.map((c) => `  - \`${c.s.trim() || 'M'}\` ${c.path}`)
  if (b.changeCount > b.changes.length) files.push(`  - …and ${b.changeCount - b.changes.length} more`)
  const fence = b.last.includes('```') ? '~~~~' : '```'

  return [
    `# Handoff: ${b.from.title}`,
    `- ${when} | Switchboard, from @${b.from.name} (${b.from.agent}) to @${b.to.name} (${b.to.agent}) | ${b.machine}, cwd ${where} | Mode: short`,
    `- Repo: ${where}${b.branch ? ` @ ${b.branch}` : ''}`,
    '',
    '## Next step',
    `Carry on with what @${b.from.name} was doing${b.from.step ? ` (last seen: ${b.from.step.toLowerCase()})` : ''}. ${why[0]!.toUpperCase()}${why.slice(1)}.`,
    'Read its last messages below, check the changed files and git state, then continue. Ask the user if the goal is unclear.',
    '',
    '## State',
    b.changeCount ? `- Uncommitted changes (${b.changeCount}):\n${files.join('\n')}` : '- No uncommitted changes.',
    '- Nothing here was approved for you: anything that needs the user’s OK (pushing, deleting, sending) still needs it.',
    '',
    `## Last messages from @${b.from.name}`,
    fence,
    b.last || '(the screen was empty)',
    fence,
    ''
  ].join('\n')
}

/** Folder the handoff and pickup skills share. */
export const handoffDir = (): string => process.env.SB_HANDOFF_DIR || path.join(os.homedir(), '.agents', 'handoffs')

/** Write a brief and point latest.md at it. Returns the file path. */
export function writeBrief(name: string, text: string, dir = handoffDir()): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, text)
  fs.writeFileSync(path.join(dir, 'latest.md'), text)
  return file
}

/** The first message a receiving agent gets. */
export function pickupMessage(file: string, from: string): string {
  return `@${from} handed this work to you. Read the handoff brief at ${file} first, check the repo state it describes, then carry on from its next step.`
}

/** `C:\Users\me\x` → `/mnt/c/Users/me/x`, for agents running inside WSL. */
export function toWslPath(p: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p)
  return m ? `/mnt/${m[1]!.toLowerCase()}/${m[2]!.replace(/\\/g, '/')}` : p.replace(/\\/g, '/')
}
