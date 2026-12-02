import { app, net } from 'electron'
import electronUpdater, { type UpdateInfo } from 'electron-updater'

const { autoUpdater } = electronUpdater
const OWNER = 'OliverMorla'
const REPO = 'switchboard'

export interface UpdateState {
  /** Updates only work in an installed build. */
  supported: boolean
  current: string
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error'
  version?: string
  notes?: string
  progress?: number
  error?: string
  /** A rollback was asked for: the ready version is older than this one. */
  rollback?: boolean
}

let state: UpdateState = { supported: app.isPackaged, current: app.getVersion(), status: 'idle' }
let notify: (s: UpdateState) => void = () => {}
const set = (s: Partial<UpdateState>): void => {
  state = { ...state, ...s }
  notify(state)
}

const notesOf = (info: UpdateInfo): string | undefined => {
  const n = info.releaseNotes
  if (!n) return undefined
  const text = typeof n === 'string' ? n : n.map((x) => x.note ?? '').join('\n\n')
  // Release notes arrive as HTML from GitHub; show them as plain text.
  return text.replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000) || undefined
}

export function initUpdates(onChange: (s: UpdateState) => void): void {
  notify = onChange
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: undefined }))
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, notes: notesOf(i), progress: 0 }))
  autoUpdater.on('update-not-available', () => set({ status: 'none' }))
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', progress: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version, notes: notesOf(i) ?? state.notes }))
  autoUpdater.on('error', (e) => set({ status: 'error', error: e.message.split('\n')[0] }))
}

export const updateState = (): UpdateState => state

export async function checkForUpdates(): Promise<void> {
  if (!app.isPackaged) return set({ status: 'error', error: 'Updates work in the installed app.' })
  autoUpdater.allowDowngrade = false
  autoUpdater.setFeedURL({ provider: 'github', owner: OWNER, repo: REPO })
  set({ rollback: false })
  await autoUpdater.checkForUpdates().catch((e: Error) => set({ status: 'error', error: e.message.split('\n')[0] }))
}

/** Install the release before this one: point the updater at that release and allow going back. */
export async function rollBack(): Promise<void> {
  if (!app.isPackaged) return set({ status: 'error', error: 'Rollback works in the installed app.' })
  try {
    const res = await net.fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json' } })
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`)
    const list = (await res.json()) as { tag_name: string; draft: boolean; prerelease: boolean }[]
    const older = list.filter((r) => !r.draft && !r.prerelease && cmp(r.tag_name.replace(/^v/, ''), app.getVersion()) < 0)
    const prev = older.sort((a, b) => cmp(b.tag_name.replace(/^v/, ''), a.tag_name.replace(/^v/, '')))[0]
    if (!prev) return set({ status: 'error', error: 'There is no earlier release to go back to.' })
    autoUpdater.allowDowngrade = true
    autoUpdater.setFeedURL({ provider: 'generic', url: `https://github.com/${OWNER}/${REPO}/releases/download/${prev.tag_name}` })
    set({ rollback: true })
    await autoUpdater.checkForUpdates()
  } catch (e) {
    set({ status: 'error', error: (e as Error).message })
  }
}

export function installUpdate(): void {
  if (state.status === 'ready') autoUpdater.quitAndInstall()
}

/** Compare dotted versions numerically: -1, 0 or 1. */
export function cmp(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}
