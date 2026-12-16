// Zooming into the remote screen on a phone: the steps, and keeping the picture in view.

/** Pinching stops here; the zoom button steps 1×, 2×, 3×. */
export const MAX_ZOOM = 4

/** The next step of the zoom button. */
export const nextZoom = (z: number): number => (z < 1.95 ? 2 : z < 2.95 ? 3 : 1)

/** "2×", "1.5×". */
export const zoomText = (z: number): string => `${Number.isInteger(Math.round(z * 10) / 10) ? Math.round(z) : z.toFixed(1)}×`

/**
 * The stage's shift on one axis for a picture spanning `start`..`start + size` (zoomed, unshifted)
 * in a view `view` wide: no gap at either edge where it's bigger than the view, centred where it isn't.
 */
export function cover(shift: number, start: number, size: number, view: number): number {
  if (size <= view) return (view - size) / 2 - start
  return Math.min(-start, Math.max(view - start - size, shift))
}

/** How far the view moves (px) so a pointer at `at` stays at least `edge` × `view` from both edges. */
export function nudge(at: number, view: number, edge: number): number {
  if (at < view * edge) return view * edge - at
  if (at > view * (1 - edge)) return view * (1 - edge) - at
  return 0
}
