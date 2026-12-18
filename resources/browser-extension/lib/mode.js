// How this browser takes agents' input, and what the agent and the person are told about it. Pure:
// no chrome.* here, so Switchboard's tests run it as it is.

/**
 * auto: real browser input where Chrome allows it, else page scripts, and the answer says which.
 * direct: real browser input or nothing; when another extension is in the way, it says which one.
 * compatible: page scripts only, never the debugger.
 */
export const MODES = ['auto', 'direct', 'compatible']
export const DEFAULT_MODE = 'auto'

export const modeOf = (v) => (MODES.includes(v) ? v : DEFAULT_MODE)

/** “Coupon Helper”, “Price Tracker” and “Wallet Extension”; an extension Chrome gave no name for goes by its id. */
export function nameList(blockers) {
  const names = [...new Set(blockers.map((b) => (b.name ? `“${b.name}”` : `the extension with ID ${b.id}`)))]
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')
}

/** What the person changes to let Direct in. Switchboard never changes another extension itself. */
export function howToFix(blockers) {
  const which = blockers.length === 1 ? nameList(blockers) : blockers.length ? 'each of them' : 'the extension that adds something to this page'
  return `In chrome://extensions, open Details for ${which}, set Site access to “On click” (or “On specific sites”, without this one), then reload the page.`
}

const inTheWay = (blockers) => (blockers.length ? `${nameList(blockers)} ${blockers.length === 1 ? 'has' : 'have'} a frame in this page` : 'Another extension has a frame in this page (Switchboard couldn’t tell which one)')

/** Direct was asked for and Chrome refused: nothing was done, and this is why and what helps. */
export function directBlocked(blockers) {
  return `Nothing was done. This browser is set to Direct, and Chrome doesn’t allow real input here: ${inTheWay(blockers)}. Tell the person: ${howToFix(blockers)} Or they can choose Automatic in the Switchboard extension. Reading the page still works.`
}

/** Said with anything done through page scripts, so the agent knows what the site saw. */
export function scriptNote(mode, blockers) {
  const saw = 'this ran as a page script, which the site can tell from a person’s input'
  if (mode === 'compatible') return `This browser is set to Compatible, so ${saw}.`
  return `${inTheWay(blockers)}, so Chrome didn’t allow real input and ${saw}. For real input: ${howToFix(blockers)}`
}

/** Without the debugger Chrome only pictures the tab on screen, and the agent's is in the background. */
export function shotRefused(mode, blockers) {
  const read = 'Read the page with switchboard_browser_snapshot or switchboard_browser_text instead'
  const why = mode === 'compatible' ? 'This browser is set to Compatible' : inTheWay(blockers)
  const fix = mode === 'compatible' ? 'choose Automatic or Direct in the Switchboard extension' : howToFix(blockers)
  return `${why}, so Chrome only lets Switchboard picture a tab that is on screen, and this one isn’t. ${read}. For a picture, ask the person to bring this tab to the front, or to do this: ${fix}`
}

/**
 * Chrome's answer when the debugger can't be used on a tab because another extension has a frame in
 * the page (a shopping, password or wallet helper): attaching is refused, or an attached session is
 * dropped the moment such a frame loads. It checks every frame under the tab (Chromium's
 * debugger_api.cc, ExtensionMayAttachToRenderFrameHost), so no target or filter gets around it.
 */
export function debuggerBlocked(message) {
  return /chrome-extension:\/\/ URL of different extension|Debugger is not attached|Detached while handling command/i.test(String(message ?? ''))
}
