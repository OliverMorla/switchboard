import type { Profile, RemoteModel } from '../../shared/protocol'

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
 * What a remote line adds at launch: the provider, and the model to pick. The model goes in the
 * config only: OpenCode 2 has no `-m` on its main command and exits when it gets one. While it
 * starts, OpenCode 2 offers the model used last, so only this provider is allowed: an early message
 * fails instead of going to a cloud model, and titles are written by the remote model too.
 */
export function remoteLaunch(remote: RemoteModel): { config: Record<string, unknown> } {
  const context = remote.context && remote.context > 0 ? remote.context : 32768
  return {
    config: {
      $schema: 'https://opencode.ai/config.json',
      provider: {
        [REMOTE_PROVIDER]: {
          npm: '@ai-sdk/openai-compatible',
          name: remote.label ? `Switchboard · ${remote.label}` : 'Switchboard remote',
          options: { baseURL: remote.url },
          models: { [remote.model]: { name: remote.label ? `${remote.model} (${remote.label})` : remote.model, limit: { context, output: Math.min(16384, Math.floor(context / 4)) } } }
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
  return { url, model, ...(context ? { context } : {}), ...(label ? { label } : {}) }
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
