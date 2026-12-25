import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  atomsToDecimal,
  formatCurrencyAtoms,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  dailyUsageBuckets,
  hourlyUsageBuckets,
  sumUsageTokenCounts,
  totalUsageTokens,
  type SettlementCurrency,
} from '@gateway/kernel'
import { type UsageChartPoint } from '@/api/billing'

export type ChartMetric = 'spend' | 'requests' | 'tokens'

const DAY_MS = 86_400_000

export const chartMetricLabels: Record<ChartMetric, string> = {
  spend: '消费金额',
  requests: '请求数',
  tokens: 'Token 用量',
}

export function pointMetric(
  point: UsageChartPoint,
  metric: ChartMetric,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
) {
  if (metric === 'requests') return point.request_count
  if (metric === 'tokens') return Number(totalUsageTokens(point))
  const value = Number(atomsToDecimal(point.customer_atoms, currency, catalog))
  return Number.isFinite(value) ? value : 0
}

export function formatChartValue(
  point: UsageChartPoint,
  metric: ChartMetric,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
) {
  if (metric === 'spend') {
    return formatCurrencyAtoms(point.customer_atoms, currency, {
      minDecimals: 0,
      catalog,
    })
  }
  if (metric === 'tokens') {
    return totalUsageTokens(point).toLocaleString('zh-CN')
  }
  return point.request_count.toLocaleString('zh-CN')
}

export function combineUsage(
  left: UsageChartPoint,
  right: UsageChartPoint,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
): UsageChartPoint {
  const customer_atoms = (
    BigInt(left.customer_atoms) + BigInt(right.customer_atoms)
  ).toString()
  return {
    ...left,
    ...sumUsageTokenCounts(left, right),
    customer_atoms,
    customer_decimal: atomsToDecimal(customer_atoms, currency, catalog),
    request_count: left.request_count + right.request_count,
  }
}

