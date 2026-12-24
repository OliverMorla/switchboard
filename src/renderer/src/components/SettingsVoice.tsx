import { useState } from 'react'
import { hub } from '@/lib/client'
import { toast, useStore } from '@/lib/store'
import { earKind } from '@/lib/voice'
import { MicPicker } from './MicPicker'
import { VoiceOptions } from './phone/VoiceOptions'
import { Section } from './ui'
import { WakeSettings } from './Wake'

/** Settings → Voice: how replies sound here, and the server that turns recordings into text. */
export function VoiceTab() {
  const v = useStore((s) => s.hub?.options.voice)
  const admin = useStore((s) => !!s.me?.admin)
  const [url, setUrl] = useState(v?.url ?? '')
  const [model, setModel] = useState(v?.model ?? '')
  const [key, setKey] = useState('')
  const ear = earKind()
  if (!v) return null
  const moved = url.trim() !== v.url
  const changed = moved || model.trim() !== v.model || !!key
  const save = (): void => {
    hub.setOptions({ voice: { ...(moved && { url: url.trim() }), ...(model.trim() !== v.model && { model: model.trim() }), ...(key && { key: key.trim() }) } })
    setKey('')
    toast('Saved')
  }
  return (
    <>
      <Section title="Microphone" hint="For dictation and voice mode on this device.">
        <div className="max-w-[420px]">
          <MicPicker />
        </div>
      </Section>
      <WakeSettings />
      <Section title="Reading aloud" hint="How voice mode and “Read aloud” sound on this device, using its own voices.">
        <div className="max-w-[420px]">
          <VoiceOptions />
        </div>
      </Section>
      <Section
        title="Speech to text"
        hint={
          !window.isSecureContext
            ? 'The microphone needs HTTPS: turn it on in Devices.'
            : ear === 'browser'
              ? 'This browser does it by itself. The server below is for devices that can’t, like Switchboard on an iPhone’s Home Screen.'
              : ear === 'record'
                ? 'This device records, and the server below writes it down.'
                : 'This device needs the server below. Any OpenAI-compatible one works, including your own.'
        }
      >
        {admin ? (
          <form
            className="flex max-w-[420px] flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (changed) save()
            }}
          >
            <Field id="voice-url" label="Server" value={url} onChange={setUrl} placeholder="https://api.openai.com/v1" />
            <Field id="voice-key" label="API key" type="password" value={key} onChange={setKey} placeholder={v.hasKey && !moved ? 'Saved. Type to replace it' : 'Not needed for your own server'} />
            <Field id="voice-model" label="Model" value={model} onChange={setModel} placeholder="gpt-transcribe" />
            <p className="text-body leading-relaxed text-smoke">Recordings go from this computer to that server, which may charge for them. The key stays on this computer.</p>
            <div className="flex flex-wrap items-center gap-3">
              <button className="btn btn-primary !h-11 !px-5 !text-body" disabled={!changed}>
                Save
              </button>
              {v.hasKey && (
                <button type="button" className="btn !h-11 !px-5 !text-body" onClick={() => hub.setOptions({ voice: { key: '' } })}>
                  Remove key
                </button>
              )}
            </div>
          </form>
        ) : (
          <p className="mt-3 text-body text-fog">{v.ready ? 'A server is set up.' : 'No server is set up. Ask whoever manages this computer.'}</p>
        )}
      </Section>
    </>
  )
}

function Field({ id, label, value, onChange, ...rest }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string }) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-body text-smoke">
        {label}
      </label>
      <input id={id} className="field !h-11 !text-body" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
    </div>
  )
}
