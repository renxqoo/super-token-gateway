import { SERVICE_POINTS, totalUsageTokens } from '@gateway/kernel'
import { type SummaryCurrency, type SummaryDimension } from '@/api/finance'
import {
  type AdminTimeseriesPoint,
  type ChannelHealthSummaryResponse,
} from '@/api/parity'
import { atomsToDecimal, compareAtoms } from '@/lib/money'
import { failureBreakdownRows } from '@/features/monitoring/channel-health-format'
import { rankByRevenue } from './summary'

export type DimensionSort = 'revenue' | 'margin' | 'charges'
export type SortDirection = 'desc' | 'asc'

const dimensionSliceColors = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-3)',
  'var(--chart-neutral)',
] as const

function safeBigInt(
  atoms: string | number | bigint | null | undefined
): bigint {
  if (atoms === null || atoms === undefined || atoms === '') return 0n
  try {
    return BigInt(atoms)
  } catch {
    return 0n
  }
}

export function atomsToNumber(atoms: string | null | undefined): number {
  if (!atoms) return 0
  const parsed = Number(atomsToDecimal(atoms))
  return Number.isFinite(parsed) ? parsed : 0
}

export function formatCompactCount(value: number | bigint): string {
  const num = typeof value === 'bigint' ? Number(value) : value
  if (!Number.isFinite(num)) return '0'
  const abs = Math.abs(num)
  const sign = num < 0 ? '-' : ''
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(2)}B`
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)}k`
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(2)}k`
  return new Intl.NumberFormat('zh-CN').format(Math.round(num))
}

export function formatSignedPercent(
  value: number,
  decimals = 0,
  options?: { showPlus?: boolean; compactLarge?: boolean }
): string {
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded
  if (options?.compactLarge && Math.abs(normalized) >= 1000) {
    return normalized < 0 ? '<-999%' : '>999%'
  }
  const sign =
    normalized > 0 && options?.showPlus ? '+' : normalized < 0 ? '-' : ''
  return `${sign}${Math.abs(normalized).toFixed(decimals)}%`
}

export function formatSmallRatioLabel(
  pct: number,
  hasNonZeroAmount: boolean
): string {
  if (hasNonZeroAmount && pct === 0) return '<0.1%'
  return `${pct.toFixed(1)}%`
}

export function formatAxisAmount(value: number): string {
  if (value === 0) return '0'
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}k`
  if (abs >= 10) return `${sign}${abs.toFixed(1)}`
  if (abs >= 1) return `${sign}${abs.toFixed(2)}`
  return `${sign}${Number(abs.toPrecision(2)).toString()}`
}

export function ratioPercent(
  numeratorAtoms: string | null | undefined,
  denominatorAtoms: string | null | undefined
): number | null {
  if (!numeratorAtoms || !denominatorAtoms) return null
  const denominator = safeBigInt(denominatorAtoms)
  if (denominator <= 0n) return null
  const numerator = safeBigInt(numeratorAtoms)
  return Number((numerator * 1000n) / denominator) / 10
}

export function marginRatePercent(
  marginAtoms: string | null | undefined,
  revenueAtoms: string | null | undefined
): number | null {
  return ratioPercent(marginAtoms, revenueAtoms)
}

export function averageAtomsPerCharge(
  atoms: string | null | undefined,
  count: number
): string | null {
  if (!atoms || count <= 0) return null
  return (safeBigInt(atoms) / BigInt(count)).toString()
}

type TokenMixSlice = {
  key: 'input' | 'cached' | 'cacheWrite' | 'output'
  label: string
  tokens: bigint
  value: number
  sharePct: number
  color: string
}

type TokenMixSummary = {
  inputTokens: bigint
  cachedInputTokens: bigint
  cacheWriteTokens: bigint
  outputTokens: bigint
  reasoningTokens: bigint
  totalInputTokens: bigint
  totalTokens: bigint
  cacheHitRate: number | null
  reasoningShareOfOutput: number | null
  outputToInputRatio: number | null
  slices: TokenMixSlice[]
}

