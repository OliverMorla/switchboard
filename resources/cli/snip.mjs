// `sb screenshot`'s arguments, apart from sb.mjs so tests can read them without running the command.

export const SNIP_HELP = `sb screenshot [--monitor N | --all | --select] [--area x,y,w,h] [--delay S] [--out FILE] [--copy]
              [--include-switchboard] [--json]
sb screenshot --list

  Takes a screenshot on this computer and prints the file's path (Pictures/Switchboard by default).
  No flags: the screen with the pointer. --monitor N: the Nth screen from the left (see --list).
  --all: every screen as one picture. --select: you drag a rectangle (Esc cancels).
  --area: only this part, in pixels of the picture the other flags give.
  --delay: wait S seconds first (up to 60). --out: save it there instead. --copy: also put it on the
  clipboard. Switchboard's windows step aside unless --include-switchboard.
  Inside a line (an agent) this needs "Let agents see and use the screen" in Settings → Setup, and
  every screenshot shows in Activity.`

const VALUE = new Set(['--monitor', '--area', '--delay', '--out'])
const FLAG = new Set(['--all', '--select', '--copy', '--include-switchboard', '--json', '--list', '--help', '-h'])

/**
 * Parse `sb screenshot`'s arguments into the request for the desktop app (shared/snip.ts
 * `SnipRequest`) and what the command itself does with the result. `{ error }` when they don't make sense.
 */
export function parseSnipArgs(args) {
  const f = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const eq = /^(--[a-z-]+)=(.*)$/.exec(a)
    if (eq && VALUE.has(eq[1])) f[eq[1]] = eq[2]
    else if (VALUE.has(a)) {
      if (i + 1 >= args.length) return { error: `${a} needs a value.` }
      f[a] = args[++i]
    } else if (FLAG.has(a)) f[a] = true
    else return { error: `Unknown option ${a}. Run sb screenshot --help.` }
  }
  if (f['--help'] || f['-h']) return { help: true }
  if (f['--list']) return { list: true, json: !!f['--json'] }
  const picked = ['--monitor', '--all', '--select'].filter((k) => f[k] !== undefined)
  if (picked.length > 1) return { error: `Pick one of ${picked.join(', ')}.` }
  let target = { kind: 'here' }
  if (f['--all']) target = { kind: 'all' }
  if (f['--select']) target = { kind: 'area' }
  if (f['--monitor'] !== undefined) {
    const n = Number(f['--monitor'])
    if (!Number.isInteger(n) || n < 1 || n > 16) return { error: '--monitor takes a screen number from 1 (sb screenshot --list shows them).' }
    target = { kind: 'nth', n }
  }
  let area
  if (f['--area'] !== undefined) {
    if (target.kind === 'area') return { error: '--area and --select both pick the part; use one.' }
    const p = String(f['--area']).split(',').map((s) => Number(s.trim()))
    if (p.length !== 4 || p.some((n) => !Number.isFinite(n)) || p[0] < 0 || p[1] < 0 || p[2] < 1 || p[3] < 1) return { error: '--area takes x,y,width,height in pixels, e.g. --area 0,0,800,600.' }
    area = { x: Math.round(p[0]), y: Math.round(p[1]), w: Math.round(p[2]), h: Math.round(p[3]) }
  }
  let delay = 0
  if (f['--delay'] !== undefined) {
    delay = Number(f['--delay'])
    if (!Number.isFinite(delay) || delay < 0 || delay > 60) return { error: '--delay takes seconds, from 0 to 60.' }
  }
  const out = f['--out'] !== undefined ? String(f['--out']) : undefined
  if (out !== undefined && !/\.png$/i.test(out)) return { error: '--out must name a .png file.' }
  return {
    req: { target, delay, include: !!f['--include-switchboard'], area, copy: !!f['--copy'], save: out ? 'temp' : 'pictures' },
    out,
    json: !!f['--json']
  }
}
