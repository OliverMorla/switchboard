import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { constants as C, promises as fs } from 'node:fs'
import path from 'node:path'
import { MAX_EDIT, MAX_ENTRIES, MAX_INDEX, pathParts, SKIP_DIRS, type Encoding, type Eol, type FileEntry, type FileRead, type FileSaved } from '../../shared/files'

/**
 * The file editor's side of the hub: listing, reading and writing files of one line's folder.
 *
 * Who may: whoever may type into the line. The hub looks the line up with `own()`, so it has to be
 * the line's own person, signed in (with their PIN, if they have one), on a paired device. A paired
 * phone or laptop can already run `cat .env` in that line, so a stricter rule here would only look
 * safer. What a device can't do is pick the folder: that comes from the line, and paths are names
 * below it. Saves are on the activity timeline with the device's name, and so is another device
 * opening an env file. Names only: a file's contents never reach a log, a message or an error.
 *
 * Files in WSL are handled inside WSL (one short script), not through \\wsl.localhost: only there do
 * links resolve the way the agent sees them and does a file keep its mode and owner.
 */
export interface FilePlace {
  where: 'local' | 'wsl'
  dir: string
  distro?: string
}

/** A plain sentence for the person, never with a file's contents in it. */
export class FileProblem extends Error {}
const no = (message: string): never => {
  throw new FileProblem(message)
}

const OUTSIDE = 'That’s outside this project’s folder.'
const NO_ROOT = 'This line’s folder isn’t there anymore.'
const NOT_FILE = 'That isn’t a file you can edit.'
const READ_ONLY = 'This file is read-only.'
const OWNER = 'This file belongs to another user, so saving it here would change its owner.'

const isWin = process.platform === 'win32'

// ── Text and bytes ───────────────────────────────────────────────────────────

export const versionOf = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex')

/** A file's bytes as text, or null when they aren't text we could write back exactly. */
export function decodeFile(b: Buffer): { text: string; eol: Eol; enc: Encoding } | null {
  const enc: Encoding = b[0] === 0xff && b[1] === 0xfe ? 'utf16le' : b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 'utf8bom' : 'utf8'
  const raw = enc === 'utf16le' ? b.subarray(2).toString('utf16le') : b.subarray(enc === 'utf8bom' ? 3 : 0).toString('utf8')
  if (raw.includes('\0')) return null
  const crlf = raw.split('\r\n').length - 1
  const lf = raw.split('\n').length - 1
  const cr = raw.split('\r').length - 1
  const eol: Eol = cr === 0 ? 'lf' : crlf === lf && crlf === cr ? 'crlf' : 'mixed'
  const text = eol === 'crlf' ? raw.replace(/\r\n/g, '\n') : raw
  // Anything that doesn't come back byte for byte (Latin-1, an odd last byte) would be damaged by a save.
  return encodeFile(text, eol, enc).equals(b) ? { text, eol, enc } : null
}

export function encodeFile(text: string, eol: Eol, enc: Encoding): Buffer {
  const t = eol === 'crlf' ? text.replace(/\r?\n/g, '\r\n') : text
  if (enc === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, 'utf16le')])
  return enc === 'utf8bom' ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(t, 'utf8')]) : Buffer.from(t, 'utf8')
}

function asRead(b: Buffer, readOnly: boolean, known?: string): FileRead {
  if (b.length > MAX_EDIT) return { state: 'big', size: b.length }
  const version = versionOf(b)
  if (version === known) return { state: 'same' }
  const d = decodeFile(b)
  return d ? { state: 'text', ...d, version, ...(readOnly ? { readOnly } : {}) } : { state: 'binary', size: b.length }
}

// ── This computer's files ────────────────────────────────────────────────────

/** `child` is below `root` (both fully resolved). */
export function within(root: string, child: string): boolean {
  const r = path.relative(root, child)
  return r === '' || (!path.isAbsolute(r) && r !== '..' && !r.startsWith(`..${path.sep}`))
}

const code = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? ''
const missing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(code(e))

/** Node's errors name the path; people get a sentence instead. */
function plain(e: unknown, doing: string): never {
  if (e instanceof FileProblem) throw e
  const c = code(e)
  if (c === 'EACCES' || c === 'EPERM') return no(`This computer’s file permissions don’t let Switchboard ${doing}.`)
  if (c === 'EBUSY') return no('Another program is using this file. Try again in a moment.')
  if (c === 'ENOSPC') return no('The disk is full.')
  if (c === 'EROFS') return no('That disk is read-only.')
  if (c === 'ELOOP') return no('That link leads in a circle.')
  return no(`Couldn’t ${doing}${c ? ` (${c})` : ''}.`)
}

