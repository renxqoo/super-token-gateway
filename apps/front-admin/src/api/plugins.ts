import { http } from './client'
import { segment, type ConfigNode, type JsonObject } from './shared'

export type PluginCapability = 'CONTENT' | 'PROVIDER' | 'TOKENIZER'
type PluginKind = 'WASM' | 'WEBHOOK' | 'DECLARATIVE'

export type Plugin = {
  id: string
  name: string
  version: string
  capability: PluginCapability
  kind: PluginKind
  digest: string
  webhook_config: JsonObject | null
  provider_config: JsonObject | null
  signature: string | null
  signing_key_id: string | null
  manifest: JsonObject
  enabled: boolean
  builtin: boolean
  created_at: string
}

export type BuiltinPlugin = {
  name: string
  version: string
  capability: PluginCapability
  kind: PluginKind
  description: string
  digest: string
  manifest: JsonObject
  provider_config?: JsonObject
}

export type PluginInput = {
  id?: string
  name: string
  version: string
  capability: PluginCapability
  kind: PluginKind
  wasm_bytes_base64?: string
  webhook_config?: JsonObject
  provider_config?: JsonObject
  signature?: string
  signing_key_id?: string
  manifest: JsonObject
}

type InstallBuiltinInput = {
  signature?: string
  signing_key_id?: string
  manifest?: JsonObject
  provider_config?: JsonObject
}

export type PluginReleaseInput = {
  id: string
  expected_epoch: number
  targets: JsonObject[]
  samples: JsonObject
}

export type PluginReleaseResult = {
  id: string
  actor: string
  config_epoch: number
  expected_nodes: string[]
  local_applied_epoch: number
  nodes: ConfigNode[]
  changes: JsonObject[]
  rollback_of: string | null
  channel_bindings: JsonObject[]
}

export const pluginsApi = {
  list: (capability?: PluginCapability) =>
    http.get<{ items: Plugin[] }>('/plugins', { capability }),
  listBuiltins: (capability?: PluginCapability) =>
    http.get<{ items: BuiltinPlugin[] }>('/plugins/builtins', { capability }),
  installBuiltin: (name: string, body: InstallBuiltinInput) =>
    http.post<Plugin>(`/plugins/builtins/${segment(name)}/install`, body),
  save: (body: PluginInput) => http.put<Plugin>('/plugins', body),
  validateRelease: (body: PluginReleaseInput) =>
    http.post<{ config_epoch: number; changes: JsonObject[] }>(
      '/plugin-releases/validate',
      body
    ),
  publishRelease: (body: PluginReleaseInput) =>
    http.post<PluginReleaseResult>('/plugin-releases', body),
  rollbackRelease: (
    releaseId: string,
    body: { id: string; expected_epoch: number; samples: JsonObject }
  ) =>
    http.post<PluginReleaseResult>(
      `/plugin-releases/${segment(releaseId)}/rollback`,
      body
    ),
  revoke: (pluginId: string, reason: string) =>
    http.post<JsonObject>(`/plugins/${segment(pluginId)}/revoke`, { reason }),
  previewProvider: (body: JsonObject) =>
    http.post<JsonObject>('/providers/preview', body),
}
