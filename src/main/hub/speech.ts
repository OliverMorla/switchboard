import type { VoiceInfo } from '../../shared/protocol'

/**
 * Speech to text for voice mode, through a server that speaks OpenAI's audio API: OpenAI itself with
 * a key, or one you run (a Whisper server) on your own machine. Only needed where the phone can't do
 * it itself: an iPhone's Home Screen app has no speech recognition. The key stays on this computer.
 */
export interface SpeechStored {
  url: string
  key?: string
  model: string
}

const OPENAI = 'https://api.openai.com/v1'

export const defaultSpeech = (): SpeechStored => ({ url: OPENAI, model: 'gpt-transcribe' })

export const speechReady = (s: SpeechStored): boolean => !!s.key || s.url !== OPENAI

export const speechInfo = (s: SpeechStored): VoiceInfo => ({ url: s.url, hasKey: !!s.key, ready: speechReady(s), model: s.model })

/** A base URL ending in /v1 (or whatever was given), or null when it isn't one. */
export function cleanSpeechUrl(raw: string): string | null {
  const t = raw.trim().replace(/\/+$/, '')
  if (!t) return OPENAI
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `http://${t}`)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null
    return `${u.origin}${u.pathname === '/' ? '/v1' : u.pathname}`
  } catch {
    return null
  }
}

/** Biggest recording taken: many minutes of speech. */
export const MAX_AUDIO = 20 * 1024 * 1024

type Fetch = typeof fetch

async function explain(r: Response): Promise<string> {
  const body = await r.text().catch(() => '')
  let said = ''
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string }
    said = typeof j.error === 'string' ? j.error : (j.error?.message ?? '')
  } catch {
    /* not JSON */
  }
  if (r.status === 401) return 'The speech server didn’t accept the key. Check it in Settings → Voice.'
  if (r.status === 429) return 'The speech server says you’re out of credit or sending too fast.'
  return `The speech server answered ${r.status}${said ? `: ${said.slice(0, 160)}` : '.'}`
}

const unreachable = (s: SpeechStored): Error => new Error(`Couldn’t reach the speech server at ${new URL(s.url).host}.`)

/** What was said in a recording. */
export async function transcribe(s: SpeechStored, audio: Buffer, type: string, go: Fetch = fetch): Promise<string> {
  // The server tells the format from the file name.
  const ext = /mp4|m4a|aac/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : /wav/.test(type) ? 'wav' : /mpeg/.test(type) ? 'mp3' : 'webm'
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio)], { type }), `speech.${ext}`)
  form.append('model', s.model)
  form.append('response_format', 'json')
  const r = await go(`${s.url}/audio/transcriptions`, { method: 'POST', headers: s.key ? { Authorization: `Bearer ${s.key}` } : {}, body: form, signal: AbortSignal.timeout(45_000) }).catch(() => {
    throw unreachable(s)
  })
  if (!r.ok) throw new Error(await explain(r))
  const j = (await r.json().catch(() => ({}))) as { text?: unknown }
  return typeof j.text === 'string' ? j.text.trim() : ''
}
