import { describe, expect, it } from 'vitest'
import {
  channelHealthSignal,
  computeRefreshCountdownSec,
  cooldownTrackLabel,
  describeChannelRuntimeDetail,
  describeChannelRuntimeState,
  failureBreakdownRows,
  formatConcurrencyLoad,
  formatCount,
  formatDurationMs,
  formatLatencyMs,
  formatPercent,
  formatRefreshTimestamp,
  formatSubsidyLoss,
  formatSubsidyLossByCurrency,
  formatTps,
  healthEventTypeLabel,
  inferModelFamily,
  overallHealthBanner,
  routeStatusChip,
  statusSlotLabel,
  windowStartLabel,
} from '../channel-health-format'

describe('channel health formatting', () => {
  it('formats ratios, latencies, throughput and durations consistently', () => {
    expect(formatPercent(0.9854)).toBe('98.5%')
    expect(formatPercent(null)).toBe('—')
    expect(formatLatencyMs(420.4)).toBe('420 ms')
    expect(formatLatencyMs(1850)).toBe('1.85 s')
    expect(formatTps(62.45)).toBe('62.5 tok/s')
    expect(formatTps(0)).toBe('—')
    expect(formatDurationMs(45_000)).toBe('45s')
    expect(formatDurationMs(125_000)).toBe('2m 5s')
    expect(formatDurationMs(3_660_000)).toBe('1h 1m')
    expect(formatConcurrencyLoad(undefined, undefined)).toBe('—')
    expect(formatConcurrencyLoad(6, 0.75)).toBe('6 在途（75.0%）')
    expect(formatSubsidyLoss('0')).toBe('0.00')
    expect(formatSubsidyLoss('104760000000000000')).toBe('0.10476')
    expect(formatSubsidyLoss(null)).toBe('0.00')
    expect(formatSubsidyLossByCurrency({})).toBe('0.00')
    expect(
      formatSubsidyLossByCurrency({ USD: '104760000000000000', CNY: '0' })
    ).toBe('USD 0.10476')
  })

  it('describes active override, circuit countdown, cooldown track and slow start', () => {
    expect(
      describeChannelRuntimeState({
        effective_status: 'SLOW_START',
        open_remaining_ms: 0,
        cooldown_remaining_ms: 15_000,
        cooldown_reason: 'rate_limit',
        slow_start_ratio: 0.35,
        slow_start_remaining_ms: 39_000,
        probe_in_flight: true,
        runtime_override: {
          channel_id: 'ch-1',
          mode: 'DEWEIGHTED',
          weight_factor: 0.2,
          reason: '上游抖动',
          expires_at: null,
          updated_by: null,
          updated_at: '2026-12-07T00:00:00.000Z',
        },
      })
    ).toBe(
      '降权 ×0.2（上游抖动） · 限流冷却 15s · 慢启动 35%（剩余 39s） · 探测中'
    )
    expect(cooldownTrackLabel('funding_depleted')).toBe('余额不足冷却')
    expect(healthEventTypeLabel('SUBSIDY_BUDGET_WARN')).toBe(
      '补贴预算达 80% 告警'
    )
  })

  it('orders failure breakdown rows descending by count and tags client errors', () => {
    const rows = failureBreakdownRows({
      connect_error: 2,
      supplier_funding_failed: 0,
      upstream_quota_depleted: 1,
      auth_error: 0,
      rate_limited_429: 14,
      channel_saturated: 0,
      upstream_5xx: 5,
      logical_stream_error: 0,
      first_content_timeout: 3,
      stream_interrupted: 0,
      client_error: 9,
      client_aborted: 0,
    })
    expect(rows[0]).toMatchObject({
      key: 'rate_limited_429',
      count: 14,
      isClient: false,
    })
    expect(rows[1]).toMatchObject({
      key: 'client_error',
      count: 9,
      isClient: true,
    })
  })

  it('does not describe OPEN/HALF_OPEN, DEGRADED or DISABLED channels as healthy', () => {
    const base = {
      open_remaining_ms: 0,
      cooldown_remaining_ms: 0,
      cooldown_reason: null,
      slow_start_ratio: 1,
      slow_start_remaining_ms: 0,
      probe_in_flight: false,
      runtime_override: null,
    }
    expect(
      describeChannelRuntimeState({
        ...base,
        state: 'HALF_OPEN',
        effective_status: 'OPEN',
      })
    ).toBe('半开待探测')
    expect(
      describeChannelRuntimeDetail({
        ...base,
        state: 'HALF_OPEN',
        effective_status: 'OPEN',
      })
    ).toBe('半开待探测')
    expect(
      describeChannelRuntimeDetail({
        ...base,
        state: 'OPEN',
        effective_status: 'OPEN',
      })
    ).toBe('渠道已熔断')
    expect(
      describeChannelRuntimeDetail({
        ...base,
        state: 'CLOSED',
        effective_status: 'DEGRADED',
      })
    ).toBe('窗口完成率低于 90%（降级观察）')
    expect(
      describeChannelRuntimeDetail({
        ...base,
        state: 'CLOSED',
        effective_status: 'DISABLED',
      })
    ).toBe('渠道已停用')
    expect(
      describeChannelRuntimeDetail({
        ...base,
        state: 'CLOSED',
        effective_status: 'HEALTHY',
      })
    ).toBe('正常服务中')
  })

  it('maps channel health status and summary counts to red/amber/green signals and banners', () => {
    expect(channelHealthSignal('HEALTHY')).toBe('green')
    expect(channelHealthSignal('OPEN')).toBe('red')
    expect(channelHealthSignal('DEGRADED')).toBe('amber')
    expect(channelHealthSignal('SLOW_START')).toBe('amber')
    expect(channelHealthSignal('COOLDOWN')).toBe('amber')
    expect(channelHealthSignal('DEWEIGHTED')).toBe('amber')
    expect(channelHealthSignal('DRAINED')).toBe('neutral')
    expect(channelHealthSignal('DISABLED')).toBe('neutral')

    const baseCounts = {
      healthy: 3,
      degraded: 0,
      open: 0,
      cooldown: 0,
      slow_start: 0,
      drained: 0,
      deweighted: 0,
      disabled: 0,
    }
    expect(overallHealthBanner(baseCounts, 3).tone).toBe('green')
    expect(
      overallHealthBanner({ ...baseCounts, open: 1, healthy: 2 }, 3)
    ).toMatchObject({ tone: 'red', title: '1 个渠道已熔断' })
    expect(
      overallHealthBanner({ ...baseCounts, degraded: 2, healthy: 1 }, 3)
    ).toMatchObject({ tone: 'amber', title: '2 个渠道降级或恢复中' })
    expect(
      overallHealthBanner({ ...baseCounts, healthy: 0, drained: 2 }, 2).tone
    ).toBe('neutral')
    expect(overallHealthBanner({ ...baseCounts, healthy: 0 }, 0).tone).toBe(
      'neutral'
    )
    expect(statusSlotLabel('ok')).toBe('健康')
    expect(statusSlotLabel('degraded')).toBe('降级')
    expect(statusSlotLabel('outage')).toBe('故障')
    expect(statusSlotLabel('empty')).toBe('无流量')
    expect(windowStartLabel('1h')).toBe('1 小时前')
    expect(windowStartLabel('7d')).toBe('7 天前')
    expect(inferModelFamily('claude-sonnet-4-6', 'openai_compatible')).toBe(
      'Claude'
    )
    expect(inferModelFamily('gpt-4o-smart', 'openai_compatible')).toBe('GPT')
    expect(inferModelFamily('gemini-2.5-pro', 'openai_compatible')).toBe(
      'Gemini'
    )
    expect(inferModelFamily('deepseek-r1')).toBe('Other')
    expect(formatCount(7449)).toBe('7,449')
    expect(formatRefreshTimestamp(0)).toBe('—')
    expect(
      formatRefreshTimestamp(Date.parse('2026-12-08T03:00:00.000Z'))
    ).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/)
    expect(computeRefreshCountdownSec(10_000, 30_000, 21_200)).toBe(19)
    expect(computeRefreshCountdownSec(10_000, 30_000, 50_000)).toBe(0)
    expect(computeRefreshCountdownSec(10_000, false, 20_000)).toBeNull()
    expect(
      routeStatusChip({
        route_id: 'r1',
        model: 'gpt-4o-smart',
        upstream_model: 'gpt-4o-smart',
        channel_id: 'c1',
        channel_name: 'Primary',
        account_id: 'a1',
        account_name: 'Pool',
        adapter_name: 'openai_compatible',
        priority: 10,
        weight: 100,
        enabled: true,
        effective_status: 'OPEN',
        state: 'OPEN',
        open_remaining_ms: 42_000,
        probe_in_flight: false,
        attempts_total: 10,
        complete_deliveries: 2,
        channel_failures_total: 8,
        rate_limited_429: 0,
        complete_rate: 0.2,
        failover_out_total: 5,
        subsidy_loss_atoms: '0',
      })
    ).toEqual({ label: '熔断 42s', tone: 'red' })
  })
})
