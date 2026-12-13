/** The whole demo workspace: lines in four projects, each in a believable state. */
export async function workspace(hub, { codex = 'shop-codex-busy', claude = 'shop-claude' } = {}) {
  const L = {}
  L.docs = await hub.line('gemini', 'atlas-docs', 'docs-gemini')
  L.notes = await hub.line('claude', 'field-notes', 'notes-claude')
  L.webhooks = await hub.line('opencode', 'tide-api', 'api-opencode')
  L.api = await hub.line('claude', 'tide-api', 'api-claude')
  L.codex = await hub.line('codex', 'lantern-shop', codex)
  L.claude = await hub.line('claude', 'lantern-shop', claude)
  return L
}
