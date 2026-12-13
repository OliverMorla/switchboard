import { useEffect } from 'react'
import { create } from 'zustand'
import type { RepoPage } from '@shared/repo'
import { hub } from './client'
import { useStore } from './store'

/** Answers kept by line and folder, so a menu opens complete instead of growing a row. */
const useKnown = create<Record<string, { at: number; page: RepoPage | null }>>(() => ({}))
const asked = new Map<string, number>()

/** The web page of a line's git remote (the hub cleans it: never a token in it), or null. */
export function useRepo(id: string, menuOpen: boolean): RepoPage | null {
  const key = useStore((s) => `${s.hubId}|${id}|${s.sessions[id]?.project?.id ?? s.sessions[id]?.cwd ?? ''}`)
  const online = useStore((s) => s.conn === 'open')
  const page = useKnown((s) => s[key]?.page ?? null)
  useEffect(() => {
    const had = useKnown.getState()[key]
    if (!id || !online || (had && (!menuOpen || Date.now() - had.at < (had.page ? 60_000 : 15_000))) || Date.now() - (asked.get(key) ?? 0) < 15_000) return
    asked.set(key, Date.now())
    void hub.repo(id).then((page) => useKnown.setState({ [key]: { at: Date.now(), page } }))
  }, [key, id, online, menuOpen])
  return page
}
