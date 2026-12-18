import type { Profile, RemoteModel, ServedModel } from '../../shared/protocol'

/**
 * Models served from another machine (LM Studio on the Mac Studio, Ollama on the desktop…),
 * reached over Tailscale. A remote line is an OpenCode line whose provider points there; the
 * config travels in OPENCODE_CONFIG_CONTENT, so the user's own OpenCode settings stay as they are.
 */

export const REMOTE_PROVIDER = 'switchboard-remote'

/** `mac:1234`, `http://host:1234/`, `http://host:1234/v1` → `http://host:1234/v1`. */
export function normalizeRemoteUrl(input: string): string | null {
  let s = input.trim()
  if (!s) return null
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.username || u.password || u.search || u.hash) return null
  const path = u.pathname.replace(/\/+$/, '')
  return `${u.protocol}//${u.host}${path.endsWith('/v1') ? path : `${path}/v1`}`
}

/** Models from `/v1/models`, with context and load state from LM Studio's `/api/v0/models` when present. */
export function parseRemoteModels(v1: unknown, lmstudio?: unknown): { id: string; context?: number; loaded?: boolean }[] {
  const ids = Array.isArray((v1 as { data?: unknown })?.data) ? (v1 as { data: { id?: unknown }[] }).data.map((m) => m.id).filter((x): x is string => typeof x === 'string') : []
  const extra = new Map<string, { context?: number; loaded?: boolean; type?: string }>()
  if (Array.isArray((lmstudio as { data?: unknown })?.data))
    for (const m of (lmstudio as { data: Record<string, unknown>[] }).data)
      if (typeof m.id === 'string')
        extra.set(m.id, {
          context: typeof m.loaded_context_length === 'number' ? m.loaded_context_length : typeof m.max_context_length === 'number' ? m.max_context_length : undefined,
          loaded: m.state === 'loaded',
          type: typeof m.type === 'string' ? m.type : undefined
        })
  return ids
    .filter((id) => !/embed/i.test(id) && extra.get(id)?.type !== 'embeddings')
    .map((id) => ({ id, context: extra.get(id)?.context, loaded: extra.get(id)?.loaded }))
}

/**
 * The chat models a server has. LM Studio's own list (`/api/v1/models`) has their real names and
 * tells a model from the nickname it was loaded under; others only give ids.
 */
export function servedModels(native: unknown, v1: unknown, v0?: unknown): ServedModel[] {
  const list = (native as { models?: unknown })?.models
  if (!Array.isArray(list)) return parseRemoteModels(v1, v0).map((m) => ({ id: m.id, name: m.id, ...(m.context && { context: m.context }), ...(m.loaded !== undefined && { loaded: m.loaded }) }))
  return (list as { type?: unknown; key?: unknown; display_name?: unknown; max_context_length?: unknown; loaded_instances?: { id?: unknown; config?: { context_length?: unknown } }[] }[])
    .filter((m) => m.type === 'llm' && typeof m.key === 'string')
    .map((m) => {
      const on = Array.isArray(m.loaded_instances) ? m.loaded_instances[0] : undefined
      const max = typeof m.max_context_length === 'number' ? m.max_context_length : LOAD_CONTEXT
      const context = on ? on.config?.context_length : Math.min(max, LOAD_CONTEXT)
      return {
        id: m.key as string,
        name: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim().slice(0, 60) : (m.key as string),
        loaded: !!on,
        ...(typeof context === 'number' && { context }),
        ...(typeof on?.id === 'string' && on.id !== m.key && { as: on.id })
      }
    })
}

/** Context a model is loaded with from here: enough for an agent, without filling the machine's memory. */
export const LOAD_CONTEXT = 65536

/** Which model on the server a saved one means, by its id or the nickname it's loaded under. */
export const servedAs = (served: ServedModel[], model: string): ServedModel | undefined => served.find((m) => m.id === model) ?? served.find((m) => m.as === model)

/**
 * Bring one person's agents in line with what a server has: real names and context, and an agent for
 * every model. A saved name the server no longer knows was a nickname: LM Studio answers those with
 * the loaded model, so that's the one it means. `offered` remembers every model that got an agent, so
 * one you remove stays away. Returns null when nothing changes.
 */
