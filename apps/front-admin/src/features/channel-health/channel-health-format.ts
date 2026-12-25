import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  resolveSettlementCurrency,
} from '@gateway/console-ui/lib/money'
import {
  type ChannelFailureBreakdown,
  type ChannelHealthEventType,
  type ChannelHealthStatus,
  type ChannelHealthStatusSlotState,
  type ChannelHealthSummaryCounts,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
  type ChannelRouteHealthSlaItem,
  type UpstreamBalanceSnapshot,
} from '@/api/channel-health'

export type ModelFamilyKey = 'Claude' | 'GPT' | 'Gemini' | 'DeepSeek' | 'Other'
export type HealthSignalTone = 'green' | 'amber' | 'red' | 'neutral' | 'standby'
export type EffectiveChannelHealthStatus = ChannelHealthStatus | 'standby'

export function getChannelAttempts(
  item: Pick<ChannelHealthSummaryItem, 'attempts_total' | 'metrics'>
): number {
  return item.attempts_total ?? item.metrics.request_count
}

export function isChannelStandby(
  item: Pick<
    ChannelHealthSummaryItem,
    'enabled' | 'status' | 'keys' | 'attempts_total' | 'metrics'
  >
): boolean {
  return (
    item.enabled &&
    item.status === 'healthy' &&
    item.keys.cooled === 0 &&
    getChannelAttempts(item) === 0
  )
}

export function resolveEffectiveChannelStatus(
  item: Pick<
    ChannelHealthSummaryItem,
    'enabled' | 'status' | 'keys' | 'attempts_total' | 'metrics'
  >
): EffectiveChannelHealthStatus {
  return isChannelStandby(item) ? 'standby' : item.status
}

export function isRouteStandby(
  item: Pick<
    ChannelRouteHealthSlaItem,
    'enabled' | 'status' | 'keys' | 'attempts_total'
  >
): boolean {
  return (
    item.enabled &&
    item.status === 'healthy' &&
    item.keys.cooled === 0 &&
    item.attempts_total === 0
  )
}

const failureLabels: Record<
  keyof ChannelFailureBreakdown,
  { label: string; isClient: boolean }
> = {
  rate_limited_429: { label: '上游限流 (429)', isClient: false },
  upstream_5xx: { label: '上游服务异常 (5xx)', isClient: false },
  timeout: { label: '上游响应超时', isClient: false },
  connect_error: { label: '网络连接 / DNS 故障', isClient: false },
  auth_error: { label: '上游鉴权失败 (401/403)', isClient: false },
  stream_interrupted: { label: '流式传输中断', isClient: false },
  client_error: { label: '客户端请求错误 (4xx)', isClient: true },
  other_error: { label: '其他异常', isClient: false },
}

const failureKeys: (keyof ChannelFailureBreakdown)[] = [
  'rate_limited_429',
  'upstream_5xx',
  'timeout',
  'connect_error',
  'auth_error',
  'stream_interrupted',
  'other_error',
  'client_error',
]

const eventTypeLabels: Record<ChannelHealthEventType, string> = {
  PROBE_OK: '探活成功',
  PROBE_FAIL: '探活失败',
  CIRCUIT_OPEN: '触发熔断',
  CIRCUIT_RESET: '解除熔断',
  SOFT_BUDGET_DISABLED: '软预算停用',
  RUNTIME_OVERRIDE: '运行时覆盖',
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  return `${(value * 100).toFixed(1)}%`
}

