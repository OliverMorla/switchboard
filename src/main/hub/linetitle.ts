import fs from 'node:fs'
import path from 'node:path'

/**
 * Claude Code names its Remote Control sessions after the computer and your first prompt, so on a
 * phone they all look alike. Lines name theirs "[main] - project: topic" instead ("[sub]" when
 * another line opened it), through a hook that sets the session's title (`sb title-hook`).
 */

const TAGGED = /\[(?:main|sub)\] - ([^:]*)(?::\s*(.+))?$/

/** A title without that prefix, for the sidebar and past chats; '' when there's nothing but the prefix. */
export function plainTitle(title: string): string {
  const m = TAGGED.exec(title)
  return m ? (m[2] ?? '').trim() : title
}

export interface LineTitle {
  role: 'main' | 'sub'
  /** Project or folder. */
  place: string
  /** The name you gave the line; without one, the session's topic is used. */
  title?: string
}

export const titleFile = (dir: string, sessionId: string): string => path.join(dir, `${sessionId}.title.json`)

export function writeTitle(file: string, t: LineTitle): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  // A colon separates the place from the topic.
  fs.writeFileSync(file, JSON.stringify({ ...t, place: t.place.replace(/[:\s]+/g, ' ').trim().slice(0, 40) || 'General' }), { mode: 0o600 })
}
