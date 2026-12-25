import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  type ChannelHealthSummaryItem,
  type ChannelTestResult,
  type UpstreamBalanceSnapshot,
} from '@/api/channel-health'
import { type Channel } from '@/api/channels'

export type ChannelTestOutcome =
  | { kind: 'result'; data: ChannelTestResult }
  | { kind: 'error'; message: string; code: string | null }

export type ChannelQuickView =
  'all' | 'enabled' | 'auto_disabled' | 'cooled' | 'zdr'

export function ChannelBalanceLine({
  snapshot,
}: {
  snapshot: UpstreamBalanceSnapshot | null | undefined
}) {
  if (!snapshot) {
    return (
      <span className='text-[11.5px] text-[var(--text-muted)]'>余额未查询</span>
    )
  }
  if (snapshot.status === 'unsupported') {
    return (
      <span className='text-[11.5px] text-[var(--text-muted)]'>
        不支持余额查询
      </span>
    )
  }
  if (snapshot.status === 'error') {
    return (
      <span
        className='block max-w-44 truncate text-[11.5px] font-medium text-[var(--status-danger)]'
        title={snapshot.error_message ?? '余额查询失败'}
      >
        余额查询失败
        {snapshot.error_message ? `：${snapshot.error_message}` : ''}
      </span>
    )
  }
  if (snapshot.balances.length > 0) {
    return (
      <div
        className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'
        title={`更新于 ${formatDateTime(snapshot.checked_at)}`}
      >
        余额{' '}
        <span className='font-medium text-[var(--text-primary)]'>
          {snapshot.balances
            .map((item) => `${item.total} ${item.currency}`)
            .join(' · ')}
        </span>
      </div>
    )
  }
  if (snapshot.balance !== null) {
    return (
      <div
        className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'
        title={`更新于 ${formatDateTime(snapshot.checked_at)}`}
      >
        余额{' '}
        <span className='font-medium text-[var(--text-primary)]'>
          {snapshot.balance} {snapshot.currency ?? ''}
        </span>
      </div>
    )
  }
  return <span className='text-[11.5px] text-[var(--text-muted)]'>—</span>
}

export function ChannelProbeLine({
  channel,
  testOutcome,
  health,
}: {
  channel: Channel
  testOutcome: ChannelTestOutcome | undefined
  health?: ChannelHealthSummaryItem
}) {
  if (testOutcome) {
    if (testOutcome.kind === 'error') {
      return (
        <span className='inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-danger)]'>
          <span
            aria-hidden='true'
            className='size-1.5 shrink-0 rounded-full bg-[var(--status-danger)]'
          />
          <span className='max-w-72 truncate'>
            测活异常：{testOutcome.message}
          </span>
        </span>
      )
    }
    if (testOutcome.data.ok) {
      return (
        <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-success)]'>
          <span
            aria-hidden='true'
            className='size-1.5 shrink-0 rounded-full bg-[var(--status-success)]'
          />
          <span>
            测活通过 · HTTP {testOutcome.data.http_status ?? 200} ·{' '}
            {testOutcome.data.latency_ms}ms
            {typeof testOutcome.data.models_count === 'number'
              ? ` · ${testOutcome.data.models_count} 模型`
              : ''}
          </span>
        </span>
      )
    }
    return (
      <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-danger)]'>
        <span
          aria-hidden='true'
          className='size-1.5 shrink-0 rounded-full bg-[var(--status-danger)]'
        />
        <span className='max-w-72 truncate'>
          测活失败（HTTP {testOutcome.data.http_status ?? '—'} ·{' '}
          {testOutcome.data.latency_ms}ms）：
          {testOutcome.data.error_message ??
            testOutcome.data.error_code ??
            '错误'}
        </span>
      </span>
    )
  }

  if (channel.auto_disabled_reason) {
    return (
      <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-danger)]'>
        <span
          aria-hidden='true'
          className='size-1.5 shrink-0 rounded-full bg-[var(--status-danger)]'
        />
        <span>自动停用 · {channel.auto_disabled_reason}</span>
      </span>
    )
  }

  if (health && health.keys.cooled > 0) {
    return (
      <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-warning)]'>
        <span
          aria-hidden='true'
          className='size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]'
        />
        <span>
          冷却密钥 {health.keys.cooled}/{health.keys.enabled}
        </span>
      </span>
    )
  }

  return (
    <span
      className='font-mono-tabular block max-w-xs truncate text-[11.5px] text-[var(--text-muted)]'
      title={channel.base_url}
    >
      {channel.base_url}
    </span>
  )
}
