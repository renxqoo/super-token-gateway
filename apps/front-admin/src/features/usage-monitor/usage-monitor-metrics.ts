import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { type AdminUsageMonitorFinding } from '@/api/observability'

export type MetricTile = {
  label: string
  value: string
  tone: 'neutral' | 'danger' | 'brand'
}

export type SpendMetricSummary = {
  findingCurrency: string
  thresholdCurrency: string
  baseline24hAtoms: string | null
  effectiveMinThresholdAtoms: string | null
  minThresholdAtoms: string | null
  thresholdFxApplied: boolean
}

export function resolveFindingCurrency(
  finding: AdminUsageMonitorFinding
): string {
  const m = finding.metrics as Record<string, unknown>
  if (typeof m.currency === 'string' && m.currency.trim()) {
    return m.currency.trim().toUpperCase()
  }
  if (finding.organization_currency && finding.organization_currency.trim()) {
    return finding.organization_currency.trim().toUpperCase()
  }
  return 'USD'
}

function resolveThresholdCurrency(metrics: Record<string, unknown>): string {
  if (
    typeof metrics.min_spend_threshold_currency === 'string' &&
    metrics.min_spend_threshold_currency.trim()
  ) {
    return metrics.min_spend_threshold_currency.trim().toUpperCase()
  }
  return 'USD'
}

function readNumberMetric(
  metrics: Record<string, unknown>,
  keys: readonly string[]
): number | null {
  for (const key of keys) {
    const raw = metrics[key]
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw
    if (typeof raw === 'string' && raw.trim() !== '') {
      const parsed = Number(raw)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

function readAtomsMetric(
  metrics: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const raw = metrics[key]
    if (typeof raw === 'string' && /^-?\d+$/.test(raw)) return raw
  }
  return null
}

export function extractSpendMetricSummary(
  finding: AdminUsageMonitorFinding
): SpendMetricSummary | null {
  const m = finding.metrics as Record<string, unknown>
  const findingCurrency = resolveFindingCurrency(finding)
  const thresholdCurrency = resolveThresholdCurrency(m)
  const baseline24hAtoms = readAtomsMetric(m, ['baseline_24h_atoms'])
  const effectiveMinThresholdAtoms = readAtomsMetric(m, [
    'effective_min_spend_threshold_atoms',
  ])
  const minThresholdAtoms = readAtomsMetric(m, ['min_spend_threshold_atoms'])
  const thresholdFxApplied =
    m.threshold_fx_applied === true ||
    (Boolean(effectiveMinThresholdAtoms) &&
      thresholdCurrency !== findingCurrency)

  if (!baseline24hAtoms && !effectiveMinThresholdAtoms && !minThresholdAtoms) {
    return null
  }
  return {
    findingCurrency,
    thresholdCurrency,
    baseline24hAtoms,
    effectiveMinThresholdAtoms,
    minThresholdAtoms,
    thresholdFxApplied,
  }
}

export function extractHighlightTiles(
  finding: AdminUsageMonitorFinding,
  registry: CurrencyRegistry
): MetricTile[] {
  const m = finding.metrics as Record<string, unknown>
  const findingCurrency = resolveFindingCurrency(finding)
  const thresholdCurrency = resolveThresholdCurrency(m)
  const tiles: MetricTile[] = []

  const baselineAvgPerMinAtoms = readAtomsMetric(m, [
    'baseline_avg_per_minute_atoms',
  ])
  const effectiveMinAtoms = readAtomsMetric(m, [
    'effective_min_spend_threshold_atoms',
  ])
  const baselineOrHourlyAtoms = readAtomsMetric(m, [
    'baseline_atoms',
    'baseline_hourly_atoms',
  ])
  const minSpendThresholdAtoms = readAtomsMetric(m, [
    'min_spend_threshold_atoms',
  ])
  const observedAtoms = readAtomsMetric(m, [
    'minute_spend_atoms',
    'current_atoms',
    'observed_atoms',
  ])
  const baselineHourlyUsd = readNumberMetric(m, ['baseline_hourly_usd'])
  const observedHourlyUsd = readNumberMetric(m, ['observed_hourly_usd'])
  const multiplier = readNumberMetric(m, [
    'multiplier_observed',
    'multiplier',
    'spike_ratio',
  ])

  if (baselineAvgPerMinAtoms) {
    tiles.push({
      label: '分钟均值基线',
      value: formatCurrencyAtoms(baselineAvgPerMinAtoms, findingCurrency, {
        registry,
      }),
      tone: 'neutral',
    })
  } else if (baselineOrHourlyAtoms) {
    tiles.push({
      label: '基线 / 阈值',
      value: formatCurrencyAtoms(baselineOrHourlyAtoms, findingCurrency, {
        registry,
      }),
      tone: 'neutral',
    })
  } else if (effectiveMinAtoms) {
    tiles.push({
      label: '生效最低阈值',
      value: formatCurrencyAtoms(effectiveMinAtoms, findingCurrency, {
        registry,
      }),
      tone: 'neutral',
    })
  } else if (minSpendThresholdAtoms) {
    tiles.push({
      label: '基线 / 阈值',
      value: formatCurrencyAtoms(minSpendThresholdAtoms, thresholdCurrency, {
        registry,
      }),
      tone: 'neutral',
    })
  } else if (baselineHourlyUsd !== null) {
    tiles.push({
      label: '小时基线',
      value: `$${baselineHourlyUsd.toFixed(2)}/h`,
      tone: 'neutral',
    })
  }
  if (observedAtoms) {
    tiles.push({
      label: '当前窗口观测',
      value: formatCurrencyAtoms(observedAtoms, findingCurrency, { registry }),
      tone: 'danger',
    })
  } else if (observedHourlyUsd !== null) {
    tiles.push({
      label: '当前窗口观测',
      value: `$${observedHourlyUsd.toFixed(2)}/h`,
      tone: 'danger',
    })
  }
  if (multiplier !== null) {
    tiles.push({
      label: '突增倍率',
      value: `${multiplier.toFixed(2)}x`,
      tone: 'brand',
    })
  }

  if (tiles.length === 0) {
    const errorCount = readNumberMetric(m, [
      'error_count',
      'errors',
      'ip_block_count',
      'blocked_count',
      'reject_count',
      'rejected_count',
    ])
    const threshold = readNumberMetric(m, ['threshold', 'min_requests'])
    const rejectBps = readNumberMetric(m, ['reject_rate_bps'])
    const totalReq = readNumberMetric(m, [
      'total_count',
      'request_count',
      'total_requests',
    ])

    if (threshold !== null) {
      tiles.push({
        label: '触发阈值',
        value: threshold.toLocaleString(),
        tone: 'neutral',
      })
    }
    if (errorCount !== null) {
      tiles.push({
        label: '异常计数',
        value: errorCount.toLocaleString(),
        tone: 'danger',
      })
    }
    if (rejectBps !== null) {
      tiles.push({
        label: '拒绝率',
        value: `${(rejectBps / 100).toFixed(1)}%`,
        tone: 'brand',
      })
    } else if (totalReq !== null) {
      tiles.push({
        label: '窗口请求数',
        value: totalReq.toLocaleString(),
        tone: 'brand',
      })
    }
  }

  return tiles.slice(0, 3)
}
