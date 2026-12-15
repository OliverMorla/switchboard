import { useEffect, useState } from 'react'
import { Play } from 'lucide-react'
import { canSpeak, hush, readAloud, setVoicePrefs, voicePrefs, voices } from '@/lib/voice'

const SPEEDS: [number, string][] = [[0.85, 'Slow'], [1, 'Normal'], [1.2, 'Fast'], [1.45, 'Faster']]

/** How this device sounds when it reads replies out. Kept on the device: each has its own voices. */
export function VoiceOptions() {
  const [p, setP] = useState(voicePrefs)
  const [list, setList] = useState(voices)
  const change = (x: Partial<typeof p>): void => {
    setVoicePrefs(x)
    setP(voicePrefs())
  }
  useEffect(() => {
    if (!canSpeak) return
    // Browsers load their voices late.
    const got = (): void => setList(voices())
    speechSynthesis.addEventListener?.('voiceschanged', got)
    return () => speechSynthesis.removeEventListener?.('voiceschanged', got)
  }, [])
  useEffect(() => hush, [])
  if (!canSpeak) return <p className="text-fog">This browser can’t read text aloud.</p>
  return (
    <div className="flex flex-col gap-5 text-[1rem]">
      <div>
        <label htmlFor="voice-pick" className="mb-2 block text-[0.875rem] text-smoke">
          Voice
        </label>
        <div className="flex gap-2">
          <select id="voice-pick" className="h-12 min-w-0 flex-1 rounded-[14px] bg-raise-2 px-3.5 text-chalk" value={list.some((v) => v.voiceURI === p.uri) ? p.uri : ''} onChange={(e) => change({ uri: e.target.value })}>
            <option value="">Best on this device</option>
            {list.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name}
              </option>
            ))}
          </select>
          <button className="grid size-12 flex-none place-items-center rounded-[14px] bg-raise-2 text-chalk" aria-label="Try this voice" onClick={() => void readAloud('The tests pass. I changed two files.')}>
            <Play size={18} fill="currentColor" />
          </button>
        </div>
      </div>
      <div>
        <div className="mb-2 text-[0.875rem] text-smoke" id="voice-speed">
          Speed
        </div>
        <div role="radiogroup" aria-labelledby="voice-speed" className="grid grid-cols-4 gap-1 rounded-[14px] bg-raise-2 p-1">
          {SPEEDS.map(([rate, label]) => (
            <button key={rate} role="radio" aria-checked={p.rate === rate} className={`min-h-11 rounded-[10px] text-[0.9375rem] font-medium ${p.rate === rate ? 'bg-flame text-on-flame' : 'text-fog'}`} onClick={() => change({ rate })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <button role="switch" aria-checked={p.brief} className="flex min-h-[52px] w-full items-center gap-4 text-left" onClick={() => change({ brief: !p.brief })}>
        <span className="flex-1">
          Short answers
          <span className="block text-[0.875rem] text-smoke">Asks the agent to keep it to a few sentences</span>
        </span>
        <span className={`relative h-[30px] w-[50px] flex-none rounded-full transition-colors ${p.brief ? 'bg-flame' : 'bg-rail-2'}`} aria-hidden>
          <span className={`absolute top-[3px] left-[3px] size-6 rounded-full transition-transform duration-200 ${p.brief ? 'translate-x-5 bg-on-flame' : 'bg-white'}`} />
        </span>
      </button>
    </div>
  )
}
