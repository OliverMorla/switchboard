import { useStore } from './store'

/**
 * Opening the setup guide, and where Chrome's extension stands. Kept apart from the guide itself
 * (SetupGuide.tsx, GuideBody.tsx) so the top bar and palette can use them without loading it.
 */

/**
 * Open the setup guide. `first`: on a new computer, where the agents' installs come after it.
 * `at`: the step to open on (its id in GuideBody.tsx).
 */
export const openGuide = (first = false, at?: string): void => useStore.setState({ settings: null, palette: null, guide: { first, at } })

/** Just the Chrome extension's install, on its own. */
export const openChromeSetup = (): void => useStore.setState({ settings: null, palette: null, guide: { first: false, at: 'chrome', only: true } })

export { chromeState, needsReload, newer, type ChromeStage } from '@shared/chrome-ext'