export function formatLatencyMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(2)} s`
  }
  return `${Math.round(value)} ms`
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('en-US').format(value)
}

export function formatDurationMs(value: number | null | undefined): string {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    return '0s'
  }
  const totalSec = Math.ceil(value / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export function formatRefreshTimestamp(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '—'
  return formatDateTime(new Date(timestampMs).toISOString(), true)
}

export function computeRefreshCountdownSec(
  dataUpdatedAt: number,
  refreshMs: number | false,
  nowMs: number
): number | null {
  if (
    refreshMs === false ||
    !Number.isFinite(dataUpdatedAt) ||
    dataUpdatedAt <= 0
  ) {
    return null
  }
  const maxSec = Math.ceil(refreshMs / 1000)
  return Math.min(
    maxSec,
    Math.max(0, Math.ceil((dataUpdatedAt + refreshMs - nowMs) / 1000))
  )
}

export function formatStatusSlotRange(
  startIso: string,
  endIso: string,
  window: ChannelHealthWindow
): string {
  const start = formatDateTime(startIso)
  const end = formatDateTime(endIso)
  if (window === '7d') {
    return `${start.slice(5, 16)} – ${end.slice(5, 16)}`
  }
  return `${start.slice(11, 16)} – ${end.slice(11, 16)}`
}

export function statusSlotLabel(status: ChannelHealthStatusSlotState): string {
  switch (status) {
    case 'ok':
      return '健康'
    case 'degraded':
      return '降级'
    case 'outage':
      return '故障'
    default:
      return '无流量'
  }
}

export function healthEventTypeLabel(type: string): string {
  return (eventTypeLabels as Record<string, string>)[type] ?? type
}

export function inferModelFamily(
  model: string,
  providerPreset?: string | null
): ModelFamilyKey {
  const m = model.toLowerCase()
  if (m.includes('claude')) return 'Claude'
  if (m.includes('gemini')) return 'Gemini'
  if (m.includes('deepseek')) return 'DeepSeek'
  if (/\b(gpt|o1|o3|o4|chatgpt)\b/.test(m) || m.includes('gpt-')) return 'GPT'
  const p = (providerPreset ?? '').toLowerCase()
  if (p.includes('anthropic')) return 'Claude'
  if (p.includes('gemini') || p.includes('vertex')) return 'Gemini'
  if (p.includes('deepseek')) return 'DeepSeek'
  if (p.includes('openai') || p.includes('azure')) return 'GPT'
  return 'Other'
}

export function formatSubsidyLossByCurrency(
  byCurrency: Record<string, string> | null | undefined
): string {
  if (!byCurrency) return '0.00'
  const entries = Object.entries(byCurrency).filter(
    ([, atoms]) => atoms && atoms !== '0'
  )
  if (entries.length === 0) return '0.00'
  return entries
    .map(([currency, atoms]) =>
      formatCurrencyAtoms(atoms, resolveSettlementCurrency(currency))
    )
    .join(' · ')
}

export function formatBalanceSummary(
  snapshot: UpstreamBalanceSnapshot | null | undefined
): string | null {
  if (!snapshot) return null
  if (snapshot.status === 'ok') {
    if (snapshot.balances.length > 0) {
      return snapshot.balances
        .map((b) => `${b.total} ${b.currency}`)
        .join(' / ')
    }
    if (snapshot.balance && snapshot.currency) {
      return `${snapshot.balance} ${snapshot.currency}`
    }
  }
  return null
}

export function describeChannelRuntimeState(
  item: Pick<
    ChannelHealthSummaryItem,
    'status' | 'keys' | 'runtime_override' | 'auto_disabled_reason'
  >
): string {
  const parts: string[] = []
  if (item.auto_disabled_reason) {
    parts.push(`自动停用（${item.auto_disabled_reason}）`)
  }
  if (item.runtime_override) {
    const ov = item.runtime_override
    if (ov.forced_status === 'DRAINING') {
      parts.push(ov.reason ? `临时摘流（${ov.reason}）` : '临时摘流')
    } else if (ov.forced_status === 'DISABLED') {
      parts.push(ov.reason ? `临时停用（${ov.reason}）` : '临时停用')
    } else if (ov.weight_override !== null || ov.priority_override !== null) {
      const segs = [
        ov.priority_override !== null ? `P${ov.priority_override}` : null,
        ov.weight_override !== null ? `W${ov.weight_override}` : null,
      ].filter(Boolean)
      parts.push(`临时调权 ${segs.join('/')}`)
    }
  }
  if (item.keys.cooled > 0) {
    parts.push(`${item.keys.cooled}/${item.keys.enabled} 密钥冷却中`)
  }
  return parts.join(' · ')
}

export function describeChannelRuntimeDetail(
  item: Pick<
    ChannelHealthSummaryItem,
    | 'enabled'
    | 'status'
    | 'keys'
    | 'runtime_override'
    | 'auto_disabled_reason'
    | 'attempts_total'
    | 'metrics'
  >
): string {
  const runtime = describeChannelRuntimeState(item)
  if (runtime) return runtime
  if (isChannelStandby(item)) {
    return '当前窗口无流量样本，渠道处于待命状态'
  }
  switch (item.status) {
    case 'disabled':
      return '渠道已停用（不参与路由）'
    case 'auto_disabled':
      return '已触发自动停用保护'
    case 'draining':
      return '人工排空摘流中（不承接新流量）'
    case 'open':
      return '所有启用密钥均处于熔断冷却状态'
    case 'degraded':
      return '部分密钥冷却或窗口完成率低于 90%'
    default:
      return '有样本 · 正常服务中'
  }
}

export function routeStatusChip(item: ChannelRouteHealthSlaItem): {
  label: string
  tone: HealthSignalTone
} {
  if (item.status === 'auto_disabled') {
    return { label: '自动停用', tone: 'red' }
  }
  if (item.status === 'disabled' || !item.enabled) {
    return { label: '已停用', tone: 'neutral' }
  }
  if (item.status === 'draining') {
    return { label: '人工排空', tone: 'amber' }
  }
  if (item.status === 'open') {
    return { label: '已熔断', tone: 'red' }
  }
  if (item.status === 'degraded') {
    if (item.keys.cooled > 0) {
      return {
        label: `冷却 ${item.keys.cooled}/${item.keys.enabled}`,
        tone: 'amber',
      }
    }
    if (
      item.rate_limited_429 > 0 &&
      item.rate_limited_429 * 2 >= item.channel_failures_total
    ) {
      return { label: '降级 · 429 限流', tone: 'amber' }
    }
    return { label: '降级观察', tone: 'amber' }
  }
  if (
    item.runtime_override &&
    item.runtime_override.forced_status === 'NORMAL' &&
    (item.runtime_override.weight_override !== null ||
      item.runtime_override.priority_override !== null)
  ) {
    return {
      label: `调权 W${item.runtime_override.weight_override ?? item.weight}`,
      tone: 'amber',
    }
  }
  if (isRouteStandby(item)) {
    return { label: '无样本待命', tone: 'standby' }
  }
  return {
    label:
      item.p99_latency_ms !== null
        ? `有样本健康 · P99 ${formatLatencyMs(item.p99_latency_ms)}`
        : '有样本健康',
    tone: 'green',
  }
}

export function failureBreakdownRows(
  failures: ChannelFailureBreakdown | undefined
) {
  return failureKeys
    .map((key) => ({
      key,
      label: failureLabels[key].label,
      isClient: failureLabels[key].isClient,
      count: failures?.[key] ?? 0,
    }))
    .sort((a, b) => b.count - a.count)
}

export function deriveSummaryCounts(
  items: ChannelHealthSummaryItem[]
): ChannelHealthSummaryCounts {
  const counts: ChannelHealthSummaryCounts = {
    healthy: 0,
    degraded: 0,
    open: 0,
    draining: 0,
    deweighted: 0,
    disabled: 0,
    auto_disabled: 0,
  }
  for (const item of items) {
    counts[item.status] += 1
    if (
      item.runtime_override &&
      item.runtime_override.forced_status === 'NORMAL' &&
      (item.runtime_override.weight_override !== null ||
        item.runtime_override.priority_override !== null)
    ) {
      counts.deweighted += 1
    }
  }
  return counts
}

export function buildFallbackRoutesFromChannels(
  items: ChannelHealthSummaryItem[]
): ChannelRouteHealthSlaItem[] {
  return items.map((ch) => {
    const attempts = ch.attempts_total ?? ch.metrics.request_count
    const failures = ch.channel_failures_total ?? ch.metrics.error_count
    const settled = ch.complete_deliveries ?? Math.max(0, attempts - failures)
    return {
      route_id: ch.channel_id,
      model_id: ch.channel_id,
      model: ch.channel_name,
      upstream_model: ch.provider_preset,
      channel_id: ch.channel_id,
      channel_name: ch.channel_name,
      provider_preset: ch.provider_preset,
      priority: ch.priority,
      weight: ch.weight,
      enabled: ch.enabled,
      status: ch.status,
      runtime_override: ch.runtime_override,
      keys: ch.keys,
      upstream_balance_snapshot: ch.upstream_balance_snapshot,
      attempts_total: attempts,
      complete_deliveries: settled,
      channel_failures_total: failures,
      rate_limited_429: ch.rate_limited_429 ?? 0,
      complete_rate:
        ch.complete_rate !== undefined
          ? ch.complete_rate
          : attempts > 0
            ? settled / attempts
            : null,
      p50_ttft_ms: ch.p50_ttft_ms ?? ch.metrics.avg_ttft_ms,
      p95_ttft_ms: ch.p95_ttft_ms ?? null,
      p99_latency_ms: ch.p99_latency_ms ?? ch.metrics.avg_latency_ms,
      cache_hit_rate: ch.cache_hit_rate ?? null,
      failover_out_total: ch.failover_out_total ?? 0,
      subsidy_loss_by_currency: ch.subsidy_loss_by_currency ?? {},
      timeline: ch.timeline ?? [],
    }
  })
}