export function buildTokenMix(items: AdminTimeseriesPoint[]): TokenMixSummary {
  let inputTokens = 0n
  let cachedInputTokens = 0n
  let cacheWriteTokens = 0n
  let outputTokens = 0n
  let reasoningTokens = 0n
  let totalTokens = 0n

  for (const item of items) {
    inputTokens += BigInt(item.input_tokens)
    cachedInputTokens += BigInt(item.cached_input_tokens)
    cacheWriteTokens += BigInt(item.cache_write_tokens ?? 0)
    outputTokens += BigInt(item.output_tokens)
    reasoningTokens += BigInt(item.reasoning_tokens)
    totalTokens += totalUsageTokens(item)
  }

  const totalInputTokens = inputTokens + cachedInputTokens + cacheWriteTokens
  const cacheHitRate =
    totalInputTokens > 0n
      ? Number((cachedInputTokens * 1000n) / totalInputTokens) / 10
      : null
  const reasoningShareOfOutput =
    outputTokens > 0n
      ? Number((reasoningTokens * 1000n) / outputTokens) / 10
      : null
  const outputToInputRatio =
    totalInputTokens > 0n
      ? Number((outputTokens * 100n) / totalInputTokens) / 100
      : null

  const rawSlices: Array<{
    key: TokenMixSlice['key']
    label: string
    tokens: bigint
    color: string
  }> = [
    {
      key: 'input',
      label: '常规输入',
      tokens: inputTokens,
      color: 'var(--chart-1)',
    },
    {
      key: 'cached',
      label: '缓存命中',
      tokens: cachedInputTokens,
      color: 'var(--chart-2)',
    },
    ...(cacheWriteTokens > 0n
      ? [
          {
            key: 'cacheWrite' as const,
            label: '缓存写入',
            tokens: cacheWriteTokens,
            color: 'var(--chart-3)',
          },
        ]
      : []),
    {
      key: 'output',
      label: '模型输出',
      tokens: outputTokens,
      color: 'var(--chart-5)',
    },
  ]

  const slices: TokenMixSlice[] = rawSlices
    .filter((entry) => entry.tokens > 0n)
    .map((entry) => ({
      ...entry,
      value: Number(entry.tokens),
      sharePct:
        totalTokens > 0n
          ? Number((entry.tokens * 1000n) / totalTokens) / 10
          : 0,
    }))

  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    totalInputTokens,
    totalTokens,
    cacheHitRate,
    reasoningShareOfOutput,
    outputToInputRatio,
    slices,
  }
}

type ChannelStatusSlice = {
  key: string
  label: string
  count: number
  color: string
}

export function buildChannelHealthDistribution(
  summary: ChannelHealthSummaryResponse
) {
  const counts = summary.summary_counts
  const totalChannels = summary.total_channels ?? summary.channels.length
  const unhealthyCount =
    counts.open +
    counts.cooldown +
    counts.slow_start +
    counts.degraded +
    counts.drained +
    counts.deweighted
  const activeChannels = Math.max(0, totalChannels - counts.disabled)
  const healthyRate =
    activeChannels > 0
      ? Math.round((counts.healthy / activeChannels) * 1000) / 10
      : null

  const breakdownLabels = [
    counts.open > 0 ? `熔断 ${counts.open}` : '',
    counts.cooldown > 0 ? `冷却 ${counts.cooldown}` : '',
    counts.slow_start > 0 ? `慢启动 ${counts.slow_start}` : '',
    counts.degraded > 0 ? `降级 ${counts.degraded}` : '',
    counts.drained > 0 ? `排空 ${counts.drained}` : '',
    counts.deweighted > 0 ? `降权 ${counts.deweighted}` : '',
  ].filter(Boolean)

  const candidates: ChannelStatusSlice[] = [
    {
      key: 'healthy',
      label: '健康运行',
      count: counts.healthy,
      color: 'var(--chart-positive)',
    },
    {
      key: 'degraded',
      label: '降级',
      count: counts.degraded,
      color: 'var(--chart-warning)',
    },
    {
      key: 'cooldown',
      label: '冷却',
      count: counts.cooldown,
      color: 'var(--chart-5)',
    },
    {
      key: 'slow_start',
      label: '慢启动',
      count: counts.slow_start,
      color: 'var(--chart-1)',
    },
    {
      key: 'deweighted',
      label: '降权',
      count: counts.deweighted,
      color: 'var(--chart-3)',
    },
    {
      key: 'drained',
      label: '排空',
      count: counts.drained,
      color: 'var(--chart-neutral)',
    },
    {
      key: 'open',
      label: '熔断',
      count: counts.open,
      color: 'var(--chart-negative)',
    },
    {
      key: 'disabled',
      label: '已停用',
      count: counts.disabled,
      color: 'var(--muted-foreground)',
    },
  ]

  const slices = candidates.filter((entry) => entry.count > 0)
  const failures = summary.overall?.failures
  const topFailures = failures
    ? failureBreakdownRows(failures).filter((row) => row.count > 0)
    : []

  return {
    totalChannels,
    activeChannels,
    healthyCount: counts.healthy,
    disabledCount: counts.disabled,
    unhealthyCount,
    healthyRate,
    breakdownLabels,
    slices,
    topFailures,
  }
}

