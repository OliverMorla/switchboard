import { promises as fsp } from 'node:fs'
import path from 'node:path'

/**
 * What Claude Code keeps about a chat outside its transcript: which chats are open right now
 * (`sessions/<pid>.json`) and what you typed (`history.jsonl`). Checked against 2.1.352 and
 * code.claude.com/docs/en/claude-directory.
 */

/** Where the side a folder is on lists its processes; none on macOS and Windows itself. */
function procOf(dir: string): string | undefined {
  const unc = /^(\\\\wsl(?:\.localhost|\$)\\[^\\]+)\\/i.exec(dir)
  if (unc) return `${unc[1]}\\proc`
  return process.platform === 'linux' ? '/proc' : undefined
}

/** `/proc/<pid>/stat`'s start time, which Claude Code writes down too: a reused process number isn't the same program. */
const startedAt = (stat: string): string | undefined => stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]

/**
 * The chats a running Claude Code has open, in any terminal (not `claude -p`, which doesn't write
 * itself down). Null when it can't be told.
 */
export async function runningClaude(dir: string): Promise<Set<string> | null> {
  const at = path.join(dir, 'sessions')
  const names = await fsp.readdir(at).catch(() => null)
  if (!names) return null
  const proc = procOf(dir)
  // One look at the process list: crashes leave hundreds of these files behind.
  const pids = proc ? new Set(await fsp.readdir(proc).catch(() => [] as string[])) : null
  if (pids && !pids.size) return null
  const out = new Set<string>()
  for (const n of names) {
    const pid = /^(\d+)\.json$/.exec(n)?.[1]
    if (!pid || (pids && !pids.has(pid))) continue
    let j: { sessionId?: unknown; procStart?: unknown }
    try {
      j = JSON.parse(await fsp.readFile(path.join(at, n), 'utf8')) as typeof j
    } catch {
      continue
    }
    if (typeof j.sessionId !== 'string') continue
    if (proc) {
      const stat = await fsp.readFile(path.join(proc, pid, 'stat'), 'utf8').catch(() => '')
      if (!stat || (typeof j.procStart === 'string' && startedAt(stat) !== j.procStart)) continue
    } else {
      try {
        process.kill(Number(pid), 0)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') continue
      }
    }
    out.add(j.sessionId)
  }
  return out
}

/** Claude Code's lock on a file: the folder `<file>.lock`, its time renewed while it's held. One left by a crash is stale after 10 s. */
const STALE_MS = 15_000

async function locked<T>(file: string, ms: number, fn: () => Promise<T>): Promise<T | null> {
  const lock = `${file}.lock`
  for (const until = Date.now() + ms; ; ) {
    try {
      await fsp.mkdir(lock)
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return null
      const st = await fsp.stat(lock).catch(() => null)
      if (st && Date.now() - st.mtimeMs > STALE_MS) await fsp.rmdir(lock).catch(() => undefined)
      else if (Date.now() > until) return null
      else await new Promise((r) => setTimeout(r, 60))
    }
  }
  const beat = setInterval(() => void fsp.utimes(lock, new Date(), new Date()).catch(() => undefined), 3000)
  try {
    return await fn()
  } finally {
    clearInterval(beat)
    await fsp.rmdir(lock).catch(() => undefined)
  }
}

interface Prompt {
  sessionId?: unknown
  project?: unknown
  pastedContents?: Record<string, { contentHash?: unknown } | null>
}

const pastes = (p: Prompt): string[] =>
  Object.values(p.pastedContents ?? {}).flatMap((x) => (typeof x?.contentHash === 'string' && /^[0-9a-f]{8,64}$/.test(x.contentHash) ? [x.contentHash] : []))

/**
 * Take prompts out of Claude Code's recall (`history.jsonl`, up-arrow and Ctrl+R), with the long
 * pastes only they used. Other Claude Codes keep writing to this file, so it's done while holding
 * Claude Code's own lock on it, as its `claude purge` does. Null when it couldn't be done: nothing
 * changed then.
 *
 * The file is edited in place, so it keeps its permissions from Windows too. What's kept only ever
 * moves towards the start, so a crash halfway can repeat a prompt but not lose one.
 */
export async function forgetPrompts(dir: string, drop: (sessionId: string, project: string) => boolean, waitMs = 8000): Promise<number | null> {
  const file = path.join(dir, 'history.jsonl')
  if (!(await fsp.stat(file).catch(() => null))) return 0
  return locked(file, waitMs, async () => {
    const h = await fsp.open(file, 'r+')
    try {
      for (;;) {
        const buf = await h.readFile()
        const keep: Buffer[] = []
        const gone = new Set<string>()
        const used = new Set<string>()
        let first = -1
        let n = 0
        for (let at = 0; at < buf.length; ) {
          const nl = buf.indexOf(10, at)
          const end = nl < 0 ? buf.length : nl + 1
          let p: Prompt | null = null
          try {
            p = JSON.parse(buf.toString('utf8', at, end)) as Prompt
          } catch {
            /* not ours to judge: kept */
          }
          if (p && drop(typeof p.sessionId === 'string' ? p.sessionId : '', typeof p.project === 'string' ? p.project : '')) {
            if (first < 0) first = at
            for (const x of pastes(p)) gone.add(x)
            n++
          } else {
            if (p) for (const x of pastes(p)) used.add(x)
            if (first >= 0) keep.push(buf.subarray(at, end))
          }
          at = end
        }
        if (!n) return 0
        // Something wrote without the lock: look again.
        if ((await h.stat()).size !== buf.length) continue
        const tail = Buffer.concat(keep)
        for (let at = 0; at < tail.length; ) at += (await h.write(tail, at, tail.length - at, first + at)).bytesWritten
        await h.truncate(first + tail.length)
        await h.sync().catch(() => undefined)
        for (const x of gone) if (!used.has(x)) await fsp.rm(path.join(dir, 'paste-cache', `${x}.txt`), { force: true }).catch(() => undefined)
        return n
      }
    } finally {
      await h.close()
    }
  }).catch(() => null)
}
