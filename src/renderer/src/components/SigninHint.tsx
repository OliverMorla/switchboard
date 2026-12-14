import { useEffect, useState } from 'react'
import { hub } from '@/lib/client'
import { desktop } from '@/lib/platform'
import { useStore } from '@/lib/store'

/**
 * Can't reach the computer for a while: if it has Switchboard Host, it may be sitting at its
 * sign-in screen after a restart. Its page address is remembered from the last connection,
 * because the hub that knows it is the thing that's down.
 */
export function SigninHint() {
  const conn = useStore((s) => s.conn)
  const hasHub = useStore((s) => s.hub !== null)
  const knownUrl = useStore((s) => s.hub?.signin)
  const knownName = useStore((s) => s.hub?.hostname ?? '')
  const key = `sb.signin:${hub.httpBase}`
  const [show, setShow] = useState(false)

  useEffect(() => {
    if (!hasHub || conn !== 'open') return
    if (knownUrl) localStorage.setItem(key, JSON.stringify({ url: knownUrl, name: knownName }))
    else localStorage.removeItem(key)
  }, [hasHub, knownUrl, knownName, conn, key])

  useEffect(() => {
    if (conn !== 'offline') return setShow(false)
    const t = setTimeout(() => setShow(true), 4000)
    return () => clearTimeout(t)
  }, [conn])

  let saved: { url: string; name: string } | null = null
  try {
    saved = JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    saved = null
  }
  if (!show || !saved?.url) return null
  const url = `${saved.url}?hub=${encodeURIComponent(location.protocol.startsWith('http') ? `${location.origin}/` : '')}`
  return (
    <div className="pointer-events-none fixed right-[var(--panel-w)] left-0 bottom-[calc(env(safe-area-inset-bottom)+16px)] z-[60] flex justify-center px-4">
      <div className="pointer-events-auto flex max-w-[520px] flex-wrap items-center gap-3 rounded-[14px] bg-raise px-4 py-3 text-[13px] shadow-[inset_0_0_0_1px_var(--color-rail-2),0_8px_24px_rgb(0_0_0/0.25)]" role="status">
        <span className="min-w-0 flex-1 text-chalk">
          Can’t reach {saved.name}. If it restarted, it may be waiting at its sign-in screen.
        </span>
        <a className="btn btn-primary flex-none" href={url} target={desktop ? '_blank' : undefined} rel="noreferrer">
          Open the sign-in screen
        </a>
      </div>
    </div>
  )
}
