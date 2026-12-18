import { kindMeta } from '@shared/kinds'
import type { Profile, Project, SessionInfo } from '@shared/protocol'
import { hub } from './client'
import { chatOfLine } from './lineChat'
import { ago } from './platform'
import { setRailView, showSession, toast, useStore } from './store'
import { STATE_TEXT } from '@/components/Lamp'

const NONE: Project[] = []

export const useProjectList = (): Project[] => useStore((s) => s.projects?.list ?? NONE)

export const projectScore = (p: Project): number => Math.max(p.openedAt ?? 0, p.changedAt)

export const kindLabel = (kind: string): string => kindMeta(kind, useStore.getState().agents).label

/** What an agent on another machine's model is: "Qwen4 35B A3B on Mac Studio", or just where when that's its name. Others: nothing. */
export const remoteHint = (p: Profile): string => {
  if (!p.remote) return ''
  const name = p.remote.title ?? p.remote.model
  const at = p.remote.label
  return name === p.name ? (at ? `On ${at}` : 'On another machine') : `${name}${at ? ` on ${at}` : ''}`
}

/** A line in General, the hub's folder for questions that aren't about a project. */
export const isGeneral = (project?: { id: string }): boolean => !!project?.id.startsWith('general:')

/** Start a Research line (research MCP servers, a report at the end) and give it the question. */
export function openResearch(question: string, profileId?: string, pane?: number): Promise<string | null> {
  return hub.create(profileId, { pane, research: true, prompt: question })
}

/**
 * Where a new line should start. A focused line in a project (or General) passes it on
 * ("open Codex here"); an empty pane uses the launcher's Start in choice.
 */
export function lineContext(pane = useStore.getState().focused): { projectId?: string; cwd?: string; general?: boolean } {
  const st = useStore.getState()
  const known = (id: string): boolean => !!st.projects?.list.some((p) => p.id === id)
  const id = st.panes[pane]
  if (id) {
    const project = st.sessions[id]?.project
    if (isGeneral(project)) return { general: true }
    return project && known(project.id) ? { projectId: project.id } : {}
  }
  const start = st.startIn
  if (start.kind === 'general') return { general: true }
  if (start.kind === 'project' && known(start.id)) return { projectId: start.id }
  if (start.kind === 'folder' && st.hub?.local) return { cwd: start.path }
  return {}
}

/** Name of the project new lines will open in, for labels. */
export function contextName(pane?: number): string | null {
  const { projectId, cwd, general } = lineContext(pane)
  if (general) return 'General'
  if (projectId) return useStore.getState().projects?.list.find((p) => p.id === projectId)?.name ?? null
  if (cwd) return cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? null
  return null
}

/** Open a line with a profile (default when omitted) in the current context. */
export function openLine(profileId?: string, opts: { pane?: number } = {}): Promise<string | null> {
  return hub.create(profileId, { pane: opts.pane, ...lineContext(opts.pane) })
}

/** Open a line in General, whatever the focused line's project: for questions and research. */
export function openGeneral(profileId?: string, pane?: number): Promise<string | null> {
  return hub.create(profileId, { pane, general: true })
}

/** `side: 'local'` opens a WSL project on Windows itself, in the same folder (hub API 13). */
export function openProject(projectId: string, profileId?: string, pane?: number, side?: 'local'): Promise<string | null> {
  return hub.create(profileId, { pane, projectId, side })
}

const sameGroup = (a: SessionInfo, b: { project?: { id: string }; cwd?: string }): boolean =>
  a.project ? a.project.id === b.project?.id : !b.project && a.cwd === b.cwd

/** The call sign a new line of this kind would start from. */
export function profileName(p: Profile): string {
  const agents = useStore.getState().agents
  if (agents.some((a) => a.id === p.kind) || p.kind === 'shell' || p.kind === 'wsl') return p.kind
  return p.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '') || 'line'
}

export interface Target {
  /** What `@` sends to the hub: a call sign, or a line id when two lines share a name. */
  name: string
  /** A line that is already running there. */
  session?: SessionInfo
  /** Otherwise the line set up to start. */
  profile?: Profile
}

/**
 * Who `@` can reach from a line (or a project): its running neighbours first, then each
 * agent line that would start fresh there (a second Claude account included).
 */
export function targets(from?: SessionInfo, projectId?: string): Target[] {
  const st = useStore.getState()
  const where = from ?? { project: projectId ? { id: projectId } : undefined, cwd: undefined }
  const live = Object.values(st.sessions)
    .filter((s) => s.id !== from?.id && s.state !== 'exited' && !s.ssh && sameGroup(s, where))
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
  const out: Target[] = live.map((s) => ({ name: s.name, session: s }))
  for (const p of st.profiles) {
    if (!p.enabled || !kindMeta(p.kind, st.agents).agent || out.some((t) => t.session?.profileId === p.id)) continue
    const n = profileName(p)
    out.push({ name: out.some((t) => t.name === n) || (from?.name === n && from.profileId !== p.id) ? p.id : n, profile: p })
  }
  return out.filter((t) => !(t.profile && from && t.profile.id === from.profileId && t.name === from.name))
}

