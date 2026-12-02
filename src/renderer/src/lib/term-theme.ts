import type { ITheme } from '@xterm/xterm'
import type { Theme } from './theme'

// Neutral glass, ANSI colours tuned to sit on it; the cursor is the flame.
const DARK: ITheme = {
  background: '#000000',
  foreground: '#e5e5e5',
  cursor: '#f97316',
  cursorAccent: '#000000',
  selectionBackground: 'rgba(249, 115, 22, 0.28)',
  selectionInactiveBackground: 'rgba(249, 115, 22, 0.14)',
  scrollbarSliderBackground: 'rgba(163, 163, 163, 0.18)',
  scrollbarSliderHoverBackground: 'rgba(163, 163, 163, 0.32)',
  scrollbarSliderActiveBackground: 'rgba(163, 163, 163, 0.45)',
  black: '#262626',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#d4d4d4',
  brightBlack: '#737373',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#fafafa'
}

const LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#171717',
  cursor: '#ea580c',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(234, 88, 12, 0.2)',
  selectionInactiveBackground: 'rgba(234, 88, 12, 0.1)',
  scrollbarSliderBackground: 'rgba(115, 115, 115, 0.2)',
  scrollbarSliderHoverBackground: 'rgba(115, 115, 115, 0.34)',
  scrollbarSliderActiveBackground: 'rgba(115, 115, 115, 0.48)',
  black: '#171717',
  red: '#dc2626',
  green: '#15803d',
  yellow: '#a16207',
  blue: '#1d4ed8',
  magenta: '#9333ea',
  cyan: '#0e7490',
  white: '#a3a3a3',
  brightBlack: '#525252',
  brightRed: '#ef4444',
  brightGreen: '#16a34a',
  brightYellow: '#ca8a04',
  brightBlue: '#2563eb',
  brightMagenta: '#a855f7',
  brightCyan: '#0891b2',
  // TUIs paint "bright white" as emphasis; on a white screen it has to stay readable.
  brightWhite: '#0a0a0a'
}

export const termTheme = (t: Theme): ITheme => (t === 'dark' ? DARK : LIGHT)

export const TERM_FONT = "'JetBrains Mono Variable', 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace"
