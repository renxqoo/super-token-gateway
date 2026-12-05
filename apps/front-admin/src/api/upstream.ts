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
  balances?: UpstreamBalance[]
}

export type Channel = SyncedRow & {
  id: string
  accountId: string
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

export type ChannelHealth = {
  channel_id: string
  state: 'CLOSED' | 'OPEN' | 'HALF_OPEN'
  consecutive_failures: number
  ewma_latency_ms: number | null
  probe_in_flight: boolean
  backoff_level: number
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
  listAccounts: (query: PageQuery) =>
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
  listChannels: (query: PageQuery) =>
    http.get<OffsetPage<Channel>>('/channels', query),
  getChannelHealth: () =>
    http.get<{ channels: ChannelHealth[]; total_channels?: number }>(
      '/channels/health'
    ),
  createChannel: (body: ChannelInput & { provider_plugin_id?: string }) =>
    http.post<Channel>('/channels', body),
  updateChannel: (id: string, body: Partial<ChannelInput>) =>
    http.patch<Channel>(`/channels/${segment(id)}`, body),
}
