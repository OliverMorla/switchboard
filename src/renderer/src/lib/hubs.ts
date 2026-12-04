import { uaDeviceName } from '@shared/kinds'
import { desktop, isTouch } from './platform'

/** A hub this client can talk to: this machine, or another one on the tailnet. */
export interface HubTarget {
  id: string
  name: string
  url: string // ws(s)://host[:port]/ws
  token: string
}

const SAVED = 'sb.hubs'
const ACTIVE = 'sb.activeHub'
const BROWSER_TOKEN = 'sb.token'

/** Why the one-time link this page was opened with didn't work, for the pairing screen. */
export let inviteError: string | undefined

async function redeemInvite(invite: string): Promise<string | null> {
  try {
    const r = await fetch('./pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invite, device: uaDeviceName(navigator.userAgent, isTouch) }), cache: 'no-store' })
    const j = (await r.json().catch(() => ({}))) as { token?: unknown; error?: unknown }
    if (r.ok && typeof j.token === 'string') return j.token
    inviteError = typeof j.error === 'string' ? j.error : 'That pairing link didn’t work. Ask for a new one.'
  } catch {
    inviteError = 'Couldn’t reach this computer to use the pairing link. Check the connection and open it again.'
  }
  return null
}

export function savedHubs(): HubTarget[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? '[]')
  } catch {
    return []
  }
}

export function saveHubs(list: HubTarget[]): void {
  localStorage.setItem(SAVED, JSON.stringify(list))
}

export function activeHubId(): string {
  return localStorage.getItem(ACTIVE) ?? 'local'
}

export function setActiveHubId(id: string): void {
  localStorage.setItem(ACTIVE, id)
}

/** Parse a pairing link such as https://pc.tailnet.ts.net:7317/#pair=TOKEN */
export function parsePairLink(link: string): Omit<HubTarget, 'id' | 'name'> & { host: string } | null {
  try {
    const u = new URL(link.trim())
    const token = new URLSearchParams(u.hash.slice(1)).get('pair')
    if (!token || !/^https?:$/.test(u.protocol)) return null
    return { url: `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}/ws`, token, host: u.hostname.split('.')[0] }
  } catch {
    return null
  }
}

/** Work out which hub to connect to at startup. */
export async function resolveTarget(): Promise<HubTarget | null> {
  if (desktop) {
    const id = activeHubId()
    const remote = savedHubs().find((h) => h.id === id)
    if (remote) return remote
    const c = await desktop.connection()
    return { id: 'local', name: 'This computer', url: c.url, token: c.token }
  }
  // Browser: the page is served by the hub itself. A pairing link carries the token once.
  const hash = new URLSearchParams(location.hash.slice(1))
  const paired = hash.get('pair')
  if (paired) {
    localStorage.setItem(BROWSER_TOKEN, paired)
    history.replaceState(null, '', location.pathname + location.search)
  }
  // A one-time link (from Telegram) is traded for the pairing when it's opened.
  const invite = hash.get('invite')
  if (invite) {
    history.replaceState(null, '', location.pathname + location.search)
    const token = await redeemInvite(invite)
    if (token) localStorage.setItem(BROWSER_TOKEN, token)
  }
  const token = localStorage.getItem(BROWSER_TOKEN)
  if (!token) return null
  return {
    id: 'origin',
    name: location.hostname.split('.')[0],
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
    token
  }
}

export function forgetBrowserToken(): void {
  localStorage.removeItem(BROWSER_TOKEN)
}
