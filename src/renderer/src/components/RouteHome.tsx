import { useState } from 'react'
import { House, Network } from 'lucide-react'
import type { ExitState, HomeRoutesState } from '@shared/protocol'
import { hub } from '@/lib/client'
import { homeRoutesText, routeHomeText } from '@/lib/tailnet'
import { useStore } from '@/lib/store'
import { toast } from '@/lib/store'
import { Switch } from '@/components/ui'

/**
 * "Route through home": this computer's internet goes out through one of your machines at home (a
 * Tailscale exit node), for public Wi-Fi or home-only services while you travel. The local network
 * keeps working. Shown when there's an exit node to use.
 */
export function RouteHome({ exit, onChanged }: { exit: ExitState; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  if (exit.offers || (!exit.nodes.length && !exit.active)) return null
  const on = exit.routeHome || !!exit.active
  const text = routeHomeText(exit)
  const choices = exit.nodes.filter((n) => !/ios|android/i.test(n.os))
  const flip = async (v: boolean, prefer = exit.prefer): Promise<void> => {
    setBusy(true)
    const r = await hub.routeHome(v, prefer)
    setBusy(false)
    if (r?.message) toast(r.message, 'info')
    onChanged()
  }
  return (
    <div className="mx-3 mb-2 flex flex-col gap-1.5 rounded-[10px] bg-raise px-3 py-2.5">
      <div className="flex items-center gap-2">
        <House size={14} aria-hidden className={on ? 'text-chalk' : 'text-fog'} />
        <span id="route-home" className="flex-1 text-[0.8125rem] text-chalk">
          Route through home
        </span>
        <Switch on={on} disabled={busy} label="Route through home" onChange={(v) => void flip(v)} />
      </div>
      <p className={`text-[0.75rem] leading-snug ${text.bad ? 'text-danger' : 'text-fog'}`} role="status">
        {busy ? (on ? 'Stopping…' : 'Starting…') : text.text}
      </p>
      {choices.length > 1 && (
        <label className="flex items-center gap-2 text-[0.75rem] text-fog">
          Prefer
          <select className="field !h-7 min-w-0 flex-1 !py-0 text-[0.75rem]" value={exit.prefer ?? ''} disabled={busy} onChange={(e) => void (on ? flip(true, e.target.value || undefined) : hub.routeHome(false, e.target.value || undefined).then(onChanged))}>
            <option value="">Whichever is on</option>
            {choices.map((n) => (
              <option key={n.name} value={n.name}>
                {n.name}
                {n.online ? '' : ' (offline)'}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}

/**
 * Home-aware "Use Tailscale subnets": off while this computer is on your home network, on away.
 * Not shown on a computer that shares a network itself.
 */
export function HomeRoutes({ state, onChanged }: { state: HomeRoutesState; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const windows = useStore((s) => s.hub?.platform === 'win32')
  if (state.router || !state.subnets.length) return null
  const text = homeRoutesText(state, windows)
  const flip = async (v: boolean): Promise<void> => {
    setBusy(true)
    const r = await hub.homeRoutes(v)
    setBusy(false)
    if (r?.message) toast(r.message, 'info')
    onChanged()
  }
  return (
    <div className="mx-3 mb-2 flex flex-col gap-1.5 rounded-[10px] bg-raise px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Network size={14} aria-hidden className={state.enabled ? 'text-chalk' : 'text-fog'} />
        <span className="flex-1 text-[0.8125rem] text-chalk">Home network when away</span>
        <Switch on={state.enabled} disabled={busy} label="Home network when away" onChange={(v) => void flip(v)} />
      </div>
      <p className={`text-[0.75rem] leading-snug ${text.bad ? 'text-flame-ink' : 'text-fog'}`} role="status">
        {busy ? 'Checking where this computer is…' : text.text}
      </p>
    </div>
  )
}
