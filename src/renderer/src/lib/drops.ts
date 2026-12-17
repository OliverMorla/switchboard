import type { DropItem } from '@shared/protocol'
import { deviceInfo } from './device'
import { toast, useStore } from './store'

/** The Inbox: what your devices send each other (hub API 14). Helpers for the window and the badge. */

const SEEN = 'sb.dropsSeen'

/** Open "Send to…" (hub API 17): with files from this device, Inbox items, or nothing yet (it asks for files). */
export const openSendTo = (o: { files?: File[]; dropIds?: string[]; to?: string } = {}): void => useStore.setState({ sendTo: o })

export const openDrops = (): void => {
  useStore.setState({ dropsOpen: true })
  markDropsSeen()
}

/** Everything up to now counts as seen on this device. */
export function markDropsSeen(): void {
  localStorage.setItem(SEEN, String(Date.now()))
  useStore.setState({ dropsSeenAt: Date.now() })
}

export const dropsSeenAt = (): number => Number(localStorage.getItem(SEEN) ?? 0) || 0

/** Sent from this browser: nothing to announce. */
export const droppedHere = (it: DropItem): boolean => !!it.device && it.device === deviceInfo().id

/** How many arrived from elsewhere since this device last looked. */
export const useNewDrops = (): number =>
  useStore((s) => (s.drops ?? []).filter((it) => it.at > s.dropsSeenAt && !droppedHere(it)).length)

/** A link and nothing else: opened rather than copied. */
export const isLink = (it: DropItem): boolean => it.kind === 'text' && /^https?:\/\/\S+$/.test(it.text ?? '')
export const isImage = (it: DropItem): boolean => it.kind === 'file' && /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(it.type ?? '')

export function sizeText(n = 0): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

/** What arrived, in a few words: "a photo", "a link", "notes.pdf". */
export function dropLabel(it: DropItem): string {
  if (isLink(it)) return 'a link'
  if (it.kind === 'text') return 'a note'
  if (isImage(it)) return 'a photo'
  return it.name ?? 'a file'
}

/** Something arrived from another device: say so, unless the Inbox is already open. */
export function noticeDrop(it: DropItem): void {
  if (useStore.getState().dropsOpen) return markDropsSeen()
  toast(`Inbox: ${dropLabel(it)} from ${it.from}`, 'info', { label: 'Open', run: openDrops })
}
