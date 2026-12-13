import { describe, expect, it } from 'vitest'
import { type SummaryCurrency, type SummaryDimension } from '@/api/finance'
import {
  type AdminTimeseriesPoint,
  type ChannelHealthSummaryResponse,
} from '@/api/parity'
import {
  averageAtomsPerCharge,
  buildCashflowStructure,
  buildChannelHealthDistribution,
  buildDimensionAnalytics,
  buildProfitWaterfall,
  buildTimeseriesQueryParams,
  buildTokenMix,
  formatSignedPercent,
  formatSmallRatioLabel,
  marginRatePercent,
} from '../overview-metrics'

const ATOM = 1_000_000_000_000_000_000n
const atoms = (n: number) => (BigInt(n) * ATOM).toString()

describe('overview-metrics', () => {
  it('computes exact BigInt margin rate including negative and pending states', () => {
    expect(marginRatePercent(atoms(40), atoms(100))).toBe(40)
    expect(marginRatePercent(atoms(-15), atoms(100))).toBe(-15)
    expect(marginRatePercent(null, atoms(100))).toBeNull()
    expect(marginRatePercent(atoms(10), '0')).toBeNull()
    expect(averageAtomsPerCharge(atoms(100), 4)).toBe(atoms(25))
    expect(averageAtomsPerCharge(atoms(100), 0)).toBeNull()
  })

  it('aggregates token mix without double-counting reasoning tokens inside output', () => {
    const items: AdminTimeseriesPoint[] = [
      {
        bucket: '2026-12-01',
        currency: 'USD',
        request_count: 3,
        customer_atoms: atoms(5),
        customer_decimal: '5',
        input_tokens: 600,
        cached_input_tokens: 300,
        cache_write_tokens: 100,
        output_tokens: 500,
        reasoning_tokens: 200,
      },
    ]
    const mix = buildTokenMix(items)
    expect(mix.totalTokens).toBe(1500n)
    expect(mix.totalInputTokens).toBe(1000n)
    expect(mix.cacheHitRate).toBe(30)
    expect(mix.reasoningShareOfOutput).toBe(40)
    expect(mix.outputToInputRatio).toBe(0.5)
    expect(mix.slices.map((s) => [s.key, s.tokens])).toEqual([
      ['input', 600n],
      ['cached', 300n],
      ['cacheWrite', 100n],
      ['output', 500n],
    ])
  })

  it('computes channel health distribution and non-zero failure breakdown', () => {
    const summary = {
      window: '1h',
      since: '2026-12-09T00:00:00.000Z',
      total_channels: 10,
      summary_counts: {
        healthy: 7,
        degraded: 1,
        open: 1,
        cooldown: 0,
        slow_start: 0,
        drained: 0,
        deweighted: 0,
        disabled: 1,
      },
      overall: {
        attempts_total: 100,
        success_total: 95,
        complete_deliveries: 94,
        channel_failures_total: 6,
        complete_rate: 0.94,
        success_rate: 0.95,
        error_rate: 0.06,
        rate_limit_rate: 0.04,
        p50_ttft_ms: 210,
        p95_ttft_ms: 880,
        avg_ttft_ms: 320,
        avg_tps: 48,
        cache_hit_rate: 0.42,
        failures: {
          connect_error: 0,
          supplier_funding_failed: 0,
          upstream_quota_depleted: 0,
          auth_error: 0,
          rate_limited_429: 4,
          channel_saturated: 0,
          upstream_5xx: 2,
          logical_stream_error: 0,
          first_content_timeout: 0,
          stream_interrupted: 0,
          client_error: 1,
          client_aborted: 0,
        },
        failover_out_total: 2,
        failover_in_success_total: 2,
        in_place_cache_retries: 0,
        ambiguous_retry_blocked: 0,
        margin_guard_blocked: 0,
        subsidy_loss_by_currency: {},
        input_tokens_total: 1000,
        cached_input_tokens_total: 420,
        cache_write_tokens_total: 0,
        output_tokens_total: 500,
      },
      channels: [],
      nodes: [],
    } as ChannelHealthSummaryResponse

    const dist = buildChannelHealthDistribution(summary)
    expect(dist.unhealthyCount).toBe(2)
    expect(dist.activeChannels).toBe(9)
    expect(dist.healthyRate).toBe(77.8)
    expect(dist.breakdownLabels).toEqual(['熔断 1', '降级 1'])
    expect(dist.topFailures.map((f) => [f.key, f.count])).toEqual([
      ['rate_limited_429', 4],
      ['upstream_5xx', 2],
      ['client_error', 1],
    ])
  })

  it('builds profit waterfall, collection split, and cashflow mix accurately', () => {
    const summary: SummaryCurrency = {
      currency: 'POINTS',
      charge_count: 10,
      moderation_absorbed_count: 1,
      customer_billed_atoms: atoms(120),
      customer_refunded_atoms: atoms(20),
      net_customer_revenue_atoms: atoms(100),
      supplier_cost_atoms: atoms(110),
      gross_margin_atoms: atoms(-10),
      customer_funded_atoms: atoms(90),
      customer_debt_atoms: atoms(10),
      cash_topup_atoms: atoms(75),
      grant_issued_atoms: atoms(25),
      customer_adjustment_net_atoms: atoms(5),
      supplier_recharge_atoms: atoms(200),
      supplier_adjustment_net_atoms: '0',
    }
    const waterfall = buildProfitWaterfall(summary)
    expect(waterfall.marginRate).toBe(-10)
    expect(waterfall.marginNegative).toBe(true)
    expect(waterfall.hasRefund).toBe(true)
    expect(waterfall.netInLossBarPct + waterfall.lossBarPct).toBeCloseTo(100, 0)
    expect(waterfall.collection.hasDebt).toBe(true)
    expect(waterfall.collection.fundedPct).toBe(90)
    expect(waterfall.collection.debtPct).toBe(10)

    const cashflow = buildCashflowStructure(summary)
    expect(cashflow.isPoints).toBe(true)
    expect(cashflow.creditMix.cashLabel).toBe('付费积分入账')
    expect(cashflow.creditMix.cashPct).toBe(75)
    expect(cashflow.creditMix.grantPct).toBe(25)
    expect(cashflow.supplierPool.rechargeBarPct).toBe(100)
    expect(cashflow.supplierPool.costBarPct).toBe(55)
    expect(cashflow.supplierPool.burnRatioPct).toBe(55)
  })

  it('groups Top 5 + Other for donut and sorts dimension bars by revenue, margin, or charges', () => {
    const mk = (
      key: string,
      rev: number,
      cost: number | null,
      charges: number
    ): SummaryDimension => ({
      key,
      currency: 'CNY',
      charge_count: charges,
      customer_billed_atoms: atoms(rev),
      customer_refunded_atoms: '0',
      net_customer_revenue_atoms: atoms(rev),
      supplier_cost_atoms: cost === null ? null : atoms(cost),
      gross_margin_atoms: cost === null ? null : atoms(rev - cost),
    })
    const rows: SummaryDimension[] = [
      mk('m1', 100, 90, 5),
      mk('m2', 80, 20, 40),
      mk('m3', 50, 10, 10),
      mk('m4', 30, null, 2),
      mk('m5', 20, 5, 1),
      mk('m6', 15, 3, 1),
      mk('m7', 5, 1, 1),
    ]

    const byRev = buildDimensionAnalytics(rows, 'CNY', 'revenue', (k) => k)
    expect(byRev.donutSlices).toHaveLength(6)
    expect(byRev.donutSlices[5]?.isOther).toBe(true)
    expect(byRev.donutSlices[5]?.atoms).toBe(atoms(20))
    expect(byRev.topBars[0]?.key).toBe('m1')

    const byMargin = buildDimensionAnalytics(rows, 'CNY', 'margin', (k) => k)
    expect(byMargin.topBars[0]?.key).toBe('m2')
    expect(byMargin.topBars.at(-1)?.key).toBe('m4')

    const byCharges = buildDimensionAnalytics(rows, 'CNY', 'charges', (k) => k)
    expect(byCharges.topBars[0]?.key).toBe('m2')

    const byMarginAsc = buildDimensionAnalytics(
      rows,
      'CNY',
      'margin',
      (k) => k,
      'asc'
    )
    expect(byMarginAsc.items[0]?.key).toBe('m7')
    expect(byMarginAsc.items.at(-1)?.key).toBe('m4')
  })

  it('filters other currencies and excludes non-positive revenue from donut slices', () => {
    const mk = (
      key: string,
      currency: string,
      rev: number
    ): SummaryDimension => ({
      key,
      currency,
      charge_count: 1,
      customer_billed_atoms: atoms(Math.max(0, rev)),
      customer_refunded_atoms: '0',
      net_customer_revenue_atoms: atoms(rev),
      supplier_cost_atoms: atoms(1),
      gross_margin_atoms: atoms(rev - 1),
    })
    const res = buildDimensionAnalytics(
      [
        mk('usd-high', 'USD', 500),
        mk('cny-pos', 'CNY', 100),
        mk('cny-zero', 'CNY', 0),
        mk('cny-neg', 'CNY', -20),
      ],
      'CNY',
      'revenue',
      (k) => k
    )
    expect(res.rows.map((r) => r.key)).toEqual([
      'cny-pos',
      'cny-zero',
      'cny-neg',
    ])
    expect(res.donutSlices.map((s) => s.key)).toEqual(['cny-pos'])
  })

  it('normalizes timeseries query params, signed percent -0%, and tiny non-zero ratios', () => {
    expect(
      buildTimeseriesQueryParams({
        granularity: 'day',
        currency: ' cny ',
        from: '2026-12-01T08:30:00.000Z',
        to: '2026-12-08T12:00:00.000Z',
      })
    ).toEqual({
      granularity: 'day',
      currency: 'CNY',
      billing_account_id: undefined,
      from: '2026-12-01',
      to: '2026-12-08',
    })

    expect(formatSignedPercent(-0.2, 0)).toBe('0%')
    expect(formatSignedPercent(-1250, 0, { compactLarge: true })).toBe('<-999%')
    expect(formatSmallRatioLabel(0, true)).toBe('<0.1%')

    const tinyDebt = buildProfitWaterfall({
      currency: 'CNY',
      charge_count: 1,
      moderation_absorbed_count: 0,
      customer_billed_atoms: atoms(10000),
      customer_refunded_atoms: '0',
      net_customer_revenue_atoms: atoms(10000),
      supplier_cost_atoms: null,
      gross_margin_atoms: null,
      customer_funded_atoms: atoms(9999),
      customer_debt_atoms: atoms(1),
      cash_topup_atoms: '0',
      grant_issued_atoms: '0',
      customer_adjustment_net_atoms: '0',
      supplier_recharge_atoms: '0',
      supplier_adjustment_net_atoms: '0',
    })
    expect(tinyDebt.hasPendingFx).toBe(true)
    expect(tinyDebt.collection.hasDebt).toBe(true)
    expect(tinyDebt.collection.debtBarPct).toBeGreaterThanOrEqual(2)
    expect(
      tinyDebt.collection.fundedPct + tinyDebt.collection.debtPct
    ).toBeCloseTo(100, 1)
  })
})