export function buildProfitWaterfall(summary: SummaryCurrency) {
  const billedAtoms = summary.customer_billed_atoms ?? '0'
  const refundedAtoms = summary.customer_refunded_atoms ?? '0'
  const netAtoms = summary.net_customer_revenue_atoms ?? '0'
  const costAtoms = summary.supplier_cost_atoms ?? null
  const marginAtoms = summary.gross_margin_atoms ?? null

  const billed = safeBigInt(billedAtoms)
  const refunded = safeBigInt(refundedAtoms)
  const net = safeBigInt(netAtoms)
  const cost = costAtoms === null ? null : safeBigInt(costAtoms)
  const margin = marginAtoms === null ? null : safeBigInt(marginAtoms)

  const marginNegative = margin !== null && margin < 0n
  const hasPendingFx = cost === null || margin === null
  const marginRate = marginRatePercent(marginAtoms, netAtoms)
  const costRate = ratioPercent(costAtoms, netAtoms)
  const refundRate = ratioPercent(refundedAtoms, billedAtoms)

  const scaleDenom =
    cost !== null && cost > net
      ? cost
      : net > 0n
        ? net
        : cost !== null && cost > 0n
          ? cost
          : 0n
  const costBarPct =
    !hasPendingFx && scaleDenom > 0n && cost !== null
      ? Math.min(100, Math.max(0, Number((cost * 1000n) / scaleDenom) / 10))
      : 0
  const marginBarPct =
    !hasPendingFx && !marginNegative && scaleDenom > 0n && margin !== null
      ? Math.max(0, Math.round((100 - costBarPct) * 10) / 10)
      : 0
  const netInLossBarPct =
    !hasPendingFx && marginNegative && scaleDenom > 0n && net > 0n
      ? Math.min(100, Math.max(0, Number((net * 1000n) / scaleDenom) / 10))
      : 0
  const lossBarPct =
    !hasPendingFx && marginNegative && scaleDenom > 0n
      ? Math.max(2, Math.round((100 - netInLossBarPct) * 10) / 10)
      : 0

  const fundedAtoms = summary.customer_funded_atoms ?? '0'
  const debtAtoms = summary.customer_debt_atoms ?? '0'
  const funded = safeBigInt(fundedAtoms)
  const debt = safeBigInt(debtAtoms)
  const totalSettlement = funded + debt
  const debtPct =
    totalSettlement > 0n
      ? Number((debt * 1000n + totalSettlement / 2n) / totalSettlement) / 10
      : 0
  const fundedPct =
    totalSettlement > 0n ? Math.round((100 - debtPct) * 10) / 10 : 100
  const debtBarPct = debt > 0n ? Math.max(2, debtPct) : 0
  const fundedBarPct = totalSettlement > 0n ? Math.max(0, 100 - debtBarPct) : 0

  return {
    billedAtoms,
    refundedAtoms,
    netAtoms,
    costAtoms,
    marginAtoms,
    hasBilled: billed > 0n,
    hasRefund: refunded > 0n,
    hasNet: net > 0n,
    marginNegative,
    hasPendingFx,
    marginRate,
    costRate,
    refundRate,
    costBarPct,
    marginBarPct,
    netInLossBarPct,
    lossBarPct,
    collection: {
      fundedAtoms,
      debtAtoms,
      fundedPct,
      debtPct,
      fundedBarPct,
      debtBarPct,
      hasDebt: debt > 0n,
      hasVolume: totalSettlement > 0n,
    },
  }
}

