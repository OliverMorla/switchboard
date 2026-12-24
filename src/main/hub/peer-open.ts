/**
 * Lines on your other computers ("open a chat on the laptop that says …"). The sending hub posts
 * `POST /peer/open` to the other computer's Switchboard over the tailnet; that hub starts the line
 * for its owner and types the prompt once the agent is ready. `GET /peer/lines/<id>` reads back the
 * screen of a line opened that way, and nothing else.
 *
 * Who may call is the receiving hub's decision (tailnet-id.ts: one of the owner's own devices, by
 * Tailscale account, not a tagged machine), and only when its owner turned on "Your other
 * computers can start lines here" at that computer. Files go first, with the checked transfer in
 * xfer.ts, and arrive in the Inbox; the request names them by Inbox id, so the receiver only ever
 * points the agent at files it holds itself.
 *
 * Nothing here knows about the hub: tests run where CI does.
 */

export const PEER_PROMPT_MAX = 20_000
export const PEER_FILES_MAX = 20
/** How long the sender waits for the other hub to start the line. */
export const PEER_OPEN_MS = 30_000
/** Lines opened from another computer that can be read back; the oldest drop off. */
const KEEP = 200

export interface PeerOpenRequest {
  prompt: string
  /** Agent id or name on that computer (`claude`, `codex`, …); its default when missing. */
  agent?: string
  /** Project name or folder on that computer, or `general`; General when missing. */
  project?: string
  /** Call sign for the new line. */
  name?: string
  model?: string
  effort?: string
  /** Inbox ids on that computer, of files sent just before. */
  files?: string[]
  /** The sending computer's name ("desktop"). */
  from: string
  /** The sending line's call sign, when an agent asked. */
  by?: string
}

const AGENT = /^[\w.+-]{1,60}$/
const CALL_SIGN = /^@?[a-z0-9][a-z0-9-]{0,23}$/i
const CHOICE = /^[\w.:/+-]{1,80}$/
const INBOX_ID = /^[0-9a-f]{6,32}$/

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** What a `/peer/open` body must say; an error message when it doesn't. */
export function checkPeerOpen(b: unknown): PeerOpenRequest | string {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'Send a JSON object.'
  const o = b as Record<string, unknown>
  const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : ''
  if (!prompt) return 'Say what the new line should do (prompt).'
  if (prompt.length > PEER_PROMPT_MAX) return `The prompt is over ${PEER_PROMPT_MAX.toLocaleString('en-US')} characters. Send the details as a file instead.`
  const agent = str(o.agent)
  if (agent && !AGENT.test(agent)) return 'That agent name has characters an agent id never has.'
  const project = str(o.project)?.slice(0, 400)
  const name = str(o.name)
  if (name && !CALL_SIGN.test(name)) return 'A call sign is up to 24 letters, digits and dashes.'
  const model = str(o.model)
  if (model && !CHOICE.test(model)) return 'That model name has characters a model never has.'
  const effort = str(o.effort)
  if (effort && !/^[a-z]{2,10}$/i.test(effort)) return 'Effort is a word such as low, high or max.'
  let files: string[] | undefined
  if (o.files !== undefined) {
    if (!Array.isArray(o.files) || !o.files.every((f) => typeof f === 'string' && INBOX_ID.test(f))) return 'Files are named by their Inbox ids.'
    if (o.files.length > PEER_FILES_MAX) return `Up to ${PEER_FILES_MAX} files go with one line. Zip the rest.`
    files = [...new Set(o.files as string[])]
  }
  const from = str(o.from)?.slice(0, 60) ?? 'another computer'
  const by = str(o.by)
  return {
    prompt,
    from,
    ...(agent ? { agent } : {}),
    ...(project ? { project } : {}),
    ...(name ? { name: name.replace(/^@/, '').toLowerCase() } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort: effort.toLowerCase() } : {}),
    ...(files?.length ? { files } : {}),
    ...(by && CALL_SIGN.test(by) ? { by: by.replace(/^@/, '').toLowerCase() } : {})
  }
}

