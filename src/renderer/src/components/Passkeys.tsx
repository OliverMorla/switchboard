import { useEffect, useRef, useState } from 'react'
import { Fingerprint, KeyRound, ScanFace } from 'lucide-react'
import type { PasskeyOptions, PersonInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { capital, createCredential, getAssertion, hasPlatformAuthenticator, passkeyBlockedHere, passkeyErrorText, thisPasskeyName } from '@/lib/passkey'
import { ago, isDesktop } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'

/** The hub keeps a challenge for two minutes; ask for a new one well before that. */
const FRESH_MS = 90_000

function PasskeyIcon({ name, size = 18 }: { name: string; size?: number }) {
  if (name === 'Face ID') return <ScanFace size={size} aria-hidden />
  if (name === 'Touch ID' || name === 'Windows Hello') return <Fingerprint size={size} aria-hidden />
  return <KeyRound size={size} aria-hidden />
}

/** Whether this device can use a platform passkey here, and why not. */
function usePasskeyHere(): { name: string; blocked: string | null; ready: boolean } {
  const rp = useStore((s) => s.hub?.passkeyRp)
  const blocked = passkeyBlockedHere(rp, isDesktop)
  const [device, setDevice] = useState<boolean | null>(null)
  useEffect(() => {
    if (!blocked) void hasPlatformAuthenticator().then(setDevice)
  }, [blocked])
  const name = thisPasskeyName()
  if (blocked) return { name, blocked, ready: false }
  if (device === false) return { name, blocked: 'This device has no Face ID, Touch ID or screen lock that passkeys can use. Use your PIN.', ready: false }
  return { name, blocked: null, ready: device === true }
}

/**
 * "Use Face ID" on the PIN screen, for a profile with passkeys. The challenge is fetched as soon
 * as the screen opens, so the tap itself can open Face ID (Safari allows nothing else).
 */
export function PasskeySignIn({ person, onError }: { person: PersonInfo; onError: (text: string | null) => void }) {
  const { name, blocked, ready } = usePasskeyHere()
  const offer = useStore((s) => (s.passkeyOffer?.personId === person.id ? s.passkeyOffer : null))
  const open = useStore((s) => s.conn === 'open')
  const [busy, setBusy] = useState(false)
  const busyNow = useRef(false)
  const has = person.passkeys > 0
  const ask = useRef(() => hub.passkeyChallenge(person.id))
  const live = has && ready && open

  // No challenge (first time, after a reconnect, after one was used or refused): ask for one,
  // but never while Face ID is open, or the hub would replace the one being signed.
  useEffect(() => {
    if (live && !busy && !offer) ask.current()
  }, [live, busy, offer])
  // Keep it fresh while the screen waits, again not while Face ID is open.
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => !busyNow.current && ask.current(), FRESH_MS)
    return () => clearInterval(t)
  }, [live])

  if (!has) return null
  if (blocked) return <p className="mt-4 max-w-[300px] text-center text-[13px] leading-snug text-fog">{blocked}</p>
  if (!ready || offer?.error) return null

  const fresh = !!offer?.options && Date.now() - offer.at < FRESH_MS + 20_000
  const go = async (): Promise<void> => {
    if (!fresh || !offer?.options) {
      onError(`${capital(name)} is getting ready. Try again in a moment.`)
      return void ask.current()
    }
    if (busyNow.current) return
    const options = offer.options
    busyNow.current = true
    setBusy(true)
    onError(null)
    try {
      const answer = await getAssertion(options)
      useStore.setState({ passkeyOffer: null })
      hub.signInPasskey(person.id, answer)
    } catch (e) {
      // Nothing reached the hub: its challenge is still good, but a fresh one costs nothing.
      useStore.setState({ passkeyOffer: null })
      onError(passkeyErrorText(e, name))
    } finally {
      busyNow.current = false
      setBusy(false)
    }
  }

  return (
    <button className="btn btn-primary mt-6 !h-12 w-full !rounded-[14px] !text-[16px]" onClick={() => void go()} disabled={busy} aria-busy={busy}>
      <PasskeyIcon name={name} size={20} />
      {name === 'passkey' ? 'Use passkey' : `Use ${name}`}
    </button>
  )
}

/** Remove, with the PIN: a session Face ID opened mustn't be able to clear the way to the PIN. */
function RemoveKey({ id, device }: { id: string; device: string }) {
  const [asking, setAsking] = useState(false)
  const [pin, setPin] = useState('')
  const ok = /^\d{4,8}$/.test(pin)
  if (!asking)
    return (
      <button className="btn btn-ghost !h-11 flex-none" onClick={() => setAsking(true)} aria-label={`Remove the passkey on ${device}`}>
        Remove
      </button>
    )
  return (
    <form
      className="flex w-full items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ok) return
        hub.passkeyRemove(id, pin)
        setPin('')
        setAsking(false)
      }}
    >
      <input
        className="field mono !h-11 min-w-0 flex-1"
        type="password"
        inputMode="numeric"
        autoComplete="current-password"
        autoFocus
        aria-label={`Your PIN, to remove the passkey on ${device}`}
        placeholder="PIN"
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
        onKeyDown={(e) => e.key === 'Escape' && (setAsking(false), setPin(''))}
      />
      <button type="button" className="btn btn-ghost !h-11" onClick={() => (setAsking(false), setPin(''))}>
        Cancel
      </button>
      <button type="submit" className="btn !h-11" disabled={!ok}>
        Remove
      </button>
    </form>
  )
}

