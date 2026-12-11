import {
  type ChannelFailureBreakdown,
  type ChannelHealthStatusSlotState,
  type ChannelHealthSummaryItem,
  type ChannelHealthSummaryResponse,
  type ChannelHealthWindow,
  type ChannelRouteHealthSlaItem,
} from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { formatAtoms } from '@/lib/money'
import { statusMeta } from '@/lib/status'

const channelFailureKeys: (keyof ChannelFailureBreakdown)[] = [
  'rate_limited_429',
  'upstream_5xx',
  'first_content_timeout',
  'connect_error',
  'stream_interrupted',
  'logical_stream_error',
  'channel_saturated',
  'supplier_funding_failed',
  'upstream_quota_depleted',
  'auth_error',
  'client_error',
  'client_aborted',
]

const trackLabels: Record<string, string> = {
  rate_limit: '限流冷却',
  funding_depleted: '余额不足冷却',
  auth_quarantine: '鉴权隔离',
  quota_quarantine: '额度耗尽隔离',
  dial_backoff: '建连退避',
}

const eventTypeLabels: Record<string, string> = {
  CIRCUIT_OPEN: '触发熔断',
  CIRCUIT_HALF_OPEN: '进入半开探测',
  CIRCUIT_SLOW_START: '进入慢启动恢复',
  CIRCUIT_CLOSED: '熔断恢复正常',
  RATE_LIMIT_COOLDOWN: '进入限流冷却',
  FUNDING_COOLDOWN: '余额不足冷却',
  FUNDING_CLEARED: '充值解除冷却',
  AUTH_QUARANTINE: '鉴权异常隔离',
  QUOTA_QUARANTINE: '额度耗尽隔离',
  MANUAL_RESET: '人工重置熔断',
  MANUAL_OVERRIDE: '人工覆盖更新',
  PROBE_SUCCEEDED: '探测成功',
  PROBE_FAILED: '探测失败',
  SUBSIDY_BUDGET_WARN: '补贴预算达 80% 告警',
  SUBSIDY_BUDGET_EXHAUSTED: '补贴预算耗尽',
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

export function formatTps(value: number | null | undefined): string {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    return '—'
  }
  return `${value.toFixed(1)} tok/s`
}

export function formatConcurrencyLoad(
  inFlight: number | null | undefined,
  utilization: number | null | undefined
): string {
  if (
    (inFlight === null || inFlight === undefined) &&
    (utilization === null || utilization === undefined)
  ) {
    return '—'
  }
  const active = inFlight ?? 0
  return `${active} 在途（${formatPercent(utilization ?? 0)}）`
}

