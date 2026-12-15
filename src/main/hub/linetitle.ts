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
  return quietTopic(m ? (m[2] ?? '').trim() : title)
}

/**
 * A topic without what says nothing about the line: the prefix Switchboard puts in front of a message one line
 * sends another ("Message from @claude, another agent (not the user; …):", and its Question/Answer forms), and
 * "[Image #1]" placeholders a pasted picture leaves at the start of a prompt. Only those exact forms: a real
 * title that starts the same way stays. Empty only when there was nothing else (the prefix cut off by the
 * title's length, or only pictures). The same is in resources/cli/sb.mjs.
 */
export function quietTopic(t: string): string {
  const relay = /^\s*(?:Message|Question|Answer) from (?:@[\w.-]+, another agent|[\w.-]+, an agent outside Switchboard|an agent outside Switchboard) \((?:not the user|information)[^)]*\)(?: \[#\w+\])?(?:, to your question #\w+)?:\s*/
  const cut = /^\s*(?:Message|Question|Answer) from (?:@[\w.-]+, another|[\w.-]+, an agent outside|an agent outside Switchboard)\b[^:]*…$/.test(t)
  if (cut) return ''
  let q = t.replace(relay, '')
  const pics = /^\s*\[Image #\d+\]/.test(q)
  q = q.replace(/^\s*(?:\[Image #\d+\]\s*)+/, '')
  // The last picture, cut off by the title's length.
  if (pics) q = q.replace(/^\[(?:I(?:m(?:a(?:g(?:e)?)?)?)?)?\s*#?\d*…$/, '')
  q = q.trim()
  return q || (pics || relay.test(t) ? '' : t)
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
