import { type ProviderPresetSummary } from '@/lib/provider-presets'
import { type UpstreamBalanceSnapshot } from './channel-health'
import { http } from './client'
import { segment, type JsonObject } from './shared'

export type ProviderPresetItem = ProviderPresetSummary & {
  digest?: string
}

export type ChannelRoutingPolicy = {
  zdr?: boolean
  region?: string
  data_collection?: 'allow' | 'deny'
  quantization?: string
  tags?: string[]
  [key: string]: unknown
}

export type ChannelSoftBudgetWindow = 'DAILY' | 'MONTHLY'

export type Channel = {
  id: string
  name: string
  provider_preset: string
  base_url: string
  routing_policy: ChannelRoutingPolicy
  cost_multiplier_bps: number
  soft_budget_usd_atoms: string | null
  soft_budget_currency?: string
  soft_budget_window: ChannelSoftBudgetWindow | null
  upstream_balance_snapshot?: UpstreamBalanceSnapshot | null
  priority: number
  weight: number
  enabled: boolean
  auto_disabled_reason: string | null
  created_at: string
}

export type CreateChannelInput = {
  name: string
  provider_preset: string
  base_url: string
  routing_policy?: ChannelRoutingPolicy
  cost_multiplier_bps?: number
  soft_budget_usd_atoms?: string | null
  soft_budget_currency?: string
  soft_budget_window?: ChannelSoftBudgetWindow | null
  priority?: number
  weight?: number
  enabled?: boolean
}

export type UpdateChannelInput = Partial<CreateChannelInput> & {
  auto_disabled_reason?: string | null
}

export type ChannelKey = {
  id: string
  channel_id: string
  label: string
  secret_hint: string
  weight: number
  enabled: boolean
  cooldown_until: string | null
  consecutive_failures: number
  last_error_code: string | null
  created_at: string
}

export type CreateChannelKeyInput = {
  label: string
  secret: string
  weight?: number
  enabled?: boolean
}

export type UpdateChannelKeyInput = {
  label?: string
  secret?: string
  weight?: number
  enabled?: boolean
  clear_cooldown?: boolean
}

export const channelsApi = {
  listPresets: () =>
    http.get<{ items: ProviderPresetItem[]; total: number }>(
      '/providers/presets'
    ),
  list: () => http.get<{ items: Channel[] }>('/channels'),
  create: (body: CreateChannelInput) =>
    http.post<{ channel: Channel }>('/channels', body),
  update: (channelId: string, body: UpdateChannelInput) =>
    http.patch<{ channel: Channel }>(`/channels/${segment(channelId)}`, body),
  remove: (channelId: string) =>
    http.delete<{ deleted: boolean }>(`/channels/${segment(channelId)}`),
  listKeys: (channelId: string) =>
    http.get<{ items: ChannelKey[] }>(`/channels/${segment(channelId)}/keys`),
  createKey: (channelId: string, body: CreateChannelKeyInput) =>
    http.post<{ channel_key: ChannelKey }>(
      `/channels/${segment(channelId)}/keys`,
      body
    ),
  updateKey: (channelId: string, keyId: string, body: UpdateChannelKeyInput) =>
    http.patch<{ channel_key: ChannelKey }>(
      `/channels/${segment(channelId)}/keys/${segment(keyId)}`,
      body
    ),
  deleteKey: (channelId: string, keyId: string) =>
    http.delete<{ deleted: boolean }>(
      `/channels/${segment(channelId)}/keys/${segment(keyId)}`
    ),
}

export type ChannelExtraConfig = JsonObject
