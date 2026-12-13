import type { EditorState, Text, TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { create } from 'zustand'
import { envFiles, type FileEntry } from '@shared/files'
import { hub } from './client'
import { languageFor, newState, setReadOnly } from './code'
import { forgetters, lineOf, patchSpace, patchTab, spaceKey, spaceName, tabOf, useEditor, type Tab } from './editor'
import { toast, useStore } from './store'

/**
 * The open files themselves, loaded with the editor panel: their text and undo history, reading,
 * saving, and watching for changes on disk. Text stays in this module, in memory: nothing here writes
 * it to storage, a toast or a log.
 */
interface Doc {
  state: EditorState
  /** The text as it is on disk: the file has unsaved edits while it differs. */
  disk: Text
  scroll?: ReturnType<EditorView['scrollSnapshot']>
}
const docs = new Map<string, Doc>()
const idOf = (key: string, path: string): string => `${key}\n${path}`
forgetters.add((key, path) => docs.delete(idOf(key, path)))

/** The editor on screen, and the file in it. */
let shown: { view: EditorView; id: string } | null = null

const stateOf = (id: string): EditorState | undefined => (shown?.id === id ? shown.view.state : docs.get(id)?.state)

/** Changes a file's text or settings, whether it's on screen or not. */
function dispatch(id: string, tr: TransactionSpec): void {
  const d = docs.get(id)
  if (!d) return
  if (shown?.id === id) shown.view.dispatch(tr)
  else d.state = d.state.update(tr).state
}

/** Puts a file on screen in `parent`; returns how to take it off again, keeping its undo history and scroll. */
export function mount(parent: HTMLElement, key: string, path: string): () => void {
  const id = idOf(key, path)
  const d = docs.get(id)
  if (!d) return () => {}
  const view = new EditorView({ state: d.state, parent, scrollTo: d.scroll })
  shown = { view, id }
  return () => {
    const d = docs.get(id)
    if (d) {
      d.state = view.state
      d.scroll = view.scrollSnapshot()
    }
    if (shown?.view === view) shown = null
    view.destroy()
  }
}

export const focusText = (): void => shown?.view.focus()
/** The panel was opened, or a file picked: the keyboard goes there once it's on screen. A line switch leaves it alone. */
export function takeFocus(): boolean {
  const yes = useEditor.getState().focus
  if (yes) useEditor.setState({ focus: false })
  return yes
}

// ── Answers from the hub ─────────────────────────────────────────────────────

/** A lost connection would leave a request waiting for good. */
const answer = <T>(p: Promise<T | null>): Promise<T | null> =>
  Promise.race([
    p,
    new Promise<null>((r) => setTimeout(() => r(null), 30_000))
  ])

// ── Opening ──────────────────────────────────────────────────────────────────

function setText(key: string, path: string, f: { text: string; eol: Tab['eol'] & string; enc: Tab['enc'] & string; version: string; readOnly?: boolean }): void {
  const id = idOf(key, path)
  const was = docs.get(id)
  const now = stateOf(id)
  // The same kind of file, changed on disk: only the part that differs is replaced, so your place and undo stay.
  if (was && now && (tabOf(key, path)?.eol === 'mixed') === (f.eol === 'mixed')) {
    const next = now.toText(f.text)
    was.disk = next
    const [a, b] = [now.doc.toString(), next.toString()]
    let from = 0
    while (from < a.length && from < b.length && a[from] === b[from]) from++
    let end = 0
    while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
    dispatch(id, { changes: { from, to: a.length - end, insert: next.slice(from, b.length - end) }, effects: setReadOnly(!!f.readOnly) })
  } else {
    const state = newState(f.text, {
      path,
      eol: f.eol,
      readOnly: !!f.readOnly,
      changed: (s) => {
        const dirty = !s.doc.eq(docs.get(id)?.disk ?? s.doc)
        if (!!tabOf(key, path)?.dirty !== dirty) patchTab(key, path, { dirty })
      }
    })
    docs.set(id, { state, disk: state.doc })
    void languageFor(path).then((effects) => effects && dispatch(id, { effects }))
  }
  patchTab(key, path, { state: 'text', eol: f.eol, enc: f.enc, version: f.version, readOnly: f.readOnly, dirty: false, clash: undefined, size: undefined })
}

async function load(key: string, path: string): Promise<void> {
  const line = lineOf(key)
  const f = line ? await answer(hub.fileRead(line.id, path)) : null
  const t = tabOf(key, path)
  // Closed meanwhile, or (after a slow reload) edited again.
  if (!t) return
  if (!f || f.state === 'same') {
    useEditor.setState({ focus: false })
    return patchTab(key, path, { state: 'failed' })
  }
  if (f.state === 'text') return setText(key, path, f)
  docs.delete(idOf(key, path))
  useEditor.setState({ focus: false })
  patchTab(key, path, { state: f.state, size: 'size' in f ? f.size : undefined, dirty: false, clash: undefined })
}

/** Opens a file of the folder `key`, or goes to its tab. */
export function openFile(key: string, path: string): void {
  // The file on screen gets the keyboard now; another one when it's there.
  const here = shown?.id === idOf(key, path)
  useEditor.setState({ closing: null, focus: !here })
  if (here) focusText()
  const t = tabOf(key, path)
  patchSpace(key, (s) => ({ active: path, tabs: t ? s.tabs : [...s.tabs, { path, state: 'loading' }] }))
  if (!t || t.state !== 'text') {
    if (t) patchTab(key, path, { state: 'loading' })
    void load(key, path)
  } else void look(key, path)
}

/** Goes to a file left unsaved in another project's folder. */
export function openElsewhere(key: string): void {
  const s = useEditor.getState().spaces[key]
  const t = s?.tabs.find((t) => t.dirty && t.path === s.active) ?? s?.tabs.find((t) => t.dirty)
  if (!t) return
  useEditor.setState({ elsewhere: key })
  openFile(key, t.path)
}

export const reload = (key: string, path: string): Promise<void> => load(key, path)

/** The folder of the line on screen gets a place for its files. */
export function ensureSpace(key: string): void {
  const line = lineOf(key)
  if (line && !useEditor.getState().spaces[key]) useEditor.setState((st) => ({ spaces: { ...st.spaces, [spaceKey(line)]: { key, name: spaceName(line), tabs: [], active: null } } }))
}

// ── Saving ───────────────────────────────────────────────────────────────────

/** Saves a file from the version it started from. `over`: you chose to replace what's there now. */
export async function save(key: string, path: string, over = false): Promise<boolean> {
  const t = tabOf(key, path)
  const id = idOf(key, path)
  const now = stateOf(id)
  if (!t || t.state !== 'text' || !now || t.saving) return false
  if (!t.dirty && !t.clash) return true
  const line = lineOf(key)
  if (!line) {
    toast(`Open a line in ${useEditor.getState().spaces[key]?.name ?? 'this project'} to save this.`, 'error')
    return false
  }
  patchTab(key, path, { saving: true })
  const doc = now.doc
  const r = await answer(hub.fileSave(line.id, path, { text: now.sliceDoc(), eol: t.eol!, enc: t.enc!, base: over && t.clash ? t.clash.version : (t.version ?? null) }))
  if (!r) {
    patchTab(key, path, { saving: false })
    return false
  }
  if (r.state === 'conflict') {
    patchTab(key, path, { saving: false, clash: { version: r.version } })
    return false
  }
  const d = docs.get(id)
  if (d) d.disk = doc
  patchTab(key, path, { saving: false, version: r.version, clash: undefined, dirty: !stateOf(id)?.doc.eq(doc) })
  return true
}

/** A new, empty file, opened for editing. */
export async function createFile(key: string, path: string): Promise<boolean> {
  const line = lineOf(key)
  if (!line) return false
  const r = await answer(hub.fileSave(line.id, path, { text: '', eol: 'lf', enc: 'utf8', base: null }))
  if (!r) return false
  if (r.state === 'conflict') toast('That file is already there, so it was opened instead.')
  refreshTree(key)
  openFile(key, path)
  return true
}

// ── Changes on disk ──────────────────────────────────────────────────────────

const looking = new Set<string>()
/** Is the file still what this editor has? Without your edits it follows the disk; with them, you choose. */
export async function look(key: string, path: string): Promise<void> {
  const t = tabOf(key, path)
  const line = lineOf(key)
  const id = idOf(key, path)
  if (!line || !t || t.state !== 'text' || t.saving || looking.has(id) || useStore.getState().conn !== 'open') return
  looking.add(id)
  const f = await answer(hub.fileRead(line.id, path, t.version ?? undefined)).finally(() => looking.delete(id))
  const now = tabOf(key, path)
  // Saved, reloaded or closed while we were asking: that answer is old.
  if (!f || !now || now.saving || now.version !== t.version || now.state !== 'text') return
  if (f.state === 'same') return void (now.clash && patchTab(key, path, { clash: undefined }))
  const version = f.state === 'text' ? f.version : null
  if (!now.dirty && f.state === 'text') return setText(key, path, f)
  if (!now.dirty) {
    docs.delete(id)
    return patchTab(key, path, { state: f.state, size: 'size' in f ? f.size : undefined, clash: undefined })
  }
  if (f.state === 'binary' || f.state === 'big') return
  if (now.clash?.version !== version || !now.clash) patchTab(key, path, { clash: { version } })
}

// ── Closing ──────────────────────────────────────────────────────────────────

export function closeTab(key: string, path: string, sure = false): void {
  if (tabOf(key, path)?.dirty && !sure) {
    patchSpace(key, () => ({ active: path }))
    return useEditor.setState({ closing: path })
  }
  // The button that had the keyboard goes with the tab: the next file gets it, or Go to file.
  const stays = useEditor.getState().spaces[key]?.active !== path
  useEditor.setState({ closing: null, focus: !stays })
  if (stays) focusText()
  patchSpace(key, (s) => {
    const i = s.tabs.findIndex((t) => t.path === path)
    const tabs = s.tabs.filter((t) => t.path !== path)
    return { tabs, active: s.active === path ? (tabs[Math.min(i, tabs.length - 1)]?.path ?? null) : s.active }
  })
  docs.delete(idOf(key, path))
}

// ── The tree ─────────────────────────────────────────────────────────────────

interface Tree {
  /** Listed folders by path; null while asking, 'failed' when it didn't work. */
  dirs: Record<string, FileEntry[] | null | 'failed'>
  open: string[]
  /** Every file's path, for quick open; null until it's there. */
  paths: string[] | null
  env: string[]
}
const EMPTY: Tree = { dirs: {}, open: [], paths: null, env: [] }
export const useTree = create<Record<string, Tree>>(() => ({}))
const patchTree = (key: string, p: (t: Tree) => Partial<Tree>): void =>
  useTree.setState((s) => {
    const t = s[key] ?? EMPTY
    return { [key]: { ...t, ...p(t) } }
  })

async function listDir(key: string, dir: string): Promise<void> {
  const line = lineOf(key)
  if (!line) return
  const entries = await answer(hub.files(line.id, dir))
  patchTree(key, (t) => ({ dirs: { ...t.dirs, [dir]: entries ?? (Array.isArray(t.dirs[dir]) ? t.dirs[dir]! : 'failed') } }))
}

export function toggleDir(key: string, dir: string, open?: boolean): void {
  const t = useTree.getState()[key] ?? EMPTY
  const on = open ?? !t.open.includes(dir)
  if (on === t.open.includes(dir)) return
  patchTree(key, (x) => ({ open: on ? [...x.open, dir] : x.open.filter((d) => d !== dir), dirs: on && !Array.isArray(x.dirs[dir]) ? { ...x.dirs, [dir]: null } : x.dirs }))
  if (on) void listDir(key, dir)
}

/** Reads the folder again: its top, the folders you opened, and the names quick open knows. */
export function refreshTree(key: string): void {
  const line = lineOf(key)
  if (!line || useStore.getState().conn !== 'open') return
  const t = useTree.getState()[key] ?? EMPTY
  if (!t.dirs['']) patchTree(key, (x) => ({ dirs: { ...x.dirs, '': null } }))
  for (const d of ['', ...t.open]) void listDir(key, d)
  void answer(hub.fileIndex(line.id)).then((paths) => paths && patchTree(key, () => ({ paths, env: envFiles(paths) })))
}
