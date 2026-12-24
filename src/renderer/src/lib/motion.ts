/**
 * Animation preferences, worked out in one place.
 *
 * The switches live with the other interface preferences (`sb.ui` in localStorage, per device). From
 * them and the system's reduce-motion setting this works out what may move, and says so on <html>:
 *
 *   data-motion="on" | "off"      the master switch, after the system setting (styles.css, Lamp)
 *   data-motion-<group>="off"     one group stopped (styles.css turns its transitions and animations off)
 *
 * Motion's components read the same answer through `MotionRoot` and `MotionGroup` (components/ui/motion.tsx).
 * A system that asks for less motion turns everything off, unless "Follow the system setting" is off.
 */

/** The groups the Motion settings switch one by one. `key` is the preference that holds each. */
export const MOTION_GROUPS = [
  { id: 'overlays', key: 'motionOverlays', label: 'Overlays', hint: 'Dialogs, the command palette, menus, sheets and notices open and close.' },
  { id: 'tooltips', key: 'motionTooltips', label: 'Tooltips', hint: 'The labels that show when you point at a button.' },
  { id: 'lists', key: 'motionLists', label: 'Lists and feed', hint: 'Rows arrive, move and leave; chat messages ease in.' },
  { id: 'panels', key: 'motionPanels', label: 'Panels and pages', hint: 'Side panels slide, and pages change in Settings and on the phone.' },
  { id: 'screen', key: 'motionScreen', label: 'Remote screen effects', hint: 'The pointer, zoom and controls over another computer’s screen.' }
] as const

export type MotionGroupId = (typeof MOTION_GROUPS)[number]['id']
type GroupKey = (typeof MOTION_GROUPS)[number]['key']

export type MotionPrefs = {
  /** Animations at all. */
  motion: boolean
  /** Turn them all off while the system asks for reduced motion. */
  motionSystem: boolean
} & Record<GroupKey, boolean>

export const MOTION_DEFAULTS: MotionPrefs = {
  motion: true,
  motionSystem: true,
  motionOverlays: true,
  motionTooltips: true,
  motionLists: true,
  motionPanels: true,
  motionScreen: true
}

export interface Motion {
  /** Anything may move. */
  all: boolean
  /** The system asks for less motion. */
  reduced: boolean
  /** Off only because the system asks for it (the switches themselves are on). */
  heldBySystem: boolean
  groups: Record<MotionGroupId, boolean>
}

export function resolveMotion(p: MotionPrefs, reduced: boolean): Motion {
  const held = reduced && p.motionSystem
  const all = p.motion && !held
  const groups = Object.fromEntries(MOTION_GROUPS.map((g) => [g.id, all && p[g.key] !== false])) as Record<MotionGroupId, boolean>
  return { all, reduced, heldBySystem: held && p.motion, groups }
}

/** The attributes <html> carries for an answer: `undefined` means the attribute is removed. */
export function motionAttrs(m: Motion): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { 'data-motion': m.all ? 'on' : 'off' }
  for (const g of MOTION_GROUPS) out[`data-motion-${g.id}`] = m.groups[g.id] ? undefined : 'off'
  return out
}

const QUERY = '(prefers-reduced-motion: reduce)'
const media = (): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia(QUERY) : null)

export const systemReduced = (): boolean => media()?.matches ?? false

/** Calls back when the system's reduce-motion setting changes. */
export function watchSystemMotion(cb: () => void): () => void {
  const q = media()
  if (!q) return () => {}
  q.addEventListener('change', cb)
  return () => q.removeEventListener('change', cb)
}

/** Writes the answer onto <html>. */
export function applyMotion(p: MotionPrefs, reduced = systemReduced(), el: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void } | null = typeof document === 'undefined' ? null : document.documentElement): Motion {
  const m = resolveMotion(p, reduced)
  if (el) for (const [k, v] of Object.entries(motionAttrs(m))) v === undefined ? el.removeAttribute(k) : el.setAttribute(k, v)
  return m
}
