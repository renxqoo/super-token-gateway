import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject, type SyncedRow } from './shared'

export type UpstreamState = 'ACTIVE' | 'DISABLED' | 'RECONCILE_REQUIRED'

export type UpstreamBalance = {
  currency: string
  balance_atoms: string
  reserved_atoms: string
  spent_atoms: string
}

export type UpstreamAccount = SyncedRow & {
  id: string
  name: string
  state: UpstreamState
  console_state?: UpstreamState
  gateway_state?: UpstreamState
  channel_count?: number
  balances?: UpstreamBalance[]
}

export type Channel = SyncedRow & {
  id: string
  accountId: string
  account_name?: string | null
  route_count?: number
  name: string
  kind: string
  providerPluginId: string | null
  providerBindingRevision: number
  baseUrl: string
  keyHint: string | null
  secretSyncPending: boolean
  rpm: number
  concurrency: number
  enabled: boolean
  routingPolicy: JsonObject
  adapterConfig: JsonObject
}

export type ChannelRuntimeOverrideMode = 'NORMAL' | 'DRAINED' | 'DEWEIGHTED'

export type ChannelRuntimeOverride = {
  channel_id: string
  mode: ChannelRuntimeOverrideMode
  weight_factor: number
  reason: string | null
  expires_at: string | null
  updated_by: string | null
  updated_at: string
}

type ChannelHealthTrack = {
  track: string
  remaining_ms: number
}

export type ChannelHealth = {
  channel_id: string
  state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' | 'SLOW_START'
  consecutive_failures: number
  ewma_latency_ms: number | null
  ewma_tokens_per_sec?: number | null
  latency_p50_ms?: number | null
  latency_p75_ms?: number | null
  latency_p90_ms?: number | null
  latency_p95_ms?: number | null
  latency_p99_ms?: number | null
  tps_p50?: number | null
  tps_p75?: number | null
  tps_p90?: number | null
  tps_p99?: number | null
  in_flight?: number
  concurrency_utilization?: number
  open_until_ms?: number
  cooldown_until_ms?: number
  open_remaining_ms?: number
  cooldown_remaining_ms?: number
  cooldown_reason?: string | null
  active_tracks?: ChannelHealthTrack[]
  window_success_rate?: number | null
  window_samples?: number
  complete_rate_60s?: number | null
  slow_start_ratio?: number
  slow_start_remaining_ms?: number
  probe_in_flight: boolean
  backoff_level: number
  runtime_override?: ChannelRuntimeOverride | null
}

export type ChannelInput = {
  account_id: string
  name: string
  kind: string
  base_url: string
  api_key?: string
  rpm: number
  concurrency: number
  enabled: boolean
  routing_policy: JsonObject
  adapter_config: JsonObject
}

export const upstreamApi = {
  listAccounts: (query: PageQuery & { search?: string; state?: string }) =>
    http.get<
      OffsetPage<UpstreamAccount> & { gateway_state_available: boolean }
    >('/upstream-accounts', query),
  createAccount: (body: { name: string; state: UpstreamState }) =>
    http.post<UpstreamAccount>('/upstream-accounts', body),
  updateAccount: (
    id: string,
    body: {
      name?: string
      state?: UpstreamState
      expected_state?: UpstreamState
    }
  ) => http.patch<UpstreamAccount>(`/upstream-accounts/${segment(id)}`, body),
  rechargeAccount: (
    id: string,
    body: {
      currency: string
      external_ref: string
      amount_decimal: string
      reason?: string
    }
  ) =>
    http.post<JsonObject>(`/upstream-accounts/${segment(id)}/recharges`, body),
  adjustAccount: (
    id: string,
    body: {
      currency: string
      external_ref: string
      delta_decimal: string
      allow_negative: boolean
      reason: string
    }
  ) =>
    http.post<JsonObject>(
      `/upstream-accounts/${segment(id)}/adjustments`,
      body
    ),
  getBalance: (id: string, currency: string) =>
    http.get<UpstreamBalance>(`/upstream-accounts/${segment(id)}/balance`, {
      currency,
    }),
  listBalances: (id: string) =>
    http.get<{ items: UpstreamBalance[] }>(
      `/upstream-accounts/${segment(id)}/balances`
    ),
  listChannels: (
    query: PageQuery & {
      search?: string
      account_id?: string
      kind?: string
      enabled?: string
    }
  ) => http.get<OffsetPage<Channel>>('/channels', query),
  getChannelHealth: () =>
    http.get<{ channels: ChannelHealth[]; total_channels?: number }>(
      '/channels/health'
    ),
  createChannel: (body: ChannelInput & { provider_plugin_id?: string }) =>
    http.post<Channel>('/channels', body),
  updateChannel: (id: string, body: Partial<ChannelInput>) =>
    http.patch<Channel>(`/channels/${segment(id)}`, body),
}
