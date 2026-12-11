import type {
  SupplierReceiptReview,
  SupplierReceiptDecision,
} from '@gateway/contracts/supplier-receipt-review'
import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject, type SyncedRow } from './shared'

export type UpstreamState = 'ACTIVE' | 'DISABLED' | 'RECONCILE_REQUIRED'

type ProviderBalanceView = {
  channel_id: string
  amount: string
  unit: string
  observed_at: string
}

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
  enabled_channel_count?: number
  onboarding_pending?: boolean
  onboarding_verified?: boolean
  balances?: UpstreamBalance[]
  accounting?: {
    receipts_pending: number
    receipts_review: number
    observations: Array<{
      channel_id: string
      amount: string | null
      unit: string | null
      observed_at: string | null
      attempted_at: string
      error_code: string | null
      stale: boolean
    }>
  }
}

export type Channel = SyncedRow & {
  id: string
  accountId: string
  account_name?: string | null
  route_count?: number
  name: string
  adapterVersionId: string
  providerBindingRevision: number
  baseUrl: string
  keyHint: string | null
  secretSyncPending: boolean
  rpm: number
  concurrency: number
  state: 'DRAFT' | 'ACTIVE' | 'PAUSED'
  pendingState?: 'ACTIVE' | 'PAUSED' | null
  connectionRevision: number
  verifiedConnectionRevision: number | null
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
  base_url: string
  api_key?: string
  rpm: number
  concurrency: number
  routing_policy: JsonObject
  adapter_config: JsonObject
}

export type AccountingConnection = {
  id: string
  account_id: string
  channel_id: string
  revision: number
  active: boolean
  receipts_pending?: number
  receipts_review?: number
  receipts_archived?: number
  import_currency?: string | null
  poll_status?: 'READY' | 'OK' | 'FAILED' | null
  poll_error?: string | null
  poll_attempted_at?: string | null
  poll_succeeded_at?: string | null
  balance?: (JsonObject & { auth?: { scheme: string } }) | null
  webhook?: JsonObject | null
  poll?: JsonObject | null
}

export const upstreamApi = {
  listSupplierReceiptReview: (
    accountId: string,
    id: string,
    offset: number,
    status: SupplierReceiptReview['status']
  ) =>
    http.get<{ items: SupplierReceiptReview[]; next_offset: number | null }>(
      `/upstream-accounts/${segment(accountId)}/accounting-connections/${segment(id)}/review`,
      { offset, status }
    ),
  decideSupplierReceipt: (
    accountId: string,
    id: string,
    decision: SupplierReceiptDecision
  ) =>
    http.post<{ status: 'decided'; receipt_status: string }>(
      `/upstream-accounts/${segment(accountId)}/accounting-connections/${segment(id)}/review`,
      decision
    ),
  listAccountingConnections: (accountId: string) =>
    http.get<{ items: AccountingConnection[] }>(
      `/upstream-accounts/${segment(accountId)}/accounting-connections`
    ),
  publishAccountingConnection: (
    accountId: string,
    id: string,
    body: JsonObject
  ) =>
    http.put<{ id: string; revision: number }>(
      `/upstream-accounts/${segment(accountId)}/accounting-connections/${segment(id)}`,
      body
    ),
  testAccountingConnection: (accountId: string, id: string, body: JsonObject) =>
    http.post<{
      balance_check?: { amount?: string; unit?: string; error?: string }
      poll_check?: {
        status?: string
        mapped_rows?: number
        verdict?: string
        error?: string
      }
      webhook_check?: {
        credential: string
        signature?: string
        receipt?: JsonObject
        error?: string
      }
    }>(
      `/upstream-accounts/${segment(accountId)}/accounting-connections/${segment(id)}/test`,
      body
    ),
  importSupplierReceipts: (accountId: string, id: string, body: JsonObject) =>
    http.post<{ results: { evidence_ref: string; status: string }[] }>(
      `/upstream-accounts/${segment(accountId)}/accounting-connections/${segment(id)}/import`,
      body
    ),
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
  getProviderBalance: (id: string, channelId: string, signal: AbortSignal) =>
    http.get<ProviderBalanceView>(
      `/upstream-accounts/${segment(id)}/provider-balance`,
      { channel_id: channelId },
      { signal }
    ),
  listChannels: (
    query: PageQuery & {
      search?: string
      account_id?: string
      adapter_version_id?: string
      state?: string
    }
  ) => http.get<OffsetPage<Channel>>('/channels', query),
  getChannelHealth: () =>
    http.get<{ channels: ChannelHealth[]; total_channels?: number }>(
      '/channels/health'
    ),
  createChannel: (
    body: ChannelInput & {
      adapter_version_id: string
    }
  ) => http.post<Channel>('/channels', body),
  updateChannel: (
    id: string,
    body: Partial<ChannelInput> & {
      state?: 'ACTIVE' | 'PAUSED'
      expected_connection_revision?: number
    }
  ) => http.patch<Channel>(`/channels/${segment(id)}`, body),
}
