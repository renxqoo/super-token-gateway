import { describe, expect, it } from 'vitest'
import {
  cooldownTrackLabel,
  describeChannelRuntimeState,
  failureBreakdownRows,
  formatDurationMs,
  formatLatencyMs,
  formatPercent,
  formatTps,
  healthEventTypeLabel,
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
})
