import { useEffect, useState } from 'react'
import { hub } from '@/lib/client'
import { desktop, isDesktop } from '@/lib/platform'
import { setUi, useStore } from '@/lib/store'
import { Row, Switch } from './ui'

/**
 * Settings rows that also appear in the setup guide. Each is the one place its setting is drawn,
 * so the guide and Settings can't drift apart: change the words or the control here.
 */

const useAdmin = (): boolean => useStore((s) => !!s.me?.admin)

export function DesktopControlRow() {
  const on = useStore((s) => !!s.hub?.options.desktopControl)
  const win = useStore((s) => s.hub?.platform === 'win32')
  const admin = useAdmin()
  return (
    <Row
      label="Let agents see and use the screen"
      hint={
        win
          ? 'Agents use apps in the background through their controls (switchboard_app_*): no mouse, keys or window brought to the front, so you keep working. For apps that show nothing to them, a screenshot and clicks at a spot, which do take over. Every action is in Activity; Stop all ends it.'
          : 'Screenshots work here; clicking and typing work on Windows hubs for now.'
      }
    >
      <Switch on={on} disabled={!admin} onChange={(v) => hub.setOptions({ desktopControl: v })} />
    </Row>
  )
}

export function PeerOpenRow() {
  const on = useStore((s) => !!s.hub?.options.peerOpen)
  const host = useStore((s) => s.hub?.hostname)
  const admin = useAdmin()
  return (
    <Row
      label="Let my other computers start lines here"
      hint={`Your other computers signed in to Tailscale with your account (not tagged machines or other people) can open a line on ${host ?? 'this computer'} and send it a prompt and files, for example sb open --on ${host ?? 'this-computer'} "…" from an agent there. They can read back only the lines they started. Every one is in Activity.`}
    >
      <Switch on={on} disabled={!admin} onChange={(v) => hub.setOptions({ peerOpen: v })} />
    </Row>
  )
}

export function TrustOwnDevicesRow() {
  const on = useStore((s) => s.hub?.options.trustOwnDevices ?? true)
  const local = useStore((s) => !!s.hub?.local)
  const admin = useAdmin()
  return (
    <Row
      label="Let my own devices in without asking"
      hint={
        on
          ? 'Like Parsec with one account: your phone and computers signed in to Tailscale with your account pair without a PIN and see this screen without a prompt here. Tagged machines and other people still need the PIN or the link, and this computer asks before they see the screen. The bar at the top of the screen always shows who is watching, with Stop.'
          : 'Your own devices pair with the PIN or the link, and this computer asks before any device sees the screen.'
      }
    >
      <Switch on={on} disabled={!admin || !local} onChange={(v) => hub.setOptions({ trustOwnDevices: v })} />
    </Row>
  )
}

export function BrowserControlRow() {
  const on = useStore((s) => !!s.hub?.options.browserControl)
  const admin = useAdmin()
  return (
    <Row
      label="Let agents use Chrome"
      hint="With the Switchboard extension, agents read and use pages in their own tab group of the Chrome you’re signed in to, also while it’s minimized. You allow each site once per line, or all of them below; a bar on the page says who is driving and has a Stop button, and every action is in Activity."
    >
      <Switch on={on} disabled={!admin} onChange={(v) => hub.setOptions({ browserControl: v })} />
    </Row>
  )
}

export function AutoResumeRow() {
  const on = useStore((s) => s.hub?.options.autoResume ?? false)
  const admin = useAdmin()
  return (
    <Row
      label="Start lines again after a restart"
      hint="Off: lines that were running come back paused, and each one starts when you open it or a message reaches it. On: they all start again, one at a time. Off is lighter on a computer that just booted."
    >
      <Switch on={on} disabled={!admin} onChange={(v) => hub.setOptions({ autoResume: v })} />
    </Row>
  )
}

export function MaxLiveRow() {
  const n = useStore((s) => s.hub?.options.maxLive ?? 0)
  const admin = useAdmin()
  return (
    <Row label="Most lines running at once" hint={n ? `${n} lines; new ones wait until you end one.` : 'No limit.'}>
      <select className="field !h-8 !w-32" value={n} disabled={!admin} onChange={(e) => hub.setOptions({ maxLive: Number(e.target.value) })}>
        {[0, 4, 6, 8, 12, 16].map((x) => (
          <option key={x} value={x}>
            {x || 'No limit'}
          </option>
        ))}
      </select>
    </Row>
  )
}

/** Start the app at sign-in. Only in the desktop app; draws nothing until it knows. */
export function StartAtLoginRow() {
  const [login, setLogin] = useState<boolean | null>(null)
  useEffect(() => void desktop?.loginItem().then(setLogin), [])
  if (!desktop || login === null) return null
  return (
    <Row label="Start when you sign in" hint="The hub starts in the background so your phone can reach it.">
      <Switch on={login} onChange={(v) => void desktop!.loginItem(v).then(setLogin)} />
    </Row>
  )
}

/** Notifications on this device: a switch, or in a browser that hasn't allowed them, the button that asks. */
export function NotifyRow() {
  const on = useStore((s) => s.ui.notifications)
  const [perm, setPerm] = useState(() => (typeof Notification !== 'undefined' ? Notification.permission : 'granted'))
  return (
    <Row label={isDesktop ? 'Desktop notifications' : 'Browser notifications'} hint="When a line needs you and this window is in the background.">
      {!isDesktop && typeof Notification !== 'undefined' && perm !== 'granted' ? (
        <button className="btn" disabled={perm === 'denied'} onClick={() => void Notification.requestPermission().then(setPerm)}>
          {perm === 'denied' ? 'Blocked' : 'Allow'}
        </button>
      ) : (
        <Switch on={on} onChange={(v) => setUi({ notifications: v })} />
      )}
    </Row>
  )
}

/** Other devices can reach this computer's lines (Settings → Devices; the setup guide's phone step). */
export function ReachableRow() {
  const r = useStore((s) => s.hub?.remote)
  if (!r) return null
  return (
    <Row label={r.mode === 'lan' ? 'Reachable on this network' : 'Reachable on your tailnet'} hint={r.busy ? 'Setting up…' : r.enabled ? r.url : 'Only this computer can see these lines.'}>
      <Switch on={r.enabled || !!r.busy} disabled={r.busy} onChange={(v) => hub.setRemote(v, r.mode)} />
    </Row>
  )
}
