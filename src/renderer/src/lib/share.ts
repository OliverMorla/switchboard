import { useSyncExternalStore } from 'react'

/**
 * Something shared to Switchboard from another app (Android's share sheet; WebKit has no share target).
 * The service worker takes the share (sw.js), keeps it in a cache of its own and opens the app at `#share`.
 * Here it is read back and offered: you pick a line, it lands in that line's composer, and nothing goes
 * to the agent until you press Send. Files go through the composer's own upload, with its checks.
 */
export interface Shared {
  text: string
  files: File[]
  /** Files the phone shared that couldn't be kept (too big for the browser's storage). */
  dropped: number
}

/** The cache sw.js keeps a share in, and the address of each part. */
export const SHARE_CACHE = 'sb-share'
export const SHARE_META = './share/meta'
export const shareFile = (i: number): string => `./share/file/${i}`

/** One message from what an app shares: apps fill title, text and url in their own ways, often twice. */
export function shareText(p: { title?: string | null; text?: string | null; url?: string | null }): string {
  const title = p.title?.trim() ?? ''
  const text = p.text?.trim() ?? ''
  const url = p.url?.trim() ?? ''
  const parts: string[] = []
  // A page's title comes first unless the text already says it (or is the same thing).
  if (title && !text.includes(title) && title !== url) parts.push(title)
  if (text) parts.push(text)
  if (url && !text.includes(url)) parts.push(url)
  return parts.join('\n')
}

interface Meta {
  title?: string
  text?: string
  url?: string
  files?: { name: string; type: string }[]
  dropped?: number
}

/** Reads what sw.js kept, or null when there's nothing (or this browser keeps no caches). */
export async function readShare(): Promise<Shared | null> {
  if (typeof caches === 'undefined') return null
  const c = await caches.open(SHARE_CACHE)
  const meta = await c.match(SHARE_META)
  if (!meta) return null
  const m = (await meta.json().catch(() => ({}))) as Meta
  const files: File[] = []
  for (const [i, f] of (m.files ?? []).entries()) {
    const r = await c.match(shareFile(i))
    if (r) files.push(new File([await r.blob()], f.name || 'file', { type: f.type }))
  }
  const text = shareText(m)
  if (!text && !files.length && !m.dropped) return null
  return { text, files, dropped: m.dropped ?? 0 }
}

/** Forgets the share: it was put in a composer, or put away. */
export async function clearShare(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(SHARE_CACHE).catch(() => {})
}

// ── The share waiting to be placed, for the sheet that offers it ──
let now: Shared | null = null
const subs = new Set<() => void>()
const set = (s: Shared | null): void => {
  now = s
  subs.forEach((f) => f())
}
export const useShare = (): Shared | null =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => now
  )

/** Opened by a share (`#share`): takes the address back off and offers what came. */
export async function takeShare(): Promise<void> {
  if (location.hash !== '#share') return
  history.replaceState(history.state, '', location.pathname + location.search)
  set(await readShare().catch(() => null))
}

/** Done with it: placed in a line, or put away. */
export function settleShare(): void {
  set(null)
  void clearShare()
}
