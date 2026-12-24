import { type CurrencyRollupSummary } from '@/api/ops'
import {
  atomsToDecimal,
  currencySymbolFor,
  formatCurrencyAtoms,
  getCurrencyMeta,
  groupThousands,
  type CurrencyRegistry,
} from '@/lib/money'

const SERIES_COLORS = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--chart-series-neutral)',
] as const

export type CurrencyDonutSlice = {
  code: string
  color: string
  weightValue: number
  sharePct: number
  reportingAtoms: string | null
  summary: CurrencyRollupSummary
}

export function formatCompactCenterTotal(
  atoms: string,
  currency: string,
  registry: CurrencyRegistry
): string {
  const num = Number(atomsToDecimal(atoms, currency, { registry }))
  const sym = currencySymbolFor(currency, registry)
  const suffix = currency === 'POINTS' ? ' pts' : ''
  const prefix = currency === 'POINTS' ? '' : sym
  const abs = Math.abs(num)
  const sign = num < 0 ? '-' : ''
  if (abs >= 1_000_000) {
    return `${sign}${prefix}${(abs / 1_000_000).toFixed(1)}M${suffix}`
  }
  if (abs >= 1_000) {
    return `${sign}${prefix}${(abs / 1_000).toFixed(1)}k${suffix}`
  }
  if (abs === 0) {
    return `${prefix}0${suffix}`
  }
  if (abs < 0.01) {
    return `${sign}${prefix}${abs.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}${suffix}`
  }
  return `${sign}${prefix}${Number.isInteger(abs) ? abs.toFixed(0) : abs.toFixed(1)}${suffix}`
}

export function formatReportingEquivalent(
  atoms: string,
  reportingCurrency: string,
  registry: CurrencyRegistry
): string {
  const num = Number(atomsToDecimal(atoms, reportingCurrency, { registry }))
  if (!Number.isFinite(num)) {
    return formatCurrencyAtoms(atoms, reportingCurrency, { registry })
  }
  const abs = Math.abs(num)
  if (abs === 0) {
    return formatCurrencyAtoms('0', reportingCurrency, { registry })
  }
  const meta = getCurrencyMeta(reportingCurrency, registry)
  const symbol = meta?.symbol ?? reportingCurrency
  const isPrefix = meta?.kind !== 'VIRTUAL' && !/^[A-Za-z0-9\s]+$/.test(symbol)
  const sign = num < 0 ? '-' : ''
  const formatted =
    abs >= 0.01
      ? groupThousands(abs.toFixed(2))
      : abs >= 0.0001
        ? abs.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
        : abs.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') || '0'
  return isPrefix
    ? `${sign}${symbol}${formatted}`
    : `${sign}${formatted} ${symbol}`
}

export function computeCurrencyDonutSlices(
  revenueByCurrency: Record<string, CurrencyRollupSummary>,
  reportingCurrency: string,
  registry: CurrencyRegistry
): CurrencyDonutSlice[] {
  const entries = Object.entries(revenueByCurrency)
  const weighted = entries.map(([code, summary], index) => {
    const hasReporting =
      summary.net_revenue_reporting_atoms !== null &&
      summary.net_revenue_reporting_atoms !== undefined
    const reportingAtoms = hasReporting
      ? summary.net_revenue_reporting_atoms!
      : null
    let weightValue: number
    if (reportingAtoms !== null) {
      const converted = Number(
        atomsToDecimal(reportingAtoms, reportingCurrency, { registry })
      )
      weightValue = Number.isFinite(converted) ? Math.max(0, converted) : 0
    } else {
      const raw = Number(
        atomsToDecimal(summary.net_revenue_atoms, code, { registry })
      )
      const positiveRaw = Number.isFinite(raw) ? Math.max(0, raw) : 0
      weightValue = code === 'POINTS' ? positiveRaw / 1000 : positiveRaw
    }
    return {
      code,
      color: SERIES_COLORS[index % SERIES_COLORS.length]!,
      weightValue,
      reportingAtoms,
      summary,
    }
  })

  const totalWeight = weighted.reduce((sum, s) => sum + s.weightValue, 0)
  return weighted.map((slice) => ({
    ...slice,
    sharePct: totalWeight > 0 ? (slice.weightValue / totalWeight) * 100 : 0,
  }))
}