it.each([
  [3n, 2n, 33.3],
  [1n, 4n, 66.6],
] as const)(
  'preserves total input and cache share for %s ordinary and %s cached tokens when buckets are reordered, merged or scaled',
  (ordinaryTokens, cachedTokens, rate) => {
    for (const scale of [1n, 9007199254740993n]) {
      const point = (
        bucket: string,
        ordinary: bigint,
        cached: bigint,
        writes: bigint,
        output: bigint
      ): AdminTimeseriesPoint => ({
        bucket,
        currency: 'USD',
        request_count: 1,
        customer_atoms: '0',
        customer_decimal: '0',
        input_tokens: String(ordinary * scale),
        cached_input_tokens: String(cached * scale),
        cache_write_tokens: String(writes * scale),
        output_tokens: String(output * scale),
        reasoning_tokens: String(scale),
      })
      const a = point('2026-12-01', ordinaryTokens, cachedTokens, 0n, 1n)
      const b = point('2026-12-02', 0n, 0n, 1n, 4n)
      for (const points of [
        [a, b],
        [b, a],
        [point('2026-12-01', ordinaryTokens, cachedTokens, 1n, 5n)],
      ]) {
        const mix = buildTokenMix(points)
        expect(mix.totalInputTokens).toBe(6n * scale)
        expect(mix.totalTokens).toBe(11n * scale)
        expect(mix.cacheHitRate).toBe(rate)
      }
    }
  }
)
