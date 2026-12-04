import { useState } from 'react'
import { Power, RotateCw } from 'lucide-react'
import type { MachineInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { toast } from '@/lib/store'

/**
 * "Restart…", then a confirmation that says how many lines are running. Without `remote` it
 * restarts the computer this hub runs on; with it, a paired machine (through this hub).
 */
export function RestartComputer({ name, live, remote, compact }: { name: string; live: number; remote?: { url: string; token: string }; compact?: boolean }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)

  const go = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'restartComputer', rid, ...(remote ? { url: remote.url, token: remote.token } : {}) }))
    setBusy(false)
    setAsking(false)
    if (r?.message) toast(r.message)
  }

  if (!asking)
    return (
      <button className={compact ? 'flex h-8 w-full items-center gap-2 px-3 text-[12px] text-smoke hover:text-chalk' : 'btn'} onClick={() => setAsking(true)}>
        <RotateCw size={13} aria-hidden /> Restart {compact ? `${name}…` : 'this computer…'}
      </button>
    )
  return (
    <div role="alertdialog" aria-label={`Restart ${name}?`} className={`rounded-[11px] bg-raise px-3 py-3 shadow-[inset_0_0_0_1px_var(--color-rail-2)] ${compact ? 'mx-1 my-1' : 'mt-2'}`}>
      <p className="text-[13px] text-chalk">Restart {name}?</p>
      <p className="mt-1 text-[12px] leading-relaxed text-fog">
        {live ? `${live} line${live === 1 ? ' is' : 's are'} running. ` : 'No lines are running. '}
        {live ? 'They stop now and pick up again when it’s back, if “Pick lines up after a crash or reboot” is on there. ' : ''}
        Unsaved work in other apps there may be lost.
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button className="btn btn-ghost !h-8" autoFocus onClick={() => setAsking(false)}>
          Cancel
        </button>
        <button className="btn btn-danger !h-8" disabled={busy} onClick={() => void go()}>
          {busy ? 'Restarting…' : 'Restart'}
        </button>
      </div>
    </div>
  )
}

/** Under a sleeping machine in Machines: "Wake", or why it can't be woken from here. */
export function WakeMachine({ m }: { m: MachineInfo }) {
  const [busy, setBusy] = useState(false)
  if (!m.wake) return null
  if (!m.wake.via) return <p className="px-3 pb-2 text-[11.5px] leading-relaxed text-smoke">{m.wake.why}</p>
  const wake = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'wake', rid, name: m.name }))
    setBusy(false)
    if (r?.message) toast(r.message)
  }
  return (
    <button className="flex h-8 w-full items-center gap-2 px-3 text-[12px] text-smoke hover:text-chalk" disabled={busy} onClick={() => void wake()} title={`Sends a Wake-on-LAN packet from ${m.wake.via}`}>
      <Power size={13} aria-hidden /> {busy ? 'Waking…' : `Wake ${m.name}`}
    </button>
  )
}