export function formatAxisTick(value: number, metric: ChartMetric) {
  if (value === 0) return '0'
  if (metric === 'spend') {
    if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
    if (value >= 10) return value.toFixed(1)
    if (value >= 1) return value.toFixed(2)
    return Number(value.toPrecision(2)).toString()
  }
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

export function niceAxisMax(rawMax: number, metric: ChartMetric) {
  if (rawMax <= 0) return metric === 'spend' ? 1 : 4
  const exp = Math.floor(Math.log10(rawMax))
  const mag = 10 ** exp
  const norm = rawMax / mag
  const step =
    norm <= 1
      ? 1
      : norm <= 1.2
        ? 1.2
        : norm <= 2
          ? 2
          : norm <= 4
            ? 4
            : norm <= 8
              ? 8
              : 10
  return step * mag
}

export function buildMonotonePath(
  coords: Array<{ x: number; y: number }>,
  yFloor: number
) {
  if (coords.length === 0) return ''
  if (coords.length === 1)
    return `M ${coords[0]!.x.toFixed(2)} ${coords[0]!.y.toFixed(2)}`
  const n = coords.length
  const dx: number[] = []
  const dy: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dxi = coords[i + 1]!.x - coords[i]!.x
    const dyi = coords[i + 1]!.y - coords[i]!.y
    dx.push(dxi)
    dy.push(dyi)
    slopes.push(dxi === 0 ? 0 : dyi / dxi)
  }
  const tangents = new Array<number>(n).fill(0)
  tangents[0] = slopes[0] ?? 0
  tangents[n - 1] = slopes[n - 2] ?? 0
  for (let i = 1; i < n - 1; i++) {
    const prev = slopes[i - 1]!
    const next = slopes[i]!
    if (prev * next <= 0) {
      tangents[i] = 0
    } else {
      tangents[i] = (prev + next) / 2
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const m = slopes[i]!
    if (m === 0) {
      tangents[i] = 0
      tangents[i + 1] = 0
    } else {
      const a = tangents[i]! / m
      const b = tangents[i + 1]! / m
      const h = Math.hypot(a, b)
      if (h > 3) {
        const scale = 3 / h
        tangents[i] = scale * a * m
        tangents[i + 1] = scale * b * m
      }
    }
  }
  let d = `M ${coords[0]!.x.toFixed(2)} ${coords[0]!.y.toFixed(2)}`
  for (let i = 0; i < n - 1; i++) {
    const p0 = coords[i]!
    const p1 = coords[i + 1]!
    const step = dx[i]! / 3
    const cp1y = Math.min(yFloor, p0.y + tangents[i]! * step)
    const cp2y = Math.min(yFloor, p1.y - tangents[i + 1]! * step)
    d += ` C ${(p0.x + step).toFixed(2)} ${cp1y.toFixed(2)}, ${(p1.x - step).toFixed(2)} ${cp2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`
  }
  return d
}

export function emptyChartPoint(bucket: string): UsageChartPoint {
  return {
    bucket,
    request_count: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_input_tokens: 0,
    reasoning_tokens: 0,
    customer_atoms: '0',
    customer_decimal: '0',
  }
}

function buildRangeDailySeries(
  items: UsageChartPoint[],
  fromDay: string,
  toDay: string,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
): UsageChartPoint[] {
  const byDay = new Map<number, UsageChartPoint>()
  let earliest = Date.parse(`${fromDay.slice(0, 10)}T00:00:00Z`)
  let latest = Date.parse(`${toDay.slice(0, 10)}T00:00:00Z`)
  for (const item of items) {
    const ts = Date.parse(`${item.bucket.slice(0, 10)}T00:00:00Z`)
    if (!Number.isFinite(ts)) continue
    const dayKey = new Date(ts).toISOString().slice(0, 10)
    const existing = byDay.get(ts)
    byDay.set(
      ts,
      existing
        ? combineUsage(existing, item, currency, catalog)
        : { ...item, bucket: dayKey }
    )
    if (!Number.isFinite(earliest) || ts < earliest) earliest = ts
    if (!Number.isFinite(latest) || ts > latest) latest = ts
  }
  if (
    !Number.isFinite(earliest) ||
    !Number.isFinite(latest) ||
    latest < earliest
  ) {
    return items
  }
  const spanDays = Math.round((latest - earliest) / DAY_MS)
  if (spanDays <= 180) {
    for (let ts = earliest; ts <= latest; ts += DAY_MS) {
      if (!byDay.has(ts)) {
        byDay.set(ts, emptyChartPoint(new Date(ts).toISOString().slice(0, 10)))
      }
    }
  } else {
    const steps = 90
    for (let i = 0; i <= steps; i++) {
      const ts = earliest + Math.round((i * spanDays) / steps) * DAY_MS
      if (!byDay.has(ts)) {
        byDay.set(ts, emptyChartPoint(new Date(ts).toISOString().slice(0, 10)))
      }
    }
  }
  return [...byDay.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, point]) => point)
}

export function buildContinuousSeries(
  items: UsageChartPoint[],
  granularity: 'day' | 'hour',
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog,
  fromDay?: string,
  toDay?: string
): { points: UsageChartPoint[]; singleLocalDay: boolean } {
  if (granularity === 'day' && fromDay && toDay) {
    return {
      points: buildRangeDailySeries(items, fromDay, toDay, currency, catalog),
      singleLocalDay: false,
    }
  }
  const { buckets, singleLocalDay } =
    granularity === 'hour'
      ? hourlyUsageBuckets(items)
      : { buckets: dailyUsageBuckets(items), singleLocalDay: false }
  if (buckets.length === 0) return { points: items, singleLocalDay }
  const points = buckets.map(({ bucket, entries }) => {
    const first = entries[0]
    if (!first) return emptyChartPoint(bucket)
    return entries
      .slice(1)
      .reduce((acc, next) => combineUsage(acc, next, currency, catalog), {
        ...first,
        bucket,
      })
  })
  return { points, singleLocalDay }
}

export function shortChartLabel(
  bucket: string,
  granularity: 'day' | 'hour',
  singleLocalDay: boolean
) {
  if (granularity === 'day') return bucket.slice(5, 10)
  const local = formatDateTime(bucket)
  return singleLocalDay ? local.slice(11, 16) : local.slice(5, 16)
}
