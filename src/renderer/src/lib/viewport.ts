/** What covers part of the page: an iPhone's keyboard, or the key bar that comes with a Bluetooth one. */
export interface Covered {
  height: number
  top: number
  /** It's the on-screen keyboard, which takes the home bar's space too. */
  keyboard: boolean
}

/**
 * The part of the page that can still be seen, or null when that's all of it. Null matters: the app then
 * has no measured height and follows the page, which on an iPhone can grow a moment after the start
 * (see `html` in styles.css). Measured once at the start, it would stay a status bar too short.
 */
export function covered(visible: { height: number; offsetTop: number }, page: number, typing: boolean): Covered | null {
  const gone = page - visible.height
  const top = Math.max(0, Math.round(visible.offsetTop))
  if (gone <= 1 && !top) return null
  return { height: Math.round(visible.height), top, keyboard: gone > 120 && typing }
}

export interface ScreenFit {
  screen: { w: number; h: number }
  app: { w: number; h: number }
  /** How much of the screen's height the app doesn't get (px). */
  short: number
}

/** The app's size next to the screen's, both as the phone is held now: an iPhone always gives its screen upright. */
export function screenFit(screen: { width: number; height: number }, app: { w: number; h: number }): ScreenFit {
  const [a, b] = [Math.min(screen.width, screen.height), Math.max(screen.width, screen.height)]
  const s = app.w > app.h ? { w: b, h: a } : { w: a, h: b }
  return { screen: s, app, short: Math.max(0, s.h - app.h) }
}

/**
 * What Settings > About says about it. Only an iPhone's Home Screen app should get the whole screen; in a
 * browser, on Android or in an iPad window the rest is the system's or the browser's, and that's fine.
 */
export function screenNote(f: ScreenFit, iphoneApp: boolean): string {
  if (!f.short) return 'The app fills the screen.'
  if (iphoneApp && f.short > 8) return `The app is ${f.short} px shorter than the screen. That’s the band at the bottom: close Switchboard fully and open it again.`
  return 'The rest of the screen is the system’s or the browser’s own.'
}
