import {
  type ChannelFailureBreakdown,
  type ChannelHealthSummaryItem,
} from '@/api/parity'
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
  >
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
