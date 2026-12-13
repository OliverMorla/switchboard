import { loadFont } from '@remotion/fonts'
import { Easing, staticFile } from 'remotion'

// Tailwind neutral, black and white only. The app and its logo keep their own orange.
export const C = { black: '#000000', n950: '#0a0a0a', n900: '#171717', n800: '#262626', n700: '#404040', n500: '#737373', n400: '#a3a3a3', n200: '#e5e5e5', n50: '#fafafa', white: '#ffffff' }
export const SANS = 'Inter', MONO = 'JetBrains Mono'
void loadFont({ family: SANS, url: staticFile('fonts/inter.woff2'), weight: '100 900' })
void loadFont({ family: MONO, url: staticFile('fonts/jetbrains-mono.woff2'), weight: '100 800' })

/** Moves between two places; settles without a bounce. */
export const GLIDE = Easing.bezier(0.7, 0, 0.2, 1)
/** Arrivals. */
export const SETTLE = Easing.bezier(0.16, 1, 0.3, 1)
export const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const