/** Settings → Profiles: the devices that open your profile with a passkey, and adding this one. */
export function MyPasskeys({ me }: { me: PersonInfo }) {
  const { name, blocked, ready } = usePasskeyHere()
  const list = me.passkeyList ?? []
  const [step, setStep] = useState<'idle' | 'pin' | 'confirm'>('idle')
  const [pin, setPin] = useState('')
  const [options, setOptions] = useState<PasskeyOptions | null>(null)
  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState('')
  const Name = capital(name)

  const reset = (): void => {
    setStep('idle')
    setPin('')
    setOptions(null)
  }
  const checkPin = async (): Promise<void> => {
    setBusy(true)
    setSay('')
    const r = await hub.passkeyStart(pin)
    setBusy(false)
    setPin('')
    if (!r) return
    if (r.error || !r.options) return setSay(r.error ?? 'That didn’t work. Try again.')
    setOptions(r.options)
    setStep('confirm')
    setSay(`PIN checked. Now confirm with ${name === 'passkey' ? 'this device' : name}.`)
  }
  const finish = async (): Promise<void> => {
    if (!options) return
    setBusy(true)
    setSay('')
    try {
      const cred = await createCredential(options)
      const r = await hub.passkeyAdd(cred)
      if (r?.error) {
        setSay(r.error)
        if (/took too long/.test(r.error)) setStep('pin')
        return
      }
      if (r) {
        toast(name === 'passkey' ? 'Passkey added for this device' : `${Name} is on for this device`)
        reset()
      }
    } catch (e) {
      setSay(passkeyErrorText(e, name, true))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <div className="text-[13.5px] font-medium text-chalk">Face ID and passkeys</div>
        <p className="mt-1 max-w-[520px] text-[12.5px] leading-relaxed text-fog">
          Open your profile with Face ID or Touch ID on your phone instead of typing the PIN. The PIN stays the way in if a device is lost.
        </p>
      </div>

      {list.length > 0 && (
        <ul className="overflow-hidden rounded-[11px] shadow-[inset_0_0_0_1px_var(--color-rail)]" aria-label="Devices with a passkey">
          {list.map((k, i) => (
            <li key={k.id} className={`flex min-h-[56px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 ${i ? 'border-t border-rail/70' : ''}`}>
              <KeyRound size={16} className="flex-none text-fog" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] text-chalk">{k.device}</div>
                <div className="text-[12px] text-fog">
                  Added {new Date(k.addedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                  {' · '}
                  {k.usedAt ? `last used ${ago(k.usedAt) === 'now' ? 'just now' : `${ago(k.usedAt)} ago`}` : 'not used yet'}
                  {k.synced && ' · also on your other devices'}
                </div>
              </div>
              <RemoveKey id={k.id} device={k.device} />
            </li>
          ))}
        </ul>
      )}
      {list.length > 0 && (
        <p className="max-w-[520px] text-[12.5px] leading-relaxed text-fog">
          Lost a phone? Remove its passkey here: that signs it out and stops its notifications. If it was also signed in with your PIN another way, change your PIN too. Reset pairing on the computer stops it connecting at all. Lines it started keep running after any of these: check your lines and stop any you didn’t start.
        </p>
      )}

      {!me.hasPin ? (
        <p className="text-[12.5px] text-fog">Set a PIN above first. It stays the way in if a device is lost.</p>
      ) : blocked ? (
        <p className="text-[12.5px] text-fog">{blocked}</p>
      ) : !ready ? null : step === 'idle' ? (
        <button className="btn !h-11" onClick={() => (setStep('pin'), setSay(''))}>
          <PasskeyIcon name={name} size={16} /> Add {name === 'passkey' ? 'a passkey' : name} on this device
        </button>
      ) : step === 'pin' ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (/^\d{4,8}$/.test(pin) && !busy) void checkPin()
          }}
        >
          <label htmlFor="passkey-pin" className="w-full text-[12.5px] font-medium text-fog">
            Your PIN, to confirm it’s you
          </label>
          <input
            id="passkey-pin"
            className="field mono !h-11 !w-[140px]"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
          />
          <button type="submit" className="btn btn-primary !h-11" disabled={!/^\d{4,8}$/.test(pin) || busy}>
            Continue
          </button>
          <button type="button" className="btn btn-ghost !h-11" onClick={reset}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-primary !h-11" onClick={() => void finish()} disabled={busy} aria-busy={busy}>
            <PasskeyIcon name={name} size={16} /> {name === 'passkey' ? 'Make the passkey' : `Use ${name} to finish`}
          </button>
          <button className="btn btn-ghost !h-11" onClick={reset}>
            Cancel
          </button>
        </div>
      )}
      <p className="min-h-5 text-[12.5px] text-chalk" role="status" aria-live="polite">
        {say}
      </p>
    </div>
  )
}