export function formatSubsidyLoss(atoms: string | null | undefined): string {
  if (!atoms) return '0.00'
  return formatAtoms(atoms)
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
    .map(([currency, atoms]) => `${currency} ${formatAtoms(atoms)}`)
    .join(' · ')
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

export function cooldownTrackLabel(reason: string | null | undefined): string {
  if (!reason) return '冷却中'
  return trackLabels[reason] ?? reason
}

export function healthEventTypeLabel(eventType: string): string {
  return eventTypeLabels[eventType] ?? eventType
}

export function describeChannelRuntimeState(
  item: Pick<
    ChannelHealthSummaryItem,
    | 'effective_status'
    | 'open_remaining_ms'
    | 'cooldown_remaining_ms'
    | 'cooldown_reason'
    | 'slow_start_ratio'
    | 'slow_start_remaining_ms'
    | 'runtime_override'
    | 'probe_in_flight'
  > & { state?: ChannelHealthSummaryItem['state'] }
): string {
  const parts: string[] = []
  if (item.runtime_override && item.runtime_override.mode !== 'NORMAL') {
    const modeText =
      item.runtime_override.mode === 'DRAINED'
        ? '已排空'
        : `降权 ×${item.runtime_override.weight_factor}`
    parts.push(
      item.runtime_override.reason
        ? `${modeText}（${item.runtime_override.reason}）`
        : modeText
    )
  }
  if ((item.open_remaining_ms ?? 0) > 0) {
    parts.push(`熔断剩余 ${formatDurationMs(item.open_remaining_ms)}`)
  } else if (item.state === 'HALF_OPEN') {
    parts.push('半开待探测')
  }
  if ((item.cooldown_remaining_ms ?? 0) > 0) {
    parts.push(
      `${cooldownTrackLabel(item.cooldown_reason)} ${formatDurationMs(item.cooldown_remaining_ms)}`
    )
  }
  if (
    item.effective_status === 'SLOW_START' ||
    (item.slow_start_remaining_ms ?? 0) > 0
  ) {
    const pct = Math.round((item.slow_start_ratio ?? 1) * 100)
    parts.push(
      `慢启动 ${pct}%（剩余 ${formatDurationMs(item.slow_start_remaining_ms)}）`
    )
  }
  if (item.probe_in_flight) {
    parts.push('探测中')
  }
  return parts.join(' · ')
}

export function describeChannelRuntimeDetail(
  item: Parameters<typeof describeChannelRuntimeState>[0]
): string {
  const runtime = describeChannelRuntimeState(item)
  if (runtime) return runtime
  switch (item.effective_status) {
    case 'DISABLED':
      return '渠道已停用'
    case 'DRAINED':
      return '已人工排空（不参与路由）'
    case 'OPEN':
      return '渠道已熔断'
    case 'COOLDOWN':
      return '渠道冷却中'
    case 'SLOW_START':
      return '慢启动恢复中'
    case 'DEWEIGHTED':
      return '已人工降权'
    case 'DEGRADED':
      return '窗口完成率低于 90%（降级观察）'
    default:
      return '正常服务中'
  }
}

export function failureBreakdownRows(failures: ChannelFailureBreakdown) {
  return channelFailureKeys
    .map((key) => ({
      key,
      label: statusMeta('failureKind', key).label,
      count: failures[key] ?? 0,
      isClient: key === 'client_error' || key === 'client_aborted',
    }))
    .sort((left, right) => right.count - left.count)
}

export type HealthSignalTone = 'green' | 'amber' | 'red' | 'neutral'

export function channelHealthSignal(
  effectiveStatus: ChannelHealthSummaryItem['effective_status']
): HealthSignalTone {
  if (effectiveStatus === 'HEALTHY') return 'green'
  if (effectiveStatus === 'OPEN') return 'red'
  if (effectiveStatus === 'DRAINED' || effectiveStatus === 'DISABLED') {
    return 'neutral'
  }
  return 'amber'
}

export function overallHealthBanner(
  counts: ChannelHealthSummaryResponse['summary_counts'],
  totalChannels: number
): { tone: HealthSignalTone; title: string; detail: string } {
  if (totalChannels === 0) {
    return {
      tone: 'neutral',
      title: '尚未配置上游渠道',
      detail: '前往渠道管理添加上游渠道后将自动开始实时健康监控',
    }
  }
  if (counts.open > 0) {
    return {
      tone: 'red',
      title: `${counts.open} 个渠道已熔断`,
      detail: '熔断渠道已自动隔离并切流至其他可用渠道，建议尽快检查上游状态',
    }
  }
  const warningCount =
    counts.degraded + counts.cooldown + counts.slow_start + counts.deweighted
  if (warningCount > 0) {
    return {
      tone: 'amber',
      title: `${warningCount} 个渠道降级或恢复中`,
      detail: '智能路由正在自动降低异常渠道权重并优先调度健康渠道',
    }
  }
  if (counts.healthy === 0 && counts.drained + counts.disabled > 0) {
    return {
      tone: 'neutral',
      title: '当前无活跃健康渠道',
      detail: '所有渠道均处于人工排空或停用状态',
    }
  }
  if (counts.drained > 0 || counts.disabled > 0) {
    return {
      tone: 'green',
      title: '活跃上游渠道运行正常',
      detail: `另有 ${counts.drained} 个人工排空、${counts.disabled} 个停用渠道不参与路由`,
    }
  }
  return {
    tone: 'green',
    title: '全部上游渠道运行正常',
    detail: '所有渠道完成率、延迟与吞吐均处于健康状态',
  }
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

export function windowStartLabel(window: ChannelHealthWindow): string {
  switch (window) {
    case '15m':
      return '15 分钟前'
    case '1h':
      return '1 小时前'
    case '6h':
      return '6 小时前'
    case '24h':
      return '24 小时前'
    case '7d':
      return '7 天前'
  }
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

export type ModelFamilyKey = 'Claude' | 'GPT' | 'Gemini' | 'Other'

export function inferModelFamily(
  model: string,
  adapterName?: string | null
): ModelFamilyKey {
  const normalizedModel = model.toLowerCase()
  if (normalizedModel.includes('claude')) return 'Claude'
  if (normalizedModel.includes('gemini')) return 'Gemini'
  if (
    /\b(gpt|o1|o3|o4|chatgpt)\b/.test(normalizedModel) ||
    normalizedModel.includes('gpt-')
  ) {
    return 'GPT'
  }
  const normalizedKind = (adapterName ?? '').toLowerCase()
  if (normalizedKind.includes('anthropic')) return 'Claude'
  if (normalizedKind.includes('gemini') || normalizedKind.includes('vertex')) {
    return 'Gemini'
  }
  if (normalizedKind.includes('openai')) return 'GPT'
  return 'Other'
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('en-US').format(value)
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
  return Math.max(0, Math.ceil((dataUpdatedAt + refreshMs - nowMs) / 1000))
}

export function buildFallbackRoutesFromChannels(
  channels: ChannelHealthSummaryItem[]
): ChannelRouteHealthSlaItem[] {
  return channels.map((ch, index) => ({
    route_id: ch.channel_id,
    model: ch.channel_name,
    upstream_model: ch.adapter_name ?? '',
    channel_id: ch.channel_id,
    channel_name: ch.channel_name,
    account_id: ch.account_id,
    account_name: ch.account_id,
    adapter_name: ch.adapter_name,
    priority: index + 1,
    weight: 100,
    enabled: ch.channel_state === 'ACTIVE',
    effective_status: ch.effective_status,
    state: ch.state,
    open_remaining_ms: ch.open_remaining_ms,
    cooldown_remaining_ms: ch.cooldown_remaining_ms,
    cooldown_reason: ch.cooldown_reason,
    slow_start_ratio: ch.slow_start_ratio,
    slow_start_remaining_ms: ch.slow_start_remaining_ms,
    probe_in_flight: ch.probe_in_flight,
    runtime_override: ch.runtime_override,
    in_flight: ch.in_flight,
    concurrency_utilization: ch.concurrency_utilization,
    latency_p99_ms: ch.latency_p99_ms,
    tps_p90: ch.tps_p90,
    attempts_total: ch.attempts_total,
    complete_deliveries: ch.complete_deliveries,
    channel_failures_total: ch.channel_failures_total,
    rate_limited_429: ch.failures.rate_limited_429,
    complete_rate: ch.complete_rate,
    failover_out_total: ch.failover_out_total,
    subsidy_loss_atoms: Object.values(ch.subsidy_loss_by_currency ?? {})
      .reduce((sum, v) => sum + BigInt(v || '0'), 0n)
      .toString(),
    timeline: ch.timeline,
  }))
}

export function routeStatusChip(item: ChannelRouteHealthSlaItem): {
  label: string
  tone: 'green' | 'amber' | 'red' | 'neutral'
} {
  if (item.effective_status === 'DISABLED') {
    return { label: '已停用', tone: 'neutral' }
  }
  if (item.effective_status === 'DRAINED') {
    return { label: '人工排空', tone: 'neutral' }
  }
  if (item.effective_status === 'OPEN') {
    return {
      label:
        item.state === 'HALF_OPEN'
          ? '半开待探测'
          : (item.open_remaining_ms ?? 0) > 0
            ? `熔断 ${formatDurationMs(item.open_remaining_ms)}`
            : '已熔断',
      tone: 'red',
    }
  }
  if (item.effective_status === 'COOLDOWN') {
    return {
      label:
        item.cooldown_reason === 'rate_limit'
          ? '429 限流冷却'
          : cooldownTrackLabel(item.cooldown_reason),
      tone: 'amber',
    }
  }
  if (item.effective_status === 'SLOW_START') {
    return {
      label: `慢启动 ${Math.round((item.slow_start_ratio ?? 1) * 100)}%`,
      tone: 'amber',
    }
  }
  if (item.effective_status === 'DEWEIGHTED') {
    return {
      label: `降权 ×${item.runtime_override?.weight_factor ?? 0.1}`,
      tone: 'amber',
    }
  }
  if (item.effective_status === 'DEGRADED') {
    return {
      label:
        item.rate_limited_429 > 0 &&
        item.rate_limited_429 * 2 >= item.channel_failures_total
          ? '降级 · 429 限流'
          : '降级观察',
      tone: 'amber',
    }
  }
  if (item.attempts_total === 0) {
    return { label: '待命 · 正常', tone: 'green' }
  }
  return {
    label:
      item.latency_p99_ms != null
        ? `正常 · P99 ${formatLatencyMs(item.latency_p99_ms)}`
        : '正常 200',
    tone: 'green',
  }
}
