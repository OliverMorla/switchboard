import type { ApprovalRule } from '../../shared/protocol'

/** `git`, then any global options (`-C <dir>`, `-c key=value`, `--no-pager`…), then the subcommand. */
const git = (rest: string): RegExp => new RegExp(String.raw`^git\s+(?:-[Cc]\s+\S+\s+|(?!-[Cc]\s)--?[\w-]+(?:=\S+)?\s+)*` + rest)

/**
 * Commands that change something outside the line's own working copy, or can't be undone.
 * Matched on each piece of a shell command line (split on `;`, `&&`, `||`, `|` and newlines).
 */
export const APPROVAL_RULES: Record<ApprovalRule, { label: string; what: string; re: RegExp[] }> = {
  push: {
    label: 'Push',
    what: 'git push, and pushing images or releases',
    re: [git(String.raw`push\b`), /^(?:docker|podman)\s+push\b/, /^gh\s+release\s+create\b/, /^gh\s+pr\s+merge\b/]
  },
  destroy: {
    label: 'Delete',
    what: 'rm -rf, git reset --hard, git clean -f, deleting branches or repos',
    re: [
      /^(?:sudo\s+)?rm\s+(?:-\S*\s+)*-\S*[rR]\S*\s+(?:-\S+\s+)*\S/,
      git(String.raw`reset\s+.*--hard\b`),
      git(String.raw`clean\s+(?:-\S*\s+)*-\S*f`),
      git(String.raw`branch\s+(?:-\S+\s+)*(?:-D|--delete\s+--force|-d\s+-f)\b`),
      git(String.raw`push\s+.*(?:--delete|\s:\S)`),
      /^gh\s+repo\s+delete\b/,
      /^find\b.*\s(?:-delete\b|-exec(?:dir)?\s+(?:\S*\/)?rm\s)/,
      /^(?:Remove-Item|ri|rd|rmdir)\b.*-Recurse\b/i
    ]
  },
  publish: {
    label: 'Publish and deploy',
    what: 'npm publish, vercel --prod, wrangler deploy, eas submit and other releases',
    re: [
      /^(?:npm|pnpm|yarn|bun)\s+(?:\S+\s+)*publish\b/,
      /^cargo\s+publish\b/,
      /^(?:twine|poetry|uv)\s+(?:upload|publish)\b/,
      /^(?:npx\s+|bunx\s+|pnpm\s+(?:dlx\s+|exec\s+)?)?vercel\b.*(?:--prod\b|\bdeploy\b|\bpromote\b)/,
      /^(?:npx\s+|bunx\s+|pnpm\s+(?:dlx\s+|exec\s+)?)?wrangler\s+(?:deploy|publish|versions\s+deploy|pages\s+deploy)\b/,
      /^(?:npx\s+|bunx\s+)?(?:netlify\s+deploy|firebase\s+deploy|fly\s+deploy|flyctl\s+deploy|railway\s+up)\b/,
      /^(?:npx\s+|bunx\s+)?eas\s+(?:submit|update)\b/,
      /^(?:npx\s+)?(?:supabase\s+db\s+push|prisma\s+migrate\s+deploy)\b/,
      /^(?:kubectl\s+(?:apply|delete)|terraform\s+(?:apply|destroy)|pulumi\s+(?:up|destroy))\b/
    ]
  },
  database: {
    label: 'Database',
    what: 'DROP, TRUNCATE and DELETE without WHERE',
    re: [/\bdrop\s+(?:table|database|schema)\b/i, /\btruncate\s+(?:table\s+)?\w/i, /\bdelete\s+from\s+[\w."]+\s*(?:;|$|["'])/i]
  }
}

export const RULE_IDS = Object.keys(APPROVAL_RULES) as ApprovalRule[]

/** What can stand in front of a command without changing what it does. */
const WRAPPERS = [
  /^[({!]\s*/,
  /^(?:then|do|else|elif|if|while|until)\s+/,
  /^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+)+/,
  /^(?:sudo|doas)\s+(?:-[ugphCTDRr]\s+\S+\s+|(?!-[ugphCTDRr]\s)-\S+\s+)*/,
  /^env\s+(?:-[uC]\s+\S+\s+|(?!-[uC]\s)-\S+\s+)*/,
  /^(?:command|builtin|exec|time|nohup|setsid|eval)\s+/,
  /^(?:nice|ionice|stdbuf)\s+(?:-n\s+\S+\s+|(?!-n\s)-\S+\s+)*/,
  /^timeout\s+(?:-[sk]\s+\S+\s+|(?!-[sk]\s)-\S+\s+)*[\d.]+[smhd]?\s+/,
  /^xargs\s+(?:-[InPLsdEa]\s+\S+\s+|(?!-[InPLsdEa]\s)-\S+\s+)*/,
  /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c\s+/,
  /^(?:npx|bunx)\s+(?:(?:-y|--yes)\s+)?/,
  /^(?:pnpm|yarn)\s+dlx\s+/,
  /^["']/,
  // Where the program sits, and Windows' ending: `/usr/bin/git`, `git.exe`.
  /^(?:[A-Za-z]:)?[\w.~-]*[\\/](?:[^\s\\/'"]+[\\/])*(?=[\w.-]+(?:\s|$))/
]

function unwrap(piece: string): string {
  let p = piece.trim()
  for (let n = 0; n < 12; n++) {
    const before = p
    for (const w of WRAPPERS) p = p.replace(w, '')
    if (p === before) break
  }
  return p.replace(/^([\w-]+)\.(?:exe|cmd)(?=\s|$)/i, '$1').replace(/[\s)}"'`]+$/, '')
}

/** Split a shell command into the commands it runs, without what's wrapped around them (`sudo`, `env`, `bash -c`…). */
export function commandPieces(cmd: string): string[] {
  return cmd
    .split(/\r?\n|;|&&|\|\||\||\$\(|`|(?<![<>&])&(?![>&])/)
    .map(unwrap)
    .filter(Boolean)
}

/** Build output and caches that agents clear all the time: deleting only these doesn't ask. */
const REBUILDABLE = /^(?:\.\/)?(?:node_modules|dist|build|out|\.next|\.nuxt|\.svelte-kit|\.turbo|\.vite|\.cache|coverage|target|__pycache__|\.pytest_cache|\.parcel-cache|tmp|\/tmp\/\S+)\/?$/

function rebuildableOnly(piece: string): boolean {
  const m = /^(?:sudo\s+)?rm\s+(.*)$/.exec(piece)
  // `/tmp/../home/me` is not in /tmp.
  if (!m || m[1]!.includes('..')) return false
  const targets = m[1]!.split(/\s+/).filter((w) => w && !w.startsWith('-')).map((w) => w.replace(/^['"]|['"]$/g, ''))
  return targets.length > 0 && targets.every((t) => REBUILDABLE.test(t))
}

/** The first rule a command trips, among those turned on. SQL is matched on the whole text. */
export function riskOf(cmd: string, on: Record<ApprovalRule, boolean>): ApprovalRule | null {
  const pieces = commandPieces(cmd)
  for (const id of RULE_IDS) {
    if (!on[id]) continue
    const { re } = APPROVAL_RULES[id]
    if (id === 'database') {
      if (re.some((r) => r.test(cmd))) return id
    } else if (pieces.some((p) => re.some((r) => r.test(p)) && !(id === 'destroy' && rebuildableOnly(p)))) return id
  }
  return null
}

export const defaultRules = (): Record<ApprovalRule, boolean> => ({ push: true, destroy: true, publish: true, database: true })
