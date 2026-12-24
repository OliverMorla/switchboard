import { useState } from 'react'
import { LockOpen, Power, RotateCw } from 'lucide-react'
import type { MachineInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { toast } from '@/lib/store'
import { Tip } from './ui/tooltip'

/**
 * "Restart…", then a confirmation that says how many lines are running. Without `remote` it
 * restarts the computer this hub runs on; with it, a paired machine (through this hub).
 */
export function RestartComputer({ name, live, remote, compact, fileVault }: { name: string; live: number; remote?: { url: string; token: string }; compact?: boolean; fileVault?: boolean }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  /** What the other machine said when it wants its PIN. */
  const [wantsPin, setWantsPin] = useState<string | null>(null)
  const [pin, setPin] = useState('')
  /** A Mac with FileVault: come back signed in (fdesetup authrestart), with its password. */
  const [signedIn, setSignedIn] = useState(true)
  const [password, setPassword] = useState('')
  const auth = !!fileVault && signedIn

  const go = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'restartComputer', rid, ...(remote ? { url: remote.url, token: remote.token } : {}), ...(pin ? { pin } : {}), ...(auth && password ? { authPassword: password } : {}) }))
    setBusy(false)
    setPin('')
    setPassword('')
    if (r?.needsPin) return setWantsPin(r.message ?? 'It needs your PIN.')
    setWantsPin(null)
    setAsking(false)
    if (r?.message) toast(r.message)
  }

  if (!asking)
    return (
      <button className={compact ? 'flex h-8 w-full items-center gap-2 px-3 text-meta text-smoke hover:text-chalk' : 'btn'} onClick={() => setAsking(true)}>
        <RotateCw size={13} aria-hidden /> Restart {compact ? `${name}…` : 'this computer…'}
      </button>
    )
  return (
    <div role="alertdialog" aria-label={`Restart ${name}?`} className={`rounded-[11px] bg-raise px-3 py-3 shadow-[inset_0_0_0_1px_var(--color-rail-2)] ${compact ? 'mx-1 my-1' : 'mt-2'}`}>
      <p className="text-ui text-chalk">Restart {name}?</p>
      <p className="mt-1 text-meta leading-relaxed text-fog">
        {live ? `${live} line${live === 1 ? ' is' : 's are'} running. ` : 'No lines are running. '}
        {live ? 'They stop now and pick up again when it’s back, if “Pick lines up after a crash or reboot” is on there. ' : ''}
        Unsaved work in other apps there may be lost.
      </p>
      {fileVault && (
        <div className="mt-3 grid gap-2">
          <label className="flex items-start gap-2.5 text-meta leading-relaxed text-fog">
            <input type="checkbox" className="mt-0.5" checked={signedIn} onChange={(e) => setSignedIn(e.target.checked)} />
            <span>Come back signed in. Otherwise FileVault stops the Mac at its unlock screen, where Tailscale and Switchboard can’t start.</span>
          </label>
          {signedIn && (
            <label className="grid gap-1 text-meta text-fog">
              {name}’s password (for this restart only, not kept)
              <input type="password" autoComplete="off" className="field w-full" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && password && void go()} />
            </label>
          )}
        </div>
      )}
      {wantsPin && <OtherPin said={wantsPin} value={pin} onChange={setPin} onEnter={() => void go()} />}
      <div className="mt-3 flex justify-end gap-2">
        <button
          className="btn btn-ghost !h-8"
          autoFocus
          onClick={() => {
            setAsking(false)
            setWantsPin(null)
            setPin('')
            setPassword('')
          }}
        >
          Cancel
        </button>
        <button className="btn btn-danger !h-8" disabled={busy || (!!wantsPin && pin.length < 4) || (auth && !password)} onClick={() => void go()}>
          {busy ? 'Restarting…' : 'Restart'}
        </button>
      </div>
    </div>
  )
}

/** The PIN of your profile on another machine, asked for when it has one. */
export function OtherPin({ said, value, onChange, onEnter }: { said: string; value: string; onChange: (v: string) => void; onEnter: () => void }) {
  return (
    <label className="mt-3 block">
      <span role="status" className="mb-1.5 block text-ui text-fog">
        {said}
      </span>
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        maxLength={8}
        className="field w-full"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => e.key === 'Enter' && value.length >= 4 && onEnter()}
      />
    </label>
  )
}

/** Under a sleeping machine in Machines: "Wake", or why it can't be woken from here. */
export function WakeMachine({ m }: { m: MachineInfo }) {
  const [busy, setBusy] = useState(false)
  if (!m.wake) return null
  if (!m.wake.via) return <p className="px-3 pb-2 text-meta leading-relaxed text-smoke">{m.wake.why}</p>
  const wake = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'wake', rid, name: m.name }))
    setBusy(false)
    if (r?.message) toast(r.message)
  }
  return (
    <Tip label={`Sends a Wake-on-LAN packet from ${m.wake.via}`}>
      <button className="flex h-8 w-full items-center gap-2 px-3 text-meta text-smoke hover:text-chalk" disabled={busy} onClick={() => void wake()}>
        <Power size={13} aria-hidden /> {busy ? 'Waking…' : `Wake ${m.name}`}
      </button>
    </Tip>
  )
}

/**
 * Under a Mac in Machines that may be sitting at its FileVault unlock screen after a restart
 * (macOS 26+): type its password here and a computer on its home network types it into the Mac
 * over ssh. The password goes once and is kept nowhere.
 */
export function UnlockMachine({ m }: { m: MachineInfo }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [password, setPassword] = useState('')
  if (!m.unlock) return null
  if (!m.unlock.via) return <p className="px-3 pb-2 text-meta leading-relaxed text-smoke">{m.unlock.why}</p>
  const go = async (): Promise<void> => {
    if (!password || busy) return
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'unlockMachine', rid, name: m.name, password }))
    setPassword('')
    setBusy(false)
    if (r?.message) {
      toast(r.message)
      setOpen(false)
    }
  }
  if (!open)
    return (
      <Tip label={`Restarted? ${m.unlock.via} can type its FileVault password in over your home network`}>
        <button className="flex h-8 w-full items-center gap-2 px-3 text-meta text-smoke hover:text-chalk" onClick={() => setOpen(true)}>
          <LockOpen size={13} aria-hidden /> Unlock {m.name} after a restart…
        </button>
      </Tip>
    )
  return (
    <form
      className="mx-1 my-1 rounded-[11px] bg-raise px-3 py-3 shadow-[inset_0_0_0_1px_var(--color-rail-2)]"
      aria-label={`Unlock ${m.name}`}
      onSubmit={(e) => {
        e.preventDefault()
        void go()
      }}
    >
      <p className="text-ui text-chalk">Unlock {m.name}?</p>
      <p className="mt-1 text-meta leading-relaxed text-fog">
        If it restarted, its disk waits for the password before anything starts. {m.unlock.via === 'this computer' ? 'This computer' : m.unlock.via} types it in over your home network, once, and keeps it nowhere. {m.name} then stops at its login window.
      </p>
      <label className="mt-3 grid gap-1 text-meta text-fog">
        {m.name}’s password
        <input type="password" autoComplete="off" autoFocus className="field w-full" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          className="btn btn-ghost !h-8"
          onClick={() => {
            setOpen(false)
            setPassword('')
          }}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-primary !h-8" disabled={busy || !password}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </div>
    </form>
  )
}
