/** Words Switchboard adds to a message from the chat view, and takes off again when showing it. */

/** Asks for an answer that works read aloud, after something you said in voice mode. */
export const VOICE_NOTE = '(Spoken aloud, and your answer will be read out: reply in a few short, plain sentences without code or tables.)'

export const isImageName = (name: string): boolean => /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(name)

/** `@"…"` when the path has spaces; Claude Code, Gemini and OpenCode attach what follows an @. */
const mention = (p: string): string => (/\s/.test(p) ? `@"${p}"` : `@${p}`)

/** A message as it's typed into the agent: the text, the files with it, and the voice note. */
export function composeMessage(text: string, files: string[], o: { at?: boolean; brief?: boolean } = {}): string {
  const parts = [text.trim()]
  if (files.length) parts.push(`Attached:\n${files.map((f) => `- ${o.at ? mention(f) : f}`).join('\n')}`)
  if (o.brief) parts.push(VOICE_NOTE)
  return parts.filter(Boolean).join('\n\n')
}

/** The same message taken apart: what you wrote, the paths with it, and whether you said it. */
export function splitMessage(raw: string): { text: string; paths: string[]; voice: boolean } {
  let text = raw.trim()
  const voice = text.endsWith(VOICE_NOTE)
  if (voice) text = text.slice(0, -VOICE_NOTE.length).trim()
  const m = /(?:^|\n)Attached:\n((?:- [^\n]+(?:\n|$))+)$/.exec(text)
  if (!m) return { text, paths: [], voice }
  const paths = m[1]!
    .trim()
    .split('\n')
    .map((l) => l.slice(2).trim().replace(/^@/, '').replace(/^"(.*)"$/, '$1'))
  return { text: text.slice(0, m.index).trim(), paths, voice }
}