const rootOf = (dir: string): Promise<string> => fs.realpath(dir).catch(() => no(NO_ROOT))

/** Where a path really is, after every link in it; null when nothing's there. Outside the root is refused. */
async function resolveIn(root: string, parts: string[]): Promise<string | null> {
  const real = await fs.realpath(path.join(root, ...parts)).catch((e) => (missing(e) ? null : plain(e, 'open that')))
  if (real !== null && !within(root, real)) no(OUTSIDE)
  return real
}

/**
 * Opens a file and makes sure it's still the one that was checked: an agent could swap a folder for
 * a link between the check and the open.
 */
async function openIn(root: string, parts: string[], real: string): Promise<fs.FileHandle> {
  const st = await fs.stat(real)
  if (!st.isFile()) no(NOT_FILE)
  const fh = await fs.open(real, C.O_RDONLY | (C.O_NOFOLLOW ?? 0) | (C.O_NONBLOCK ?? 0))
  try {
    const now = await resolveIn(root, parts)
    const [a, b] = await Promise.all([fh.stat({ bigint: true }), now ? fs.stat(now, { bigint: true }) : null])
    if (!b || a.ino !== b.ino || a.dev !== b.dev || !a.isFile()) no('This file changed while it was being opened. Try again.')
    return fh
  } catch (e) {
    await fh.close()
    throw e
  }
}

async function readAll(fh: fs.FileHandle): Promise<Buffer> {
  // One byte over the limit is enough to know it's too big, also when it grew since the check.
  const buf = Buffer.alloc(Math.min(MAX_EDIT, (await fh.stat()).size) + 1)
  let n = 0
  for (;;) {
    const r = await fh.read(buf, n, buf.length - n, n)
    n += r.bytesRead
    if (!r.bytesRead || n === buf.length) return buf.subarray(0, n)
  }
}

const canWrite = (p: string): Promise<boolean> => fs.access(p, C.W_OK).then(() => true, () => false)

async function listLocal(dir: string, parts: string[]): Promise<FileEntry[]> {
  const root = await rootOf(dir)
  const at = (await resolveIn(root, parts)) ?? no('That folder isn’t there anymore.')
  const all = (await fs.readdir(at!, { withFileTypes: true })).filter((e) => e.name !== '.git')
  return Promise.all(
    all.slice(0, MAX_ENTRIES).map(async (e) => {
      if (!e.isSymbolicLink()) return { name: e.name, dir: e.isDirectory() }
      const to = await fs.stat(path.join(at!, e.name)).catch(() => null)
      return { name: e.name, dir: !!to?.isDirectory(), link: true }
    })
  )
}

/** Every file's path below the folder, nearest first, without following linked folders. */
async function indexLocal(dir: string): Promise<string[]> {
  const root = await rootOf(dir)
  const skip = new Set(SKIP_DIRS)
  const out: string[] = []
  const end = Date.now() + 8000
  let level = ['']
  while (level.length && out.length < MAX_INDEX && Date.now() < end) {
    const next: string[] = []
    for (let i = 0; i < level.length && out.length < MAX_INDEX && Date.now() < end; i += 32) {
      const lists = await Promise.all(
        level.slice(i, i + 32).map(async (d) => ({ d, list: await fs.readdir(path.join(root, d), { withFileTypes: true }).catch(() => []) }))
      )
      for (const { d, list } of lists)
        for (const e of list) {
          const p = d ? `${d}/${e.name}` : e.name
          if (e.isDirectory()) {
            if (!skip.has(e.name)) next.push(p)
          } else if (e.isFile() || (e.isSymbolicLink() && (await fs.stat(path.join(root, p)).catch(() => null))?.isFile())) out.push(p)
        }
    }
    level = next
  }
  return out.slice(0, MAX_INDEX)
}

async function readLocal(dir: string, parts: string[], known?: string): Promise<FileRead> {
  const root = await rootOf(dir)
  const real = await resolveIn(root, parts)
  if (!real) return { state: 'gone' }
  const st = await fs.stat(real).catch((e) => (missing(e) ? null : plain(e, 'open this file')))
  if (!st) return { state: 'gone' }
  if (!st.isFile()) no(NOT_FILE)
  if (st.size > MAX_EDIT) return { state: 'big', size: st.size }
  const fh = await openIn(root, parts, real)
  try {
    return asRead(await readAll(fh), !(await canWrite(real)), known)
  } finally {
    await fh.close()
  }
}

