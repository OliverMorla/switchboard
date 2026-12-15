/**
 * The phone's text follows the system's text size: iOS Settings > Display & Brightness > Text Size (and
 * Accessibility's Larger Text), or Android's font size.
 *
 * Android's Chrome does it on its own: `<meta name="text-scale" content="scale">` in index.html makes `1rem`
 * follow the system. WebKit has no such switch; its one window on the setting is the system font
 * `-apple-system-body`, whose size is the body text size the user chose: 17 px at the default. That size is
 * read from an invisible probe and handed to CSS as `--text-scale` (phone.css), which multiplies the root
 * size, so the default stays exactly what it was (16 px) and everything in rem grows with the setting.
 */

/** iOS's body text at the default text size (Large). */
export const IOS_BODY = 17
/** As far as Android's largest font size and WCAG's 200%; past that a 390 px screen holds a word a line. */
export const MOST = 2
const LEAST = 0.75

/** The factor for a body size in px, kept within reason. A probe that read nothing gives 1. */
export function textScale(body: number): number {
  if (!Number.isFinite(body) || body <= 0) return 1
  return Math.min(MOST, Math.max(LEAST, Math.round((body / IOS_BODY) * 1000) / 1000))
}

/** Starts following the system's text size, where only `-apple-system-body` tells it (iPhone, iPad). */
export function followTextSize(root: HTMLElement = document.documentElement): void {
  if (typeof CSS === 'undefined' || !CSS.supports('font', '-apple-system-body') || !matchMedia('(pointer: coarse)').matches) return
  const probe = document.createElement('span')
  probe.dataset.textProbe = ''
  probe.setAttribute('aria-hidden', 'true')
  probe.textContent = 'Aa'
  const medium = document.createElement('span')
  medium.dataset.mediumProbe = ''
  medium.setAttribute('aria-hidden', 'true')
  document.body.append(probe, medium)
  const read = (): void => {
    // A browser that already scales `medium` with the system (the text-scale switch) needs no help:
    // multiplying again would count the setting twice.
    if (parseFloat(getComputedStyle(medium).fontSize) !== 16) return void root.style.removeProperty('--text-scale')
    const k = textScale(parseFloat(getComputedStyle(probe).fontSize))
    if (k === 1) root.style.removeProperty('--text-scale')
    else root.style.setProperty('--text-scale', String(k))
  }
  read()
  // The setting can change while the app is open (Control Center's Text Size) or in the background.
  new ResizeObserver(read).observe(probe)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && read())
}
