/**
 * OpenCode's database, in either layout.
 *
 * OpenCode 1 kept `session`, `message` and `part`: a message's role is inside its JSON, and everything
 * said (what you typed included) is a part. OpenCode 2 keeps `session_v2`, `session_message` and
 * `session_part` (the old tables are gone): a message's role is its `type`, what you typed is in the
 * message itself, and a tool part names its tool `name`, with its output in `state.content`.
 *
 * Both are read here as OpenCode 1 parts, so one parser serves both.
 */

type Db = { prepare(sql: string): { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown } }

export type OcLayout = 1 | 2

/** Which layout a database has; null when it's neither (not OpenCode's, or a layout not known yet). */
export function ocLayout(db: Db): OcLayout | null {
  const names = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session_v2', 'session')`).all() as { name: string }[]).map((r) => r.name))
  return names.has('session_v2') ? 2 : names.has('session') ? 1 : null
}

export interface OcSession {
  id: string
  directory: string
  title: string | null
  time_created: number
  time_updated: number
}

/** The newest `limit` top-level sessions that aren't archived, newest first. */
export function ocSessions(db: Db, limit: number): OcSession[] {
  const table = ocLayout(db) === 2 ? 'session_v2' : 'session'
  return db
    .prepare(`SELECT id, directory, title, time_created, time_updated FROM ${table} WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?`)
    .all(limit) as OcSession[]
}

/** What you typed in those sessions, oldest first. */
export function ocPrompts(db: Db, limit: number): { sid: string; text: string | null }[] {
  if (ocLayout(db) === 2)
    return db
      .prepare(
        `SELECT session_id AS sid, json_extract(data, '$.text') AS text FROM session_message
         WHERE type = 'user' AND session_id IN (SELECT id FROM session_v2 WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?)
         ORDER BY time_created, seq`
      )
      .all(limit) as { sid: string; text: string | null }[]
  return db
    .prepare(
      `SELECT p.session_id AS sid, json_extract(p.data, '$.text') AS text FROM part p JOIN message m ON m.id = p.message_id
       WHERE json_extract(m.data, '$.role') = 'user' AND json_extract(p.data, '$.type') = 'text' AND json_extract(p.data, '$.synthetic') IS NOT 1
       AND p.session_id IN (SELECT id FROM session WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?)
       ORDER BY p.time_created`
    )
    .all(limit) as { sid: string; text: string | null }[]
}

/** One part, as OpenCode 1 wrote it, with its message's role. */
export interface OcPart {
  data: Record<string, unknown>
  role: string
  at: number
}

const json = (s: unknown): Record<string, unknown> => {
  try {
    const v = typeof s === 'string' ? (JSON.parse(s) as unknown) : null
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** An OpenCode 2 part as OpenCode 1 wrote it: a tool's `name` is its `tool`, its output text is `output`. */
function v1Part(p: Record<string, unknown>): Record<string, unknown> {
  if (p.type !== 'tool') return p
  const st = (p.state && typeof p.state === 'object' ? p.state : {}) as Record<string, unknown>
  const content = Array.isArray(st.content) ? (st.content as { type?: unknown; text?: unknown }[]) : []
  const output = content.map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('')
  const err = st.error
  const error = typeof err === 'string' ? err : err && typeof err === 'object' ? String((err as { message?: unknown }).message ?? '') : ''
  return { ...p, tool: p.tool ?? p.name, state: { ...st, ...(output ? { output } : {}), ...(error ? { error } : {}) } }
}

/** A failed reply's message (a usage limit, a model that isn't available), or ''. */
function errorText(m: Record<string, unknown>): string {
  const e = m.error
  if (typeof e === 'string') return e
  return e && typeof e === 'object' ? String((e as { message?: unknown }).message ?? '').trim() : ''
}

/** Everything a session said, in order. */
export function ocParts(db: Db, sessionId: string): OcPart[] {
  if (ocLayout(db) !== 2) {
    const rows = db
      .prepare(
        `SELECT p.data AS data, json_extract(m.data, '$.role') AS role, p.time_created AS at FROM part p JOIN message m ON m.id = p.message_id
         WHERE p.session_id = ? ORDER BY p.time_created, p.id`
      )
      .all(sessionId) as { data: string; role: string; at: number }[]
    return rows.map((r) => ({ data: json(r.data), role: r.role, at: r.at }))
  }
  const rows = db
    .prepare(
      `SELECT m.id AS mid, m.type AS type, m.data AS mdata, m.time_created AS mat, p.data AS pdata, p.time_created AS pat
       FROM session_message m LEFT JOIN session_part p ON p.message_id = m.id
       WHERE m.session_id = ? AND m.type IN ('user', 'assistant', 'compaction')
       ORDER BY m.seq, p.ordinal`
    )
    .all(sessionId) as { mid: string; type: string; mdata: string; mat: number; pdata: string | null; pat: number | null }[]
  const out: OcPart[] = []
  // A failed reply says why after what it managed to say.
  let failed: OcPart | undefined
  let last = ''
  for (const r of rows) {
    if (r.mid !== last) {
      if (failed) out.push(failed)
      failed = undefined
      last = r.mid
      const m = json(r.mdata)
      if (r.type === 'user') out.push({ data: { type: 'text', text: typeof m.text === 'string' ? m.text : '' }, role: 'user', at: r.mat })
      else if (r.type === 'compaction') {
        if (m.status !== 'failed') out.push({ data: { type: 'compaction' }, role: 'assistant', at: r.mat })
      } else {
        const e = errorText(m)
        if (e) failed = { data: { type: 'error', text: e }, role: 'assistant', at: r.mat }
      }
    }
    if (r.type === 'assistant' && r.pdata) out.push({ data: v1Part(json(r.pdata)), role: 'assistant', at: r.pat ?? r.mat })
  }
  if (failed) out.push(failed)
  return out
}

/** What OpenCode recorded as the cost of replies since `since` (Unix ms). */
export function ocCost(db: Db, since: number): number {
  const sql =
    ocLayout(db) === 2
      ? `SELECT SUM(json_extract(data, '$.cost')) AS usd FROM session_message WHERE type = 'assistant' AND time_created >= ?`
      : `SELECT SUM(json_extract(data, '$.cost')) AS usd FROM message WHERE time_created >= ? AND json_extract(data, '$.role') = 'assistant'`
  return Number((db.prepare(sql).get(since) as { usd: number | null } | undefined)?.usd) || 0
}

/** Up to 400 things said (by you or the agent) that contain `needle` (lower case). */
export function ocSearch(db: Db, needle: string): { sid: string; text: string }[] {
  if (ocLayout(db) === 2)
    return db
      .prepare(
        `SELECT session_id AS sid, json_extract(data, '$.text') AS text FROM session_message WHERE type = 'user' AND instr(lower(json_extract(data, '$.text')), ?1) > 0
         UNION ALL
         SELECT session_id AS sid, json_extract(data, '$.text') AS text FROM session_part WHERE type = 'text' AND instr(lower(json_extract(data, '$.text')), ?1) > 0
         LIMIT 400`
      )
      .all(needle) as { sid: string; text: string }[]
  return db
    .prepare(`SELECT session_id AS sid, json_extract(data, '$.text') AS text FROM part WHERE json_extract(data, '$.type') = 'text' AND instr(lower(json_extract(data, '$.text')), ?) > 0 LIMIT 400`)
    .all(needle) as { sid: string; text: string }[]
}
