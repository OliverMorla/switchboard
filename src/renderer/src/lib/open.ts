import type { Openable } from '@shared/openables'
import { hub } from './client'
import { desktop, openLink } from './platform'
import { toast, useStore } from './store'

/** Files can open in their own apps only in the desktop app, on the computer the hub runs on. */
export const opensHere = (): boolean => !!desktop && hub.isLocal

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast(`Copied the ${what}.`)
  } catch {
    toast(`Couldn’t copy the ${what}.`, 'error')
  }
}

/**
 * Open something from a line's output: links in the browser, images and videos in Switchboard's
 * own viewer, other files in their own app (desktop) or a new tab (phone and browser).
 */
export async function openItem(sessionId: string, item: Openable, how: 'open' | 'app' | 'reveal' = 'open'): Promise<void> {
  if (item.kind === 'link') return openLink(item.url!)
  if (how === 'open' && (item.kind === 'image' || item.kind === 'video')) return void useStore.setState({ preview: { sessionId, item } })
  if (opensHere()) {
    const err = await desktop!.openPath(item.path!, how === 'reveal')
    if (err) toast(err, 'error')
    return
  }
  if (item.kind === 'folder' || how === 'reveal') return copy(item.path!, 'path')
  window.open(hub.fileUrl(sessionId, item), '_blank', 'noopener,noreferrer')
}

export const copyItem = (item: Openable): Promise<void> => (item.url ? copy(item.url, 'link') : copy(item.path!, 'path'))

/** A path clicked in a line's terminal: the hub checks it exists, then it opens like any other. */
export async function openFromTerminal(sessionId: string, text: string): Promise<void> {
  const found = await hub.openPath(sessionId, text)
  const item = found?.[0]
  if (!item) return toast(`Couldn’t find ${text} on this computer.`, 'error')
  await openItem(sessionId, item)
}
