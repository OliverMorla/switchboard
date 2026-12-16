import { useEffect, useState } from 'react'
import type { ChatGlance, SessionInfo } from '@shared/protocol'
import { hub } from './client'
import { useStore } from './store'

export { plainText } from './plain'

/**
 * Where a paused line's conversation left off, asked of the hub when the line is shown and again
 * when its conversation changes. Undefined while asking; null when there's nothing to show.
 */
export function useGlance(s: SessionInfo, on: boolean): ChatGlance | null | undefined {
  const api = useStore((st) => st.hub?.api ?? 1)
  const [g, setG] = useState<{ key: string; v: ChatGlance | null } | undefined>(undefined)
  const key = `${s.id}:${s.chatId ?? ''}`
  useEffect(() => {
    if (!on || api < 12) return
    let live = true
    void hub.chatGlance(s.id).then((v) => live && setG({ key, v }))
    return () => {
      live = false
    }
  }, [on, api, key, s.id])
  if (!on || api < 12) return null
  return g?.key === key ? g.v : undefined
}
