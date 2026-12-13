import { create } from 'zustand'
import type { SessionInfo } from '@shared/protocol'
import type { Encoding, Eol } from '@shared/files'
import { focusLine } from './browser'
import { isPhone } from './phone'
import { desktop } from './platform'
import { toast, useStore } from './store'
import { EDITOR, setView, useView } from './view'

/**
 * The file editor's state: which files are open, where, and whether they have unsaved edits. What's
 * in them isn't here: text lives in lib/editorFiles.ts, in memory only, and never in localStorage.
 */
export interface Tab {
  path: string
  state: 'loading' | 'text' | 'binary' | 'big' | 'gone' | 'failed'
  size?: number
  eol?: Eol
  enc?: Encoding
  /** The version on disk the text started from; null once the file is gone. */
  version?: string | null
  readOnly?: boolean
  dirty?: boolean
  saving?: boolean
  /** It changed on disk under your edits: what's there now (null: deleted). */
  clash?: { version: string | null }
}

/** One line's folder, with its open files. Lines in the same project share it. */
export interface Space {
  key: string
  name: string
  tabs: Tab[]
  active: string | null
}

interface EditorPanelState {
  open: boolean
  width: number
  tree: boolean
  spaces: Record<string, Space>
  /** Another folder with unsaved files you went to look at, until you pick a line. */
  elsewhere: string | null
  /** A file with unsaved edits you're closing: the panel asks first. */
  closing: string | null
  /** The panel should take the keyboard when it next draws a file. */
  focus: boolean
}

const KEY = 'sb.files'
function saved(): Pick<EditorPanelState, 'open' | 'width' | 'tree'> {
  let v: Partial<EditorPanelState> | null = null
  try {
    v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
  } catch {
    /* start fresh */
  }
  return { open: v?.open === true, width: typeof v?.width === 'number' && v.width >= EDITOR.min ? v.width : EDITOR.initial, tree: v?.tree !== false }
}

export const useEditor = create<EditorPanelState>(() => ({ ...saved(), spaces: {}, elsewhere: null, closing: null, focus: false }))

export function setEditor(p: Partial<Pick<EditorPanelState, 'open' | 'width' | 'tree'>>): void {
  useEditor.setState(p)
  const { open, width, tree } = useEditor.getState()
  localStorage.setItem(KEY, JSON.stringify({ open, width, tree }))
}

// ── Folders ──────────────────────────────────────────────────────────────────

/** Whose files: kept apart per computer and profile, so nobody's drafts show up for someone else. */
const owner = (): string => `${useStore.getState().hubId}|${useStore.getState().me?.id ?? ''}|`
export const spaceKey = (s: SessionInfo): string => owner() + (s.project?.id ?? `${s.side ?? ''}:${s.cwd}`)
export const spaceName = (s: SessionInfo): string => s.project?.name ?? (s.cwd.split(/[\\/]/).filter(Boolean).pop() || s.cwd)

/** A line to ask about this folder's files: the focused one if it's there, else any in the same folder. */
export function lineOf(key: string): SessionInfo | undefined {
  const st = useStore.getState()
  const here = st.sessions[st.panes[st.focused] ?? '']
  return here && spaceKey(here) === key ? here : Object.values(st.sessions).find((s) => spaceKey(s) === key)
}

export function patchSpace(key: string, p: (s: Space) => Partial<Space>): void {
  useEditor.setState((st) => (st.spaces[key] ? { spaces: { ...st.spaces, [key]: { ...st.spaces[key]!, ...p(st.spaces[key]!) } } } : st))
}
export const patchTab = (key: string, path: string, p: Partial<Tab>): void => patchSpace(key, (s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...p } : t)) }))
export const tabOf = (key: string, path: string): Tab | undefined => useEditor.getState().spaces[key]?.tabs.find((t) => t.path === path)

/** Folders of this profile with unsaved files. */
export const unsaved = (st: EditorPanelState): { space: Space; files: Tab[] }[] =>
  Object.values(st.spaces)
    .filter((s) => s.key.startsWith(owner()))
    .map((space) => ({ space, files: space.tabs.filter((t) => t.dirty) }))
    .filter((x) => x.files.length)
const countUnsaved = (): number => Object.values(useEditor.getState().spaces).reduce((n, s) => n + s.tabs.filter((t) => t.dirty).length, 0)

// ── Showing and hiding ───────────────────────────────────────────────────────

/** Every device with room for it: the desktop app and a computer's browser. Phones have the terminal. */
export const hasEditor = (): boolean => !isPhone()

export function openEditor(): void {
  useStore.setState({ settings: null, history: null, palette: null })
  setView({ front: 'editor' })
  useEditor.setState({ focus: true })
  setEditor({ open: true })
}

/** Hiding the panel keeps its files and unsaved edits as they are. */
export function hideEditor(): void {
  setEditor({ open: false })
  if (useView.getState().lines) setView({ lines: false })
  requestAnimationFrame(focusLine)
}

export function toggleEditor(): void {
  if (!hasEditor()) return
  if (useEditor.getState().open) hideEditor()
  else openEditor()
}

/** Before something that ends this window's page. True when nothing would be lost. */
export function mayLeave(): boolean {
  const first = unsaved(useEditor.getState())[0]
  if (!first) return true
  openEditor()
  useEditor.setState({ elsewhere: first.space.key })
  toast('Save or close your edited files first, then try again.')
  return false
}

// Closing or reloading the window asks before unsaved edits go (the desktop app shows the question itself).
window.addEventListener('beforeunload', (e) => {
  if (!countUnsaved()) return
  e.preventDefault()
  e.returnValue = ''
})

// The desktop app's own Quit asks once, for every window.
let told = 0
if (desktop)
  useEditor.subscribe(() => {
    const n = countUnsaved()
    if (n !== told) desktop!.unsaved((told = n))
  })

/** Called with files that were closed, so their text goes too. */
export const forgetters = new Set<(key: string, path: string) => void>()

let was = { hubId: '', me: '', line: '' }
useStore.subscribe((s) => {
  const now = { hubId: s.hubId, me: s.me?.id ?? '', line: s.panes[s.focused] ?? '' }
  if (now.line !== was.line && useEditor.getState().elsewhere) useEditor.setState({ elsewhere: null, closing: null })
  // Someone else's turn, or another computer: only files with unsaved edits stay behind, for their own owner.
  if (was.me && (now.me !== was.me || now.hubId !== was.hubId)) {
    const spaces: Record<string, Space> = {}
    for (const sp of Object.values(useEditor.getState().spaces)) {
      const keep = sp.tabs.filter((t) => t.dirty)
      for (const t of sp.tabs) if (!t.dirty) for (const f of forgetters) f(sp.key, t.path)
      if (keep.length) spaces[sp.key] = { ...sp, tabs: keep, active: keep.some((t) => t.path === sp.active) ? sp.active : keep[0]!.path }
    }
    useEditor.setState({ spaces, elsewhere: null, closing: null })
  }
  was = now
})
