import { useEffect, useState } from 'react'
import type { SessionInfo, SshHost } from '@shared/protocol'
import { hub } from './client'
import { toast, useStore } from './store'

/** Terminals on other computers open only from this one: your keys are here, and so are you. */
export const useCanSsh = (): boolean => useStore((s) => !!s.hub?.local && (s.hub.api ?? 1) >= 6 && !!s.me?.admin)

/** The computers in this one's ssh config, once asked for. */
export function useSshHosts(): SshHost[] {
  const can = useCanSsh()
  const [hosts, setHosts] = useState<SshHost[]>([])
  useEffect(() => {
    if (can) void hub.sshHosts().then((h) => h && setHosts(h))
  }, [can])
  return can ? hosts : []
}

/** Let other agents read this terminal and type in it, or keep them out. */
export function setAgents(s: SessionInfo, on: boolean): void {
  hub.sshAgents(s.id, on)
  toast(on ? `Agents can now read @${s.name} and type in it.` : `Agents can’t use @${s.name} any more.`)
}