export function buildCashflowStructure(summary: SummaryCurrency) {
  const isPoints = summary.currency === SERVICE_POINTS
  const cashAtoms = summary.cash_topup_atoms ?? '0'
  const grantAtoms = summary.grant_issued_atoms ?? '0'
  const netRevenueAtoms = summary.net_customer_revenue_atoms ?? '0'
  const supplierRechargeAtoms = summary.supplier_recharge_atoms ?? '0'
  const supplierCostAtoms = summary.supplier_cost_atoms ?? null
  const customerAdjustmentAtoms = summary.customer_adjustment_net_atoms ?? '0'
  const supplierAdjustmentAtoms = summary.supplier_adjustment_net_atoms ?? '0'

  const cash = safeBigInt(cashAtoms)
  const grant = safeBigInt(grantAtoms)
  const totalCredit = cash + grant
  const netRevenue = safeBigInt(netRevenueAtoms)
  const supplierRecharge = safeBigInt(supplierRechargeAtoms)
  const supplierCost =
    supplierCostAtoms === null ? null : safeBigInt(supplierCostAtoms)

  const grantPct =
    totalCredit > 0n
      ? Number((grant * 1000n + totalCredit / 2n) / totalCredit) / 10
      : 0
  const cashPct = totalCredit > 0n ? Math.round((100 - grantPct) * 10) / 10 : 0
  const grantBarPct = grant > 0n ? Math.max(2, grantPct) : 0
  const cashBarPct = totalCredit > 0n ? Math.max(0, 100 - grantBarPct) : 0

  const customerConsumeRatioPct = ratioPercent(
    netRevenueAtoms,
    totalCredit.toString()
  )

  const supplierMax =
    supplierCost !== null && supplierCost > supplierRecharge
      ? supplierCost
      : supplierRecharge
  const supplierRechargeBarPct =
    supplierMax > 0n
      ? Math.max(
          supplierRecharge > 0n ? 2 : 0,
          Number((supplierRecharge * 1000n) / supplierMax) / 10
        )
      : 0
  const supplierCostBarPct =
    supplierCost !== null && supplierMax > 0n
      ? Math.max(
          supplierCost > 0n ? 2 : 0,
          Number((supplierCost * 1000n) / supplierMax) / 10
        )
      : 0
  const supplierBurnRatioPct =
    supplierCostAtoms !== null
      ? ratioPercent(supplierCostAtoms, supplierRechargeAtoms)
      : null

  const customerAdj = safeBigInt(customerAdjustmentAtoms)
  const supplierAdj = safeBigInt(supplierAdjustmentAtoms)

  const adjustments = [
    {
      key: 'customer_adj',
      label: isPoints ? '积分调账净额' : '客户调账净额',
      atoms: customerAdjustmentAtoms,
      nonZero: customerAdj !== 0n,
    },
    {
      key: 'supplier_adj',
      label: '上游调账净额',
      atoms: supplierAdjustmentAtoms,
      nonZero: supplierAdj !== 0n,
    },
  ]

  return {
    isPoints,
    hasPendingFx: supplierCostAtoms === null,
    creditMix: {
      cashLabel: isPoints ? '付费积分入账' : '现金充值',
      grantLabel: isPoints ? '发放赠送积分' : '发放赠金',
      cashAtoms,
      grantAtoms,
      totalCreditAtoms: totalCredit.toString(),
      cashPct,
      grantPct,
      cashBarPct,
      grantBarPct,
      hasCash: cash > 0n,
      hasGrant: grant > 0n,
      hasCredit: totalCredit > 0n,
    },
    customerPool: {
      consumeAtoms: netRevenueAtoms,
      consumeRatioPct: customerConsumeRatioPct,
      hasConsume: netRevenue > 0n,
    },
    supplierPool: {
      rechargeAtoms: supplierRechargeAtoms,
      costAtoms: supplierCostAtoms,
      rechargeBarPct: supplierRechargeBarPct,
      costBarPct: supplierCostBarPct,
      burnRatioPct: supplierBurnRatioPct,
      hasCost: supplierCost !== null && supplierCost > 0n,
      pendingFx: supplierCostAtoms === null,
    },
    adjustments,
  }
}

