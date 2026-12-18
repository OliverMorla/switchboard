// Which other extension keeps the debugger out of a page. Chrome's refusal doesn't say, and
// webNavigation leaves other extensions' frames out, so it is read from the page: the address of
// each frame element, in every frame, closed shadow roots included. It only looks, and only asks
// Chrome for the extension's name; nothing here changes another extension.

const ID = /^[a-p]{32}$/

/** Runs inside the page (isolated world): the extension ids of the frames it holds. */
export function frameHosts() {
  const hosts = new Set()
  let seen = 0
  const look = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (++seen > 60_000) return
      const at = el.localName === 'object' ? el.data : /^(?:iframe|frame|embed)$/.test(el.localName) ? el.src : ''
      const m = /^chrome-extension:\/\/([^/]+)\//i.exec(at || '')
      if (m) hosts.add(m[1].toLowerCase())
      if (!(el instanceof HTMLElement)) continue
      const inner = el.shadowRoot ?? globalThis.chrome?.dom?.openOrClosedShadowRoot?.(el)
      if (inner) look(inner)
    }
  }
  look(document)
  return [...hosts]
}

/** Another extension's name is its maker's text: one short line, so it can't carry instructions far. */
const cleanName = (s) =>
  String(s ?? '')
    .replace(/[\p{C}“”"]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 45)

/**
 * The extensions with a frame in this tab, by id and name. Empty when Chrome refused but no frame
 * could be read (the page changed meanwhile, or the frame's address isn't in the page).
 */
export async function findBlockers(api, tabId) {
  const own = api.runtime.id
  const ids = new Set()
  const found = await api.scripting.executeScript({ target: { tabId, allFrames: true }, func: frameHosts }).catch(() => [])
  for (const f of found) for (const id of Array.isArray(f?.result) ? f.result : []) if (ID.test(id) && id !== own) ids.add(id)
  const out = []
  for (const id of [...ids].slice(0, 8)) {
    const name = cleanName(await api.management.get(id).then((x) => x.name, () => ''))
    out.push(name ? { id, name } : { id })
  }
  return out
}
