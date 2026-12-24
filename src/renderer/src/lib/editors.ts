import { useSyncExternalStore } from 'react'
import type { EditorInfo } from '@shared/protocol'
import { hub } from './client'
import { toast, useStore } from './store'

const KEY = 'sb.editor'
const NONE: EditorInfo[] = []
const listeners = new Set<() => void>()

export const useEditors = (): EditorInfo[] => useStore((s) => s.projects?.editors ?? NONE)

/** This device's chosen editor, else the most popular one installed. */
export function preferredEditor(list = useStore.getState().projects?.editors ?? NONE): EditorInfo | undefined {
  const id = localStorage.getItem(KEY)
  return list.find((e) => e.id === id) ?? list[0]
}

export function usePreferredEditor(): EditorInfo | undefined {
  const list = useEditors()
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => localStorage.getItem(KEY)
  )
  return preferredEditor(list)
}

export function setPreferredEditor(id: string): void {
  localStorage.setItem(KEY, id)
  for (const l of listeners) l()
}

/** Open a project (or the folder a line runs in) in an editor on the hub machine. */
export function openInEditor(target: { projectId?: string; sessionId?: string }, editorId?: string): void {
  const st = useStore.getState()
  const ed = st.projects?.editors.find((e) => e.id === editorId) ?? preferredEditor()
  if (!ed) return toast('No code editor found on the hub’s computer. Install VS Code, Cursor or another editor.', 'error')
  hub.openEditor(target, ed.id)
  const name =
    (target.projectId && st.projects?.list.find((p) => p.id === target.projectId)?.name) ||
    (target.sessionId && (st.sessions[target.sessionId]?.project?.name ?? st.sessions[target.sessionId]?.title)) ||
    'Folder'
  toast(`Opening ${name} in ${ed.name}${st.hub?.local ? '' : ` on ${st.hub?.hostname ?? 'the hub'}`}`)
}
