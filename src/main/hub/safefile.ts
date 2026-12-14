import fs from 'node:fs'

/**
 * JSON files Switchboard can't afford to lose (your lines, your settings): on disk before they
 * replace the old one, with a copy of the last good one beside them. A file damaged by a crash or a
 * power cut then costs minutes, not everything.
 */

/** What went wrong while reading, for the activity log (nothing can be logged that early). */
export const recovered: string[] = []

interface Known {
  /** The file on disk parses: worth keeping as the copy. */
  good: boolean
  copiedAt: number
}
const known = new Map<string, Known>()

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** The file's text, null when it isn't there. A file that's there but can't be read throws: starting as new would replace it. */
function read(file: string): string | null {
  for (let tries = 0; ; tries++) {
    try {
      return fs.readFileSync(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      // Antivirus and backup programs hold files for a moment.
      if (tries >= 10) throw new Error(`Couldn’t read ${file}: ${(err as Error).message}`)
      pause(100)
    }
  }
}

function parse<T>(text: string | null, ok: (v: unknown) => boolean): T | undefined {
  if (text === null) return undefined
  try {
    const v: unknown = JSON.parse(text)
    return ok(v) ? (v as T) : undefined
  } catch {
    return undefined
  }
}

/** Read `file`, or its copy when the file is damaged. Undefined when there's neither. */
export function readSafe<T>(file: string, ok: (v: unknown) => boolean = (v) => !!v && typeof v === 'object'): T | undefined {
  const text = read(file)
  if (text === null) return undefined
  const v = parse<T>(text, ok)
  if (v !== undefined) {
    known.set(file, { good: true, copiedAt: 0 })
    return v
  }
  known.set(file, { good: false, copiedAt: 0 })
  try {
    fs.copyFileSync(file, `${file}.damaged`)
  } catch {
    /* only for looking at later */
  }
  const copy = parse<T>(read(`${file}.bak`), ok)
  recovered.push(copy !== undefined ? `${file} was damaged; its last good copy is in use` : `${file} was damaged and had no copy; it’s kept as ${file}.damaged`)
  return copy
}

/** Replace `file` in one step. The copy is renewed when it's older than `every` ms. */
export function writeSafe(file: string, data: string, every = 0): void {
  const tmp = `${file}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeFileSync(fd, data)
    // Without this a power cut can leave the new name on an empty file.
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  const k = known.get(file) ?? { good: false, copiedAt: 0 }
  if (k.good && Date.now() - k.copiedAt >= every) {
    try {
      fs.copyFileSync(file, `${file}.bak`)
      k.copiedAt = Date.now()
    } catch {
      /* the file itself still gets written */
    }
  }
  for (let tries = 0; ; tries++) {
    try {
      fs.renameSync(tmp, file)
      break
    } catch (err) {
      if (tries >= 5) throw err
      pause(40)
    }
  }
  known.set(file, { good: true, copiedAt: k.copiedAt })
}
