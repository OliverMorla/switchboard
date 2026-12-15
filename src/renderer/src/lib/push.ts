import { useEffect } from 'react'
import { asksYou, uaDeviceName } from '@shared/kinds'
import { hub } from './client'
import { isDesktop, isTouch } from './platform'
import { useStore } from './store'

/** iPhone and iPad: push only works once Switchboard is on the Home Screen. */
export const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && isTouch)
/** Opened from the Home Screen (or installed), not in a browser tab. */
export const isStandalone = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

/** An iPhone's Home Screen app, which should get the whole screen (an iPad's short side is 600 or more). */
export const isIphoneApp = isIos && isStandalone && Math.min(screen.width, screen.height) < 600

export type PushSupport = 'ready' | 'install' | 'insecure' | 'unsupported' | 'desktop'

/** Can this device get notifications while Switchboard is closed, and if not, why. */
export function pushSupport(): PushSupport {
  if (isDesktop) return 'desktop'
  if (!window.isSecureContext) return 'insecure'
  if (isIos && !isStandalone) return 'install'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') return 'unsupported'
  return 'ready'
}

export const deviceName = (): string => uaDeviceName(navigator.userAgent, isTouch)

const keyBytes = (b64u: string): Uint8Array => {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

let registration: Promise<ServiceWorkerRegistration | null> | null = null

/** Register the service worker (browsers and phones only), and follow its "open this line" taps. */
export function startServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (registration) return registration
  if (isDesktop || !window.isSecureContext || !('serviceWorker' in navigator)) return (registration = Promise.resolve(null))
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent<{ t?: string; url?: string }>) => {
    if (e.data?.t === 'open' && e.data.url) location.hash = new URL(e.data.url).hash
  })
  registration = navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => null)
  void navigator.serviceWorker.ready.then(tellVersion, () => {})
  return registration
}

/** Tell the worker which version the hub runs, so the page it keeps for when the hub is away is that version's. */
function tellVersion(reg: ServiceWorkerRegistration): void {
  let told = ''
  const tell = (): void => {
    const v = useStore.getState().hub?.version
    if (!v || v === told || !reg.active) return
    told = v
    reg.active.postMessage({ t: 'version', v })
  }
  tell()
  useStore.subscribe(tell)
}

/** This device's current subscription, if notifications are on. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await startServiceWorker()
  return (await reg?.pushManager.getSubscription()) ?? null
}

/** Turn notifications on here: ask, subscribe with the hub's key, and tell the hub. */
export async function enablePush(): Promise<string | null> {
  const key = useStore.getState().hub?.push?.publicKey
  if (!key) return 'This Switchboard is too old for phone notifications. Update it first.'
  const reg = await startServiceWorker()
  if (!reg) return 'This browser can’t run Switchboard in the background.'
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return perm === 'denied' ? 'Notifications are blocked for Switchboard. Allow them in this device’s settings.' : null
  let sub = await reg.pushManager.getSubscription()
  // Subscribed with another hub's key (or keys that changed): start over.
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe()
    sub = null
  }
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource })
  } catch (err) {
    return `This device’s push service said no: ${(err as Error).message}`
  }
  hub.pushSubscribe(sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } }, deviceName())
  return null
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription()
  if (!sub) return
  hub.pushRemove(sub.endpoint)
  await sub.unsubscribe()
}

function sameKey(sub: PushSubscription, key: string): boolean {
  const k = sub.options.applicationServerKey
  if (!k) return true
  const a = new Uint8Array(k)
  const b = keyBytes(key)
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/** On every sign-in: a device that has notifications on makes sure the hub still has it. */
export async function resyncPush(): Promise<void> {
  if (pushSupport() !== 'ready' || Notification.permission !== 'granted') return
  const key = useStore.getState().hub?.push?.publicKey
  const sub = await currentSubscription()
  if (!sub || !key) return
  if (!sameKey(sub, key)) return void enablePush()
  hub.pushSubscribe(sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } }, deviceName())
}

/**
 * The number on the app's icon: lines that ask you something. A phone shows it once notifications are on
 * (an iPhone, from the Home Screen); pushes set it while the app is closed (sw.js), this while it's open.
 */
export function useBadge(): void {
  const n = useStore((s) => (s.me && s.conn === 'open' ? Object.values(s.sessions).filter(asksYou).length : -1))
  useEffect(() => {
    if (n < 0 || isDesktop || !('setAppBadge' in navigator)) return
    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') return
    void (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {})
  }, [n])
}
