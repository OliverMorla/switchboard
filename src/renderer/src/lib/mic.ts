/** Which microphone this device listens with. Kept here, not on the computer: every device has its own. */
const KEY = 'sb.mic'

/** The picked microphone's id; '' follows whatever the system uses. */
export const micId = (): string => localStorage.getItem(KEY) ?? ''
export const setMic = (id: string): void => (id ? localStorage.setItem(KEY, id) : localStorage.removeItem(KEY))

const SOUND: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }

/** Open the picked microphone, or the system's when that one isn't plugged in any more. */
export async function openMic(id = micId()): Promise<MediaStream> {
  const get = (audio: MediaTrackConstraints): Promise<MediaStream> => navigator.mediaDevices.getUserMedia({ audio })
  if (!id) return get(SOUND)
  try {
    return await get({ ...SOUND, deviceId: { exact: id } })
  } catch (e) {
    const n = (e as DOMException).name
    if (n !== 'OverconstrainedError' && n !== 'NotFoundError') throw e
    return get(SOUND)
  }
}

export interface Mic {
  id: string
  name: string
}

/** The microphones here. Browsers give them names only after the microphone was allowed once. */
export async function listMics(): Promise<Mic[]> {
  const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? []
  // Windows lists the default one again under "default" and "communications".
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId)).map((d, i) => ({ id: d.deviceId, name: d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '') || `Microphone ${i + 1}` }))
}

/** Why a microphone couldn't be opened, and what fixes it. */
export function micProblem(e: unknown): string {
  const n = (e as DOMException)?.name
  if (n === 'NotAllowedError') return 'Switchboard isn’t allowed to use the microphone. Allow it in your browser or system settings.'
  if (n === 'NotFoundError') return 'No microphone was found.'
  if (n === 'NotReadableError') return 'Another app is holding this microphone, or it stopped working. Unplug it and plug it back in.'
  return `Couldn’t use the microphone (${n || 'unknown problem'}).`
}