/** How a target reads in menus: `@codex` for a running or plain agent, plus the line name for others. */
export function targetLabel(t: Target): { name: string; hint: string } {
  if (t.session) return { name: `@${t.session.name}`, hint: 'Running' }
  const p = t.profile!
  const plain = profileName(p)
  return { name: `@${plain}`, hint: t.name === plain && p.name === kindLabel(p.kind) ? 'New line' : p.name }
}

/** What a line's limit bar says: one model used up, the plan close to its limit, or out of quota. */
export function limitLabel(l: NonNullable<SessionInfo['limit']>): string {
  if (l.model) return `used up its ${l.model.replace(/^Claude /, '')} limit`
  return l.warn ? 'is close to its limit' : 'is out of quota'
}

/** Second line under a line's title: what it is, and what it's doing. */
/** The row's second line. `inGroup`: the sidebar already shows the project above it, so leave it out. */
export function lineSubtitle(s: SessionInfo, inGroup = false): string {
  if (s.paused) return 'Paused'
  if (s.handedTo) return `Handed to @${s.handedTo.name}`
  if (s.limit) return s.limit.model ? 'Model limit' : 'Out of quota'
  if (s.state === 'working' && s.step) return s.step
  const label = kindLabel(s.kind)
  const what = s.ssh ? null : !inGroup && s.project && s.title !== s.project.name ? s.project.name : s.title !== label ? label : null
  const state =
    s.state === 'exited'
      ? s.ssh
        ? 'Not connected'
        : s.restored
          ? 'Stopped · ready to resume'
          : `Exit ${s.exitCode ?? '–'}`
      : s.state === 'idle'
        ? what
          ? ago(s.lastActiveAt)
          : `Idle · ${ago(s.lastActiveAt)}`
        : STATE_TEXT[s.state]
  return [s.state === 'waiting' ? null : what, state].filter(Boolean).join(' · ')
}

/** A plain terminal (PowerShell, Ubuntu, zsh) rather than an agent. */
export const isShell = (x: { kind: string }): boolean => x.kind === 'shell' || x.kind === 'wsl'

/** The hub keeps removed lines, and can put them back. */
const keepsRemoved = (): boolean => (useStore.getState().hub?.api ?? 1) >= 7
export const useKeepsRemoved = (): boolean => useStore((s) => (s.hub?.api ?? 1) >= 7)

/** The hub keeps pinned lines (hub API 13). */
export const useCanPin = (): boolean => useStore((s) => (s.hub?.api ?? 1) >= 13)

/** Whether this line's chat can be deleted for good (older hubs can't delete one chat). */
export const useCanDeleteChat = (s: SessionInfo): boolean => useStore((st) => (st.hub?.api ?? 1) >= 18) && !!chatOfLine(s)

/** Pin a line to the top of the sidebar, or put it back in its group. */
export function setPinned(s: Pick<SessionInfo, 'id' | 'name'>, on: boolean): void {
  hub.pin(s.id, on)
  toast(on ? `Pinned @${s.name} to the top` : `Unpinned @${s.name}`)
}

/** "@codex", or "3 lines". */
export const linesText = (list: { name: string }[]): string => (list.length === 1 ? `@${list[0]!.name}` : `${list.length} lines`)

/** Take lines off the list, ending the ones that run. Undo puts them back as they were. */
export function removeLines(list: SessionInfo[]): void {
  if (!list.length) return
  const ran = list.filter((s) => s.state !== 'exited' && s.resumable).map((s) => s.id)
  for (const s of list) hub.remove(s.id)
  toast(
    `Removed ${linesText(list)} from the list`,
    'info',
    keepsRemoved()
      ? {
          label: 'Undo',
          run: () =>
            void hub.bringBack(list.map((s) => s.id)).then((r) => {
              for (const id of r?.ids ?? []) if (ran.includes(id)) hub.resume(id)
              if (r?.ids.length === 1) showSession(r.ids[0]!)
            })
        }
      : undefined
  )
}

export function endLines(list: SessionInfo[]): void {
  for (const s of list) hub.kill(s.id)
  toast(`Ended ${linesText(list)}`)
}

/** Put removed lines back in the list, without starting them. Resolves to whether any came back. */
export async function bringBack(ids: string[]): Promise<boolean> {
  const r = await hub.bringBack(ids)
  if (!r) return false
  // They come back ended, so they have to be visible.
  if (r.ids.length && !useStore.getState().railView.ended) setRailView({ ended: true })
  const gone = r.missed ? ` ${r.missed === 1 ? 'One couldn’t come back: its conversation is' : `${r.missed} couldn’t come back: their conversations are`} gone.` : ''
  toast(r.ids.length ? `${r.ids.length === 1 ? 'One line is' : `${r.ids.length} lines are`} back in the list. Resume the ones you need.${gone}` : gone.trim(), r.ids.length ? 'info' : 'error')
  return r.ids.length > 0
}

/** Open the picker for a line, or say why there isn't one. */
export function openBranchPicker(s: SessionInfo | undefined): void {
  if (!s) return toast('Open a line first.')
  if (!s.git) return toast('This line isn’t in a git repository.')
  useStore.setState({ branchPicker: useStore.getState().branchPicker === s.id ? null : s.id })
}
