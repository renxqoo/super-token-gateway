import { http } from './client'

export type SecretMaskView = {
  configured: boolean
  masked: string
}

export type AdminSystemSetting = {
  namespace: string
  key: string
  title: string
  description: string
  enabled: boolean
  config: Record<string, unknown>
  secrets: Record<string, SecretMaskView>
  version: number
  source: 'db' | 'env_fallback' | 'default'
  updated_at: string | null
  updated_by: string | null
  callback_path?: string
  webhook_path?: string
}

export type SaveSystemSettingInput = {
  enabled: boolean
  config: Record<string, unknown>
  secrets?: Record<string, string | null | undefined>
  expected_version?: number
}

export type TestSystemSettingResult = {
  ok: boolean
  latency_ms: number
  message: string
  details?: Record<string, unknown>
}

export const systemSettingsApi = {
  list: () => http.get<{ items: AdminSystemSetting[] }>('/system-settings'),
  get: (namespace: string, key: string) =>
    http.get<AdminSystemSetting>(
      `/system-settings/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}`
    ),
  save: (namespace: string, key: string, body: SaveSystemSettingInput) =>
    http.put<AdminSystemSetting>(
      `/system-settings/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}`,
      body
    ),
  test: (
    namespace: string,
    key: string,
    draft?: Partial<Omit<SaveSystemSettingInput, 'expected_version'>>
  ) =>
    http.post<TestSystemSettingResult>(
      `/system-settings/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}/test`,
      draft ?? {}
    ),
}
