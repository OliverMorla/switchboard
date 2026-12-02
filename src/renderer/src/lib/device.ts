import { uaDeviceName } from '@shared/kinds'

const KEY = 'sb.device'

/** A plain name for this device, for the "wants to see your screen" prompt. */
export const deviceName = (ua = navigator.userAgent): string => uaDeviceName(ua, navigator.maxTouchPoints > 1)

/** Stable id for this browser, so "Always allow this device" means this one. */
export function deviceInfo(): { id: string; name: string } {
  let id = localStorage.getItem(KEY)
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem(KEY, id)
  }
  return { id, name: deviceName() }
}
