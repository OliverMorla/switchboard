/**
 * The remote screen's mouse: how it behaves on the viewer, the shapes the shared computer's pointer
 * takes, and the rules both sides follow. Pure, so the viewer, the desktop app and the tests share it.
 *
 * Why there are rules at all: Chromium draws the pointer into every screen capture
 * (`DesktopAndCursorComposer` in `desktop_capture_device.cc`; no constraint turns it off). So the
 * picture's pointer always arrives a frame and a network trip behind the viewer's own, and you see
 * two. In Direct mode the shared computer blanks its own pointer while the viewer drives it, and the
 * viewer's own pointer (drawn by its system, so with no delay at all) takes the shared one's shape.
 */

/**
 * direct: one pointer with no delay, shaped like the other computer's; a click outside the picture
 * is a click on this computer. separate: yours, and the other computer's in the picture a moment
 * behind. locked: games; a click captures the mouse and sends raw movement until Esc.
 */
export type MouseMode = 'direct' | 'separate' | 'locked'
export const MOUSE_MODES: readonly MouseMode[] = ['direct', 'separate', 'locked']
export const DEFAULT_MOUSE: MouseMode = 'direct'

export const cleanMouseMode = (v: unknown): MouseMode => (MOUSE_MODES.includes(v as MouseMode) ? (v as MouseMode) : DEFAULT_MOUSE)

/**
 * The mode the viewer actually uses. Captured needs the direct stream (its raw movement through the
 * hub would lag behind); without it the mouse works as Direct.
 */
export const effectiveMouse = (mode: MouseMode, o: { rtc: boolean }): MouseMode => (mode === 'locked' && !o.rtc ? 'direct' : mode)

/**
 * The mouse mode that goes with a change of stream mode: Gaming captures the mouse, as it always has;
 * back to Balanced lets it go again. Any other choice stays as you made it.
 */
export function mouseForStreamMode(mouse: MouseMode, prev: 'balanced' | 'gaming', next: 'balanced' | 'gaming'): MouseMode {
  if (prev === next) return mouse
  if (next === 'gaming') return 'locked'
  return mouse === 'locked' ? 'direct' : mouse
}

/**
 * The shapes Windows' own pointers come in (`IDC_*`), plus `hidden` (an app hid it, or the system
 * does while you type) and `custom` (an app's own picture, which blanking can't reach).
 */
export const CURSOR_SHAPES = ['arrow', 'text', 'wait', 'cross', 'up', 'nwse', 'nesw', 'ew', 'ns', 'move', 'no', 'hand', 'progress', 'help', 'pin', 'person', 'hidden', 'custom'] as const
export type CursorShape = (typeof CURSOR_SHAPES)[number]

export const isCursorShape = (v: unknown): v is CursorShape => typeof v === 'string' && (CURSOR_SHAPES as readonly string[]).includes(v)

/**
 * The CSS cursor for a shape, for the viewer's own pointer over the picture. `hidden` and `custom`
 * give `none`: for `custom` the app's picture stays in the video (only Windows' own pointers can be
 * blanked), so drawing an arrow as well would make two again.
 */
export function cssCursor(shape: CursorShape | undefined): string {
  switch (shape) {
    case 'text':
      return 'text'
    case 'wait':
      return 'wait'
    case 'cross':
      return 'crosshair'
    case 'nwse':
      return 'nwse-resize'
    case 'nesw':
      return 'nesw-resize'
    case 'ew':
      return 'ew-resize'
    case 'ns':
      return 'ns-resize'
    case 'move':
      return 'move'
    case 'no':
      return 'not-allowed'
    case 'hand':
      return 'pointer'
    case 'progress':
      return 'progress'
    case 'help':
      return 'help'
    case 'hidden':
    case 'custom':
      return 'none'
    default:
      return 'default'
  }
}

/**
 * The CSS cursor over the picture now. Only in Direct mode, once the mouse is in use there, and while
 * the other computer really has its pointer blanked: otherwise the picture shows its pointer, and
 * yours stays the plain arrow so you can tell them apart.
 */
export function viewerCursor(o: { mode: MouseMode; engaged: boolean; hostHidden: boolean; shape?: CursorShape }): string {
  if (o.mode !== 'direct' || !o.engaged || !o.hostHidden) return ''
  return cssCursor(o.shape)
}

/** A spot on the picture, as fractions of it (0–1, clamped), or null while it has no size. */
export function spotIn(r: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): { x: number; y: number } | null {
  if (!(r.width > 0) || !(r.height > 0)) return null
  const c = (n: number): number => Math.max(0, Math.min(1, n))
  return { x: c((clientX - r.left) / r.width), y: c((clientY - r.top) / r.height) }
}

/** How far (screen points) the pointer may be from where the viewer put it and still be the viewer's. */
export const OTHER_MOVE_PX = 4
/** How long a pointer move from the viewer may take to land (the helper's pipe, the system). */
export const SETTLE_MS = 150

/**
 * Did something other than the viewer move the pointer: someone at that desk, or an app? True when
 * the pointer is away from where the viewer last put it, and that was long enough ago to have landed.
 * The shared computer then shows its pointer again, so the person there sees it and so does the
 * picture; the viewer's next move takes it back.
 */
export function movedByOther(o: { at: { x: number; y: number }; put: { x: number; y: number; t: number } | null; now: number; px?: number; settle?: number }): boolean {
  if (!o.put) return false
  if (o.now - o.put.t < (o.settle ?? SETTLE_MS)) return false
  return Math.hypot(o.at.x - o.put.x, o.at.y - o.put.y) > (o.px ?? OTHER_MOVE_PX)
}

/** One line from the input helper about the pointer's shape: `shape <name>`. Null when it isn't one. */
export function parseShapeLine(line: string): CursorShape | null {
  const m = /^shape (\w+)$/.exec(line)
  return m && isCursorShape(m[1]) ? m[1] : null
}
