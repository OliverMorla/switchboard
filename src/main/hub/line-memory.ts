/**
 * How much memory each line takes: its agent and everything the agent started (tools, MCP servers,
 * a dev server). A process belongs to the line named in its environment where that can be read
 * (Linux and WSL), else to its parent's line. Only memory of the process's own counts, as in Task
 * Manager, so two agents sharing the same program file aren't charged for it twice.
 */
export interface Proc {
  pid: number
  ppid: number
  /** Its own memory, kB. */
  kb: number
  /** When it started, in whatever unit the system uses: ids are reused, so a parent has to be older. */
  at?: number
  /** The line's id from its environment. */
  mark?: string
  /** Processor time it has used so far, ms. */
  ms?: number
}

export interface Owners {
  /** The first process of each line on the hub's own side. */
  roots: Map<number, string>
  /** Every running line. */
  ids: Set<string>
}

/** Remembers which line a process was in, for one whose parent has since ended. */
export type Seen = Map<string, string>

/** Which line each program belongs to. */
export function lineOwners(procs: Proc[], o: Owners, seen: Seen = new Map()): Map<number, string | null> {
  const by = new Map(procs.map((p) => [p.pid, p]))
  const owner = new Map<number, string | null>()
  const of = (p: Proc): string | null => {
    const path: Proc[] = []
    let who: string | null = null
    for (let at: Proc | undefined = p; at && !path.includes(at); ) {
      const known = owner.get(at.pid)
      if (known !== undefined) {
        who = known
        break
      }
      path.push(at)
      const own = at.mark && o.ids.has(at.mark) ? at.mark : o.roots.get(at.pid)
      if (own) {
        who = own
        break
      }
      const up: Proc | undefined = by.get(at.ppid)
      const parent: Proc | undefined = up && up !== at && !(up.at !== undefined && at.at !== undefined && up.at > at.at) ? up : undefined
      if (!parent && at.at !== undefined) {
        const was = seen.get(key(at))
        if (was && o.ids.has(was)) who = was
      }
      at = parent
    }
    for (const x of path) owner.set(x.pid, who)
    return who
  }
  for (const p of procs) of(p)
  return owner
}

const key = (p: Proc): string => `${p.pid}:${p.at ?? ''}`

export function lineMemory(procs: Proc[], o: Owners, seen: Seen = new Map()): Map<string, number> {
  const owner = lineOwners(procs, o, seen)
  const kb = new Map<string, number>()
  const next: [string, string][] = []
  for (const p of procs) {
    const who = owner.get(p.pid)
    if (!who) continue
    kb.set(who, (kb.get(who) ?? 0) + p.kb)
    if (p.at !== undefined) next.push([key(p), who])
  }
  seen.clear()
  for (const [k, v] of next) seen.set(k, v)
  return kb
}

/** The last look at every process's processor time, to see what they used since. */
export interface CpuSeen {
  at: number
  ms: Map<string, number>
}

/** Percent of the whole computer's processor that each line used since the last look, and the look to keep for the next one. */
export function lineCpu(procs: Proc[], owner: Map<number, string | null>, was: CpuSeen | undefined, now: number, cores: number): { cpu: Map<string, number>; seen: CpuSeen } {
  const cpu = new Map<string, number>()
  const seen: CpuSeen = { at: now, ms: new Map() }
  const room = was ? (now - was.at) * Math.max(1, cores) : 0
  for (const p of procs) {
    if (p.ms === undefined) continue
    const k = key(p)
    seen.ms.set(k, p.ms)
    const who = owner.get(p.pid)
    if (!who || room <= 0) continue
    // One that wasn't there the last time used all its time since.
    const used = Math.max(0, p.ms - (was!.ms.get(k) ?? 0))
    cpu.set(who, Math.min(100, (cpu.get(who) ?? 0) + (100 * used) / room))
  }
  return { cpu, seen }
}

/**
 * WSL's (or Linux's) memory, a line for each line it's sent: "<total kB> <available kB>", and after
 * a "p" every process as "p=<pid>:<parent>:<own kB>,…", the lines they belong to as "e=…" and the
 * processor time of each as "c=<pid>:<hundredths of a second>,…". No
 * double quotes: they'd have to survive Windows' command line.
 */
export const PROC_LOOP = [
  'while read -r q; do',
  'while read -r k v _; do case $k in MemTotal:) t=$v;; MemAvailable:) a=$v;; esac; done </proc/meminfo;',
  'case $q in p) echo $t $a',
  "p=$(cat /proc/[0-9]*/status 2>/dev/null | awk -v OFS=: -v ORS=, '/^Pid:/{p=$2} /^PPid:/{q=$2} /^RssAnon:/{a=$2} /^RssShmem:/{print p,q,a+$2}')",
  "e=$(grep -aszoH '^SWITCHBOARD_SESSION=.*' /proc/[0-9]*/environ | tr '\\0' ,)",
  "c=$(cat /proc/[0-9]*/stat 2>/dev/null | awk -v X=x -v OFS=: -v ORS=, '{sub(/\\(.*\\)/,X); print $1,$14+$15}');;",
  '*) echo $t $a;; esac; done'
].join(' ')

/** The processes in one answer of `PROC_LOOP`; undefined when it has none. */
export function parseProcs(line: string | null): Proc[] | undefined {
  const m = / p=(\S*)(?: e=(\S*))?(?: c=(\S*))?/.exec(line ?? '')
  if (!m?.[1]) return undefined
  const marks = new Map<number, string>()
  for (const x of (m[2] ?? '').split(',')) {
    const e = /^\/proc\/(\d+)\/environ:SWITCHBOARD_SESSION=([\w-]+)$/.exec(x)
    if (e) marks.set(Number(e[1]), e[2]!)
  }
  const ms = new Map((m[3] ?? '').split(',').filter(Boolean).map((x) => x.split(':').map(Number) as [number, number]))
  return m[1].split(',').flatMap((x) => {
    const [pid, ppid, kb] = x.split(':').map(Number)
    if (!pid || ppid === undefined || !Number.isFinite(kb)) return []
    const mark = marks.get(pid)
    return [{ pid, ppid, kb: kb!, ...(mark ? { mark } : {}), ...(ms.has(pid) ? { ms: ms.get(pid)! * 10 } : {}) }]
  })
}

/** macOS's `ps -axo pid=,ppid=,rss=,time=` (the time as [[hours:]minutes:]seconds.hundredths). */
export function parsePs(text: string): Proc[] {
  return text.split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+([\d:.]+))?\s*$/.exec(l)
    const ms = m?.[4] ? Math.round(m[4].split(':').reduce((n, x) => n * 60 + Number(x), 0) * 1000) : undefined
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), kb: Number(m[3]), ...(ms !== undefined ? { ms } : {}) }] : []
  })
}