/**
 * Windows' own replace, which keeps the old file's permissions, attributes and creation time (a
 * plain rename would leave it with the folder's). The paths travel in the environment, not as code.
 */
function replaceWindows(from: string, to: string): Promise<void> {
  const script = '$ErrorActionPreference="Stop"; [IO.File]::Replace($env:SB_FROM, $env:SB_TO, [NullString]::Value)'
  return new Promise((resolve, reject) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 20_000, env: { ...process.env, SB_FROM: from, SB_TO: to } },
      (e) => (e ? reject(new FileProblem('Windows wouldn’t replace this file. Another program may have it open.')) : resolve())
    )
  )
}

async function saveLocal(dir: string, parts: string[], bytes: Buffer, base: string | null): Promise<FileSaved> {
  const root = await rootOf(dir)
  const saved: FileSaved = { state: 'saved', version: versionOf(bytes) }

  if (base === null) {
    // A new file: created only if nothing has that name, not even a broken link.
    const folder = (await resolveIn(root, parts.slice(0, -1))) ?? no('That folder isn’t there anymore.')
    const at = path.join(folder!, parts.at(-1)!)
    const fh = await fs.open(at, 'wx').catch((e) => (code(e) === 'EEXIST' ? null : plain(e, 'create a file here')))
    if (!fh) {
      const there = await readLocal(dir, parts).catch(() => null)
      return there?.state === 'text' ? { state: 'conflict', version: there.version } : no('Something with that name is already there.')
    }
    try {
      await fh.writeFile(bytes)
      await fh.sync().catch(() => {})
    } catch (e) {
      await fs.rm(at, { force: true }).catch(() => {})
      plain(e, 'create this file')
    } finally {
      await fh.close()
    }
    return saved
  }

  const real = await resolveIn(root, parts)
  if (!real) return { state: 'conflict', version: null }
  const current = async (): Promise<string | null> => {
    const now = await resolveIn(root, parts)
    if (!now) return null
    const fh = await openIn(root, parts, now)
    try {
      return versionOf(await readAll(fh))
    } finally {
      await fh.close()
    }
  }
  const before = await current()
  if (before !== base) return { state: 'conflict', version: before }
  // A rename would get around a read-only mark, so it's asked about first.
  if (!(await canWrite(real))) no(READ_ONLY)
  const st = await fs.stat(real)

  // Beside the file (a rename only replaces within one disk), private until it has the file's own mode.
  const tmp = path.join(path.dirname(real), `${path.basename(real).slice(0, 200)}.sb-${crypto.randomBytes(5).toString('hex')}.tmp`)
  const fh = await fs.open(tmp, 'wx', 0o600).catch((e) => plain(e, 'save in this folder'))
  try {
    try {
      await fh.writeFile(bytes)
      if (!isWin) {
        const mine = await fh.stat()
        if (mine.uid !== st.uid || mine.gid !== st.gid) await fh.chown(st.uid, st.gid).catch(() => no(OWNER))
        await fh.chmod(st.mode & 0o7777)
      }
      await fh.sync().catch(() => {})
    } finally {
      await fh.close()
    }
    // The last look before it's replaced: an agent may have written it meanwhile.
    const now = await current()
    if (now !== base) return { state: 'conflict', version: now }
    if (isWin) await replaceWindows(tmp, real)
    else await fs.rename(tmp, real)
    return saved
  } finally {
    // Gone already after the rename; after anything else, no copy stays behind.
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

// ── Files in WSL ─────────────────────────────────────────────────────────────

const ENV_FIND = `\\( -name '.env*' -o -name '*.env' -o -name '.dev.vars*' \\)`

/**
 * The same rules, inside WSL. Every value arrives on stdin, ended by a NUL, so nothing a file is
 * called can be read as code, and no contents show up in a process list. The first line says how it went.
 */
export const WSL_FILES = String.raw`
export LC_ALL=C
f() { IFS= read -r -d '' "$1"; }
f op; f dir; f rel; f base; f size; f max
say() { printf '%s\n' "$*"; exit 0; }
cd -- "$dir" 2>/dev/null || say noroot
R=$(pwd -P); R="${'$'}{R%/}"
inside() { case "$1" in "$R"/*|"${'$'}{R:-/}") return 0;; esac; return 1; }
sum() { sha256sum < "$1" 2>/dev/null | cut -d' ' -f1; }
find_() { timeout 8 find "$R/" -mindepth 1 -type d \( ${SKIP_DIRS.map((d) => `-name '${d}'`).join(' -o ')} \) -prune -o "$@" -printf '%P\0' 2>/dev/null; }
if [ "$op" = index ]; then
  printf 'ok\n'
  find_ -xtype f ${ENV_FIND} | head -z -n 500
  find_ -xtype f | head -z -n "$max"
  exit 0
fi
if [ "$op" = save ] && [ -z "$base" ]; then
  case "$rel" in */*) up="${'$'}{rel%/*}";; *) up=;; esac
  D=$(realpath -e -- "$R/$up" 2>/dev/null) || say nodir
  inside "$D" || say outside
  [ -d "$D" ] || say nodir
  T="$D/${'$'}{rel##*/}"
  if [ -e "$T" ] || [ -L "$T" ]; then [ -f "$T" ] && say "conflict $(sum "$T")"; say exists; fi
  set -C
  { head -c "$size" > "$T"; } 2>/dev/null || say nowrite
  [ "$(stat -c %s -- "$T")" = "$size" ] || { rm -f -- "$T"; say short; }
  say ok
fi
P=$(realpath -e -- "$R/$rel" 2>/dev/null) || say gone
inside "$P" || say outside
if [ "$op" = list ]; then
  [ -d "$P" ] || say nodir
  [ -r "$P" ] || say noread
  printf 'ok\n'
  find "$P/" -mindepth 1 -maxdepth 1 ! -name .git -printf '%y%Y%f\0' 2>/dev/null | head -z -n "$max"
  exit 0
fi
[ -f "$P" ] || say notfile
[ -r "$P" ] || say noread
# Opened first, then checked: this is the file that's read, whatever the path turns into meanwhile.
{ exec 3< "$P"; } 2>/dev/null || say noread
inside "$(readlink "/proc/$$/fd/3")" || say outside
if [ "$op" = read ]; then
  n=$(stat -L -c %s "/proc/$$/fd/3")
  [ "$n" -gt "$max" ] && say "big $n"
  w=0; [ -w "$P" ] && w=1
  printf 'ok %s\n' "$w"
  head -c "$((max + 1))" <&3
  exit 0
fi
now=$(sum "/proc/$$/fd/3")
[ "$now" = "$base" ] || say "conflict $now"
[ -w "$P" ] || say readonly
n="${'$'}{P##*/}"
T=$(mktemp -- "${'$'}{P%/*}/${'$'}{n:0:200}.sb-XXXXXXXX.tmp" 2>/dev/null) || say nowrite
trap 'rm -f -- "$T"' EXIT
head -c "$size" > "$T" || say short
[ "$(stat -c %s -- "$T")" = "$size" ] || say short
chown --reference="$P" -- "$T" 2>/dev/null || say owner
chmod --reference="$P" -- "$T" || say owner
sync -- "$T" 2>/dev/null
[ "$(realpath -e -- "$R/$rel" 2>/dev/null)" = "$P" ] || say gone
now=$(sum "$P")
[ "$now" = "$base" ] || say "conflict $now"
mv -fT -- "$T" "$P" 2>/dev/null || say nowrite
say ok
`

export type RunScript = (place: FilePlace, stdin: Buffer) => Promise<Buffer>

const runWsl: RunScript = (place, stdin) =>
  new Promise((resolve, reject) => {
    const p = spawn('wsl.exe', [...(place.distro ? ['-d', place.distro] : []), '-e', 'bash', '-c', WSL_FILES], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 25_000 })
    const out: Buffer[] = []
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.on('error', reject)
    p.on('close', (status) => (status === 0 ? resolve(Buffer.concat(out)) : reject(new Error('wsl'))))
    p.stdin.on('error', () => {})
    p.stdin.end(stdin)
  })

const WSL_SAYS: Record<string, string> = {
  noroot: NO_ROOT,
  outside: OUTSIDE,
  nodir: 'That folder isn’t there anymore.',
  notfile: NOT_FILE,
  noread: 'This file’s permissions don’t let Switchboard open it.',
  nowrite: 'This folder’s permissions don’t let Switchboard save here.',
  readonly: READ_ONLY,
  owner: OWNER,
  exists: 'Something with that name is already there.',
  short: 'The file didn’t arrive whole, so nothing was changed. Try again.'
}

async function inWsl(run: RunScript, place: FilePlace, o: { op: string; rel?: string; base?: string; max?: number; bytes?: Buffer }): Promise<{ say: string; arg: string; body: Buffer }> {
  const head = [o.op, place.dir, o.rel ?? '', o.base ?? '', String(o.bytes?.length ?? 0), String(o.max ?? 0)].map((v) => `${v}\0`).join('')
  const out = await run(place, Buffer.concat([Buffer.from(head, 'utf8'), o.bytes ?? Buffer.alloc(0)])).catch(() => no('WSL didn’t answer. Check that it’s running, then try again.'))
  const nl = out!.indexOf(10)
  const [say = '', arg = ''] = out!.subarray(0, Math.max(0, nl)).toString('utf8').split(' ')
  if (WSL_SAYS[say]) no(WSL_SAYS[say]!)
  if (!['ok', 'gone', 'big', 'conflict'].includes(say)) no('WSL didn’t answer as expected. Try again.')
  return { say, arg, body: out!.subarray(nl + 1) }
}

const names = (b: Buffer): string[] => b.toString('utf8').split('\0').filter(Boolean)

// ── What the hub calls ───────────────────────────────────────────────────────

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
const inOrder = (list: FileEntry[]): FileEntry[] => list.sort((a, b) => Number(b.dir) - Number(a.dir) || collator.compare(a.name, b.name))

export class Files {
  /** One save at a time in a folder, so two windows can't both pass the check. */
  private saving = new Map<string, Promise<unknown>>()
  private indexing = new Map<string, Promise<string[]>>()

  constructor(private run: RunScript = runWsl) {}

  private parts(place: FilePlace, rel: unknown, file = true): string[] {
    const p = pathParts(rel, place.where === 'local' && isWin) ?? no(OUTSIDE)
    if (file && !p!.length) no(NOT_FILE)
    // Its config can hold tokens and its hooks run as commands: git's folder stays git's.
    if (p!.some((x) => x.toLowerCase() === '.git')) no('Git’s own files don’t open here.')
    return p!
  }

  async list(place: FilePlace, rel: unknown): Promise<FileEntry[]> {
    const parts = this.parts(place, rel, false)
    if (place.where === 'local') return inOrder(await listLocal(place.dir, parts).catch((e) => plain(e, 'open this folder')))
    const r = await inWsl(this.run, place, { op: 'list', rel: parts.join('/'), max: MAX_ENTRIES })
    if (r.say === 'gone') no('That folder isn’t there anymore.')
    // Two letters of type (its own, and what a link leads to), then the name.
    return inOrder(names(r.body).map((x) => ({ name: x.slice(2), dir: x[1] === 'd', ...(x[0] === 'l' ? { link: true } : {}) })))
  }

  index(place: FilePlace): Promise<string[]> {
    const key = JSON.stringify(place)
    const busy = this.indexing.get(key)
    if (busy) return busy
    const job = (
      place.where === 'local'
        ? indexLocal(place.dir).catch((e) => plain(e, 'look through this folder'))
        : inWsl(this.run, place, { op: 'index', max: MAX_INDEX }).then((r) => [...new Set(names(r.body))])
    ).finally(() => this.indexing.delete(key))
    this.indexing.set(key, job)
    return job
  }

  /** `known`: the version you have; `same` comes back instead of the text when it's still that. */
  async read(place: FilePlace, rel: unknown, known?: string): Promise<FileRead> {
    const parts = this.parts(place, rel)
    if (place.where === 'local') return readLocal(place.dir, parts, known).catch((e) => plain(e, 'open this file'))
    const r = await inWsl(this.run, place, { op: 'read', rel: parts.join('/'), max: MAX_EDIT })
    if (r.say === 'gone') return { state: 'gone' }
    if (r.say === 'big') return { state: 'big', size: Number(r.arg) }
    return asRead(r.body, r.arg !== '1', known)
  }

  /** `base`: the version the edit started from, or null to create a file. */
  async save(place: FilePlace, rel: unknown, f: { text: string; eol: Eol; enc: Encoding; base: string | null }): Promise<FileSaved> {
    const parts = this.parts(place, rel)
    const bytes = encodeFile(f.text, f.eol, f.enc)
    if (bytes.length > MAX_EDIT) no(`That’s over ${MAX_EDIT / 1024 / 1024} MB, more than this editor saves.`)
    const key = JSON.stringify(place)
    const before = this.saving.get(key) ?? Promise.resolve()
    const job = before.catch(() => {}).then(async (): Promise<FileSaved> => {
      if (place.where === 'local') return saveLocal(place.dir, parts, bytes, f.base).catch((e) => plain(e, 'save this file'))
      const r = await inWsl(this.run, place, { op: 'save', rel: parts.join('/'), base: f.base ?? '', bytes })
      if (r.say === 'ok') return { state: 'saved', version: versionOf(bytes) }
      return { state: 'conflict', version: r.say === 'conflict' && r.arg ? r.arg : null }
    })
    this.saving.set(key, job)
    void job.catch(() => {}).finally(() => this.saving.get(key) === job && this.saving.delete(key))
    return job
  }
}