export function syncRemotes(profiles: Profile[], offered: string[], url: string, served: ServedModel[]): { profiles: Profile[]; offered: string[]; fixed: string[]; added: string[] } | null {
  const first = profiles.find((p) => p.remote?.url === url)
  if (!first || !served.length) return null
  const fixed: string[] = []
  const added: string[] = []
  const tag = (m: ServedModel): string => `remote:${url}|${m.id}`
  const has = (list: Profile[], m: ServedModel): boolean => list.some((p) => p.remote?.url === url && servedAs(served, p.remote.model) === m)
  const loaded = served.filter((m) => m.loaded)
  let next = profiles.map((p) => {
    if (p.remote?.url !== url) return p
    const m = servedAs(served, p.remote.model) ?? (loaded.length === 1 && !has(profiles, loaded[0]!) ? loaded[0] : undefined)
    if (!m) return p
    const remote = { ...p.remote, model: m.id, title: m.name, ...(m.loaded && m.context ? { context: m.context } : {}) }
    if (p.remote.model !== m.id) fixed.push(`@${p.name}: ${p.remote.model} → ${m.name}`)
    return JSON.stringify(remote) === JSON.stringify(p.remote) ? p : { ...p, remote }
  })
  const known = new Set(offered)
  const ids = new Set(next.map((p) => p.id))
  for (const m of served.slice(0, 12)) {
    if (known.has(tag(m))) continue
    known.add(tag(m))
    if (has(next, m) || next.length >= 40) continue
    const base = `remote-${m.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28)}`
    let id = base
    for (let i = 2; ids.has(id); i++) id = `${base}-${i}`
    ids.add(id)
    const { args: _a, ...like } = first
    next = [...next, { ...like, id, name: m.name.slice(0, 40), args: [], remote: { url, model: m.id, title: m.name, ...(m.context ? { context: m.context } : {}), ...(first.remote!.label ? { label: first.remote!.label } : {}) } }]
    added.push(m.name)
  }
  if (known.size === offered.length && next.every((p, i) => p === profiles[i])) return null
  return { profiles: next, offered: [...known], fixed, added }
}

/**
 * What a remote line adds at launch: the provider, and the model to pick. The model goes in the
 * config only: OpenCode 2 has no `-m` on its main command and exits when it gets one. While it
 * starts, OpenCode 2 offers the model used last, so only this provider is allowed: an early message
 * fails instead of going to a cloud model, and titles are written by the remote model too.
 */
export function remoteLaunch(remote: RemoteModel, o: { /** See ServedModel. */ as?: string; /** Names this line's chats may have saved the model under. */ was?: string[] } = {}): { config: Record<string, unknown> } {
  const context = remote.context && remote.context > 0 ? remote.context : 32768
  const name = remote.title ?? remote.model
  const model = { ...(o.as && o.as !== remote.model && { id: o.as }), name: remote.label ? `${name} (${remote.label})` : name, limit: { context, output: Math.min(16384, Math.floor(context / 4)) } }
  return {
    config: {
      $schema: 'https://opencode.ai/config.json',
      provider: {
        [REMOTE_PROVIDER]: {
          npm: '@ai-sdk/openai-compatible',
          name: remote.label ? `Switchboard · ${remote.label}` : 'Switchboard remote',
          options: { baseURL: remote.url },
          models: Object.fromEntries([remote.model, ...(o.was ?? [])].map((k) => [k, k === remote.model ? model : { ...model, id: o.as ?? remote.model }]))
        }
      },
      model: `${REMOTE_PROVIDER}/${remote.model}`,
      small_model: `${REMOTE_PROVIDER}/${remote.model}`,
      enabled_providers: [REMOTE_PROVIDER]
    }
  }
}

/** A saved `remote` field, cleaned; undefined when it isn't usable. */
export function cleanRemote(r: unknown): RemoteModel | undefined {
  const o = r as Partial<RemoteModel> | undefined
  const url = typeof o?.url === 'string' ? normalizeRemoteUrl(o.url) : null
  const model = typeof o?.model === 'string' ? o.model.trim().slice(0, 200) : ''
  if (!url || !model || /[\s"'`$\\]/.test(model)) return undefined
  const context = typeof o?.context === 'number' && o.context >= 2048 && o.context <= 2_000_000 ? Math.round(o.context) : undefined
  const label = typeof o?.label === 'string' && o.label.trim() ? o.label.trim().slice(0, 40) : undefined
  const title = typeof o?.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 60) : undefined
  return { url, model, ...(context ? { context } : {}), ...(label ? { label } : {}), ...(title ? { title } : {}) }
}

/** A friendly place name from a URL: `mac-studio.tail…ts.net` → "mac-studio". */
export const remoteLabel = (url: string): string => {
  try {
    const h = new URL(url).hostname
    return /^\d+\.\d+\.\d+\.\d+$/.test(h) ? h : h.split('.')[0]!
  } catch {
    return 'remote'
  }
}

export const isRemoteProfile = (p: Profile): boolean => !!p.remote