/**
 * What the new line is told: who it's from, the task, and where the files are on this computer.
 * Paths are the receiver's own (`drops.path`), never anything the sender wrote.
 */
export function peerPrompt(r: Pick<PeerOpenRequest, 'prompt' | 'from' | 'by'>, files: { name: string; path: string }[] = []): string {
  const who = r.by ? `@${r.by} on ${r.from}` : r.from
  const head = `From ${who} (another of the user’s computers), through Switchboard:`
  const list = files.length ? `\n\nFiles sent with it, now in this computer’s Switchboard Inbox:\n${files.map((f) => `- ${f.name}: ${f.path}`).join('\n')}` : ''
  return `${head}\n\n${r.prompt}${list}`
}

export interface PeerLineRecord {
  id: string
  /** The Tailscale account that opened it: only that account reads it back. */
  login: string
  from: string
  at: number
}

/** Lines opened from another computer, so `/peer/lines/<id>` reads only those. */
export class PeerLines {
  private list: PeerLineRecord[] = []

  note(r: PeerLineRecord): void {
    this.list = [...this.list.filter((x) => x.id !== r.id), r].slice(-KEEP)
  }

  /** The line, when this account opened it from another computer. */
  get(id: string, login: string): PeerLineRecord | undefined {
    return this.list.find((x) => x.id === id && x.login.toLowerCase() === login.toLowerCase())
  }
}

export interface PeerOpened {
  id: string
  name: string
  agent: string
  where: string
}

export interface PeerScreen {
  id: string
  name: string
  state: string
  lines: string[]
}

export class PeerError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

interface CallOptions {
  fetch?: typeof fetch
  signal?: AbortSignal
  ms?: number
}

const url = (base: string, p: string): string => new URL(p, base.endsWith('/') ? base : `${base}/`).toString()

async function call<T>(base: string, p: string, init: RequestInit, o: CallOptions, what: string): Promise<T> {
  const f = o.fetch ?? fetch
  const timeout = AbortSignal.timeout(o.ms ?? PEER_OPEN_MS)
  let r: Response
  try {
    r = await f(url(base, p), { ...init, redirect: 'error', signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout })
  } catch (e) {
    if (o.signal?.aborted) throw new PeerError('Cancelled.', 0)
    throw new PeerError(timeout.aborted ? `${what} didn’t answer in ${Math.round((o.ms ?? PEER_OPEN_MS) / 1000)} s.` : `Couldn’t reach ${what}: ${(e as Error).message}`, 0)
  }
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok) {
    const told = typeof j.error === 'string' ? j.error.slice(0, 400) : undefined
    // An older Switchboard has no such address.
    if (!told && (r.status === 404 || r.status === 405)) throw new PeerError(`${what} runs a Switchboard too old to start lines from here. Update it there.`, r.status)
    throw new PeerError(told ?? `${what} said no (${r.status}).`, r.status)
  }
  return j as T
}

/** Ask another computer's Switchboard to start a line. */
export function openOnPeer(base: string, req: PeerOpenRequest, o: CallOptions & { machine: string }): Promise<PeerOpened> {
  return call<PeerOpened>(base, 'peer/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) }, o, o.machine)
}

/** The screen of a line this computer opened on another one. */
export function readPeerLine(base: string, id: string, lines: number, o: CallOptions & { machine: string }): Promise<PeerScreen> {
  if (!/^[\w-]{1,40}$/.test(id)) return Promise.reject(new PeerError('That isn’t a line id.', 400))
  const n = Math.min(5000, Math.max(1, Math.round(lines) || 60))
  return call<PeerScreen>(base, `peer/lines/${encodeURIComponent(id)}?n=${n}`, { method: 'GET' }, { ...o, ms: o.ms ?? 15_000 }, o.machine)
}