type DimensionDonutSlice = {
  key: string
  label: string
  atoms: string
  value: number
  sharePct: number
  chargeCount: number
  color: string
  isOther?: boolean
}

export type DimensionBarRow = {
  key: string
  label: string
  currency: string
  revenueAtoms: string
  revenue: number
  costAtoms: string | null
  cost: number | null
  marginAtoms: string | null
  margin: number | null
  marginRatePct: number | null
  chargeCount: number
  sharePct: number
  chargeSharePct: number
  avgTicketAtoms: string | null
}

export function buildTimeseriesQueryParams({
  granularity,
  currency,
  billingAccountId,
  from,
  to,
}: {
  granularity: 'hour' | 'day'
  currency?: string
  billingAccountId?: string
  from?: string
  to?: string
}) {
  const normalizedFrom =
    granularity === 'day' && from ? from.slice(0, 10) : from
  const normalizedTo = granularity === 'day' && to ? to.slice(0, 10) : to
  return {
    granularity,
    currency: currency?.trim().toUpperCase() || undefined,
    billing_account_id: billingAccountId || undefined,
    from: normalizedFrom,
    to: normalizedTo,
  }
}

export function buildDimensionAnalytics(
  rows: SummaryDimension[],
  currency: string,
  sort: DimensionSort,
  labelOf: (key: string) => string,
  direction: SortDirection = 'desc'
) {
  const dirSign = direction === 'asc' ? -1 : 1
  const filtered = rankByRevenue(rows, currency)
  const sorted = [...filtered].sort((left, right) => {
    if (sort === 'charges') {
      if (right.charge_count !== left.charge_count) {
        return (right.charge_count - left.charge_count) * dirSign
      }
      return (
        compareAtoms(
          right.net_customer_revenue_atoms,
          left.net_customer_revenue_atoms
        ) * dirSign
      )
    }
    if (sort === 'margin') {
      if (
        left.gross_margin_atoms === null &&
        right.gross_margin_atoms === null
      ) {
        return (
          compareAtoms(
            right.net_customer_revenue_atoms,
            left.net_customer_revenue_atoms
          ) * dirSign
        )
      }
      if (left.gross_margin_atoms === null) return 1
      if (right.gross_margin_atoms === null) return -1
      const marginCmp =
        compareAtoms(right.gross_margin_atoms, left.gross_margin_atoms) *
        dirSign
      if (marginCmp !== 0) return marginCmp
      return (
        compareAtoms(
          right.net_customer_revenue_atoms,
          left.net_customer_revenue_atoms
        ) * dirSign
      )
    }
    return (
      compareAtoms(
        right.net_customer_revenue_atoms,
        left.net_customer_revenue_atoms
      ) * dirSign
    )
  })

  const totalPositiveRevenue = filtered.reduce((acc, row) => {
    const val = BigInt(row.net_customer_revenue_atoms)
    return val > 0n ? acc + val : acc
  }, 0n)
  const totalRevenue = filtered.reduce(
    (acc, row) => acc + safeBigInt(row.net_customer_revenue_atoms),
    0n
  )
  const totalCharges = filtered.reduce((acc, row) => acc + row.charge_count, 0)

  let knownMarginRevenue = 0n
  let knownMarginSum = 0n
  let hasPendingFx = false
  for (const row of filtered) {
    if (row.gross_margin_atoms === null) {
      hasPendingFx = true
      continue
    }
    knownMarginRevenue += safeBigInt(row.net_customer_revenue_atoms)
    knownMarginSum += safeBigInt(row.gross_margin_atoms)
  }
  const overallMarginRatePct = marginRatePercent(
    knownMarginSum.toString(),
    knownMarginRevenue.toString()
  )

  const byRevenue = filtered.filter(
    (row) => BigInt(row.net_customer_revenue_atoms) > 0n
  )

  const topFive = byRevenue.slice(0, 5)
  const rest = byRevenue.slice(5)
  const donutSlices: DimensionDonutSlice[] = topFive.map((row, idx) => {
    const atoms = row.net_customer_revenue_atoms
    const sharePct =
      totalPositiveRevenue > 0n
        ? Number((BigInt(atoms) * 1000n) / totalPositiveRevenue) / 10
        : 0
    return {
      key: row.key,
      label: labelOf(row.key),
      atoms,
      value: atomsToNumber(atoms),
      sharePct,
      chargeCount: row.charge_count,
      color: dimensionSliceColors[idx % 5]!,
    }
  })

  if (rest.length > 0) {
    const otherAtoms = rest.reduce(
      (acc, row) => acc + BigInt(row.net_customer_revenue_atoms),
      0n
    )
    const otherCharges = rest.reduce((acc, row) => acc + row.charge_count, 0)
    if (otherAtoms > 0n) {
      donutSlices.push({
        key: '__other__',
        label: `其他 ${rest.length} 项`,
        atoms: otherAtoms.toString(),
        value: atomsToNumber(otherAtoms.toString()),
        sharePct:
          totalPositiveRevenue > 0n
            ? Number((otherAtoms * 1000n) / totalPositiveRevenue) / 10
            : 0,
        chargeCount: otherCharges,
        color: dimensionSliceColors[5],
        isOther: true,
      })
    }
  }

  const items: DimensionBarRow[] = sorted.map((row) => {
    const sharePct =
      totalPositiveRevenue > 0n &&
      safeBigInt(row.net_customer_revenue_atoms) > 0n
        ? Number(
            (safeBigInt(row.net_customer_revenue_atoms) * 1000n) /
              totalPositiveRevenue
          ) / 10
        : 0
    const chargeSharePct =
      totalCharges > 0
        ? Math.round((row.charge_count / totalCharges) * 1000) / 10
        : 0
    return {
      key: row.key,
      label: labelOf(row.key),
      currency: row.currency,
      revenueAtoms: row.net_customer_revenue_atoms,
      revenue: atomsToNumber(row.net_customer_revenue_atoms),
      costAtoms: row.supplier_cost_atoms,
      cost:
        row.supplier_cost_atoms === null
          ? null
          : atomsToNumber(row.supplier_cost_atoms),
      marginAtoms: row.gross_margin_atoms,
      margin:
        row.gross_margin_atoms === null
          ? null
          : atomsToNumber(row.gross_margin_atoms),
      marginRatePct: marginRatePercent(
        row.gross_margin_atoms,
        row.net_customer_revenue_atoms
      ),
      chargeCount: row.charge_count,
      sharePct,
      chargeSharePct,
      avgTicketAtoms: averageAtomsPerCharge(
        row.net_customer_revenue_atoms,
        row.charge_count
      ),
    }
  })

  const maxScale = items.reduce((max, row) => {
    const rev = Math.max(0, row.revenue)
    const cost = row.cost === null ? 0 : Math.max(0, row.cost)
    return Math.max(max, rev, cost)
  }, 0)

  const maxAbsMargin = items.reduce((max, row) => {
    if (row.margin === null) return max
    return Math.max(max, Math.abs(row.margin))
  }, 0)

  const maxCharges = items.reduce(
    (max, row) => Math.max(max, row.chargeCount),
    0
  )

  const hasNegativeMargin = items.some(
    (row) => row.margin !== null && row.margin < 0
  )

  return {
    rows: sorted,
    items,
    totalRevenueAtoms: totalRevenue.toString(),
    totalKnownMarginAtoms: knownMarginSum.toString(),
    totalCharges,
    overallMarginRatePct,
    hasPendingFx,
    hasNegativeMargin,
    maxScale,
    maxAbsMargin,
    maxCharges,
    donutSlices,
    topBars: items.slice(0, 10),
  }
}
