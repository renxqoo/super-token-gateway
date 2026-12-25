import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import {
  formatRateWithCurrency,
  parseRatePerMillionNumber,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { AlertTriangle, TrendingUp } from 'lucide-react'
import { type FxRateVersionView } from '@/api/currencies'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { atomRationalToDisplayRate, formatRationalDisplay } from '@/lib/pricing'
import { WILDCARD_MODEL } from './pricing-version-payload'

type RateMarginComparison = {
  readonly customerRate: number
  readonly supplierRate: number
  readonly marginPct: number
  readonly isNegative: boolean
}

type SimpleLiveMarginPreview = {
  readonly supplierVersion: PriceVersionView
  readonly customerCurrency: string
  readonly fxLabel: string | null
  readonly input: RateMarginComparison | null
  readonly output: RateMarginComparison | null
  readonly blendedMarginPct: number | null
  readonly isNegative: boolean
  readonly isLowMargin: boolean
}

function parseNonNegativeRate(raw: string): number | null {
  const value = parseRatePerMillionNumber(raw)
  if (value === null || !Number.isFinite(value) || value < 0) return null
  return value
}

function resolveActiveFxConversion(
  fromCurrency: string,
  toCurrency: string,
  fxRates: readonly FxRateVersionView[],
  nowMs: number
): { multiplier: number; label: string } | null {
  if (fromCurrency === toCurrency) {
    return { multiplier: 1, label: '' }
  }
  const active = fxRates
    .filter((fx) => {
      if (fx.cancelled_at) return false
      const fromMs = Date.parse(fx.effective_from)
      if (!Number.isFinite(fromMs) || fromMs > nowMs) return false
      if (fx.effective_to) {
        const toMs = Date.parse(fx.effective_to)
        if (!Number.isFinite(toMs) || toMs <= nowMs) return false
      }
      return (
        (fx.base_currency === fromCurrency &&
          fx.quote_currency === toCurrency) ||
        (fx.base_currency === toCurrency && fx.quote_currency === fromCurrency)
      )
    })
    .sort((a, b) => {
      const effDiff =
        Date.parse(b.effective_from) - Date.parse(a.effective_from)
      if (effDiff !== 0) return effDiff
      return Date.parse(b.created_at) - Date.parse(a.created_at)
    })

  const direct = active.find(
    (fx) =>
      fx.base_currency === fromCurrency && fx.quote_currency === toCurrency
  )
  if (direct) {
    const num = Number(direct.rate_numerator)
    const den = Number(direct.rate_denominator)
    const multiplier = num / den
    if (!Number.isFinite(multiplier) || multiplier <= 0) return null
    const fmt = formatRationalDisplay(
      direct.rate_numerator,
      direct.rate_denominator
    )
    return {
      multiplier,
      label: `1 ${fromCurrency} = ${fmt.decimal} ${toCurrency}`,
    }
  }

  const inverse = active.find(
    (fx) =>
      fx.base_currency === toCurrency && fx.quote_currency === fromCurrency
  )
  if (inverse) {
    const num = Number(inverse.rate_denominator)
    const den = Number(inverse.rate_numerator)
    const multiplier = num / den
    if (!Number.isFinite(multiplier) || multiplier <= 0) return null
    const fmt = formatRationalDisplay(
      inverse.rate_denominator,
      inverse.rate_numerator
    )
    return {
      multiplier,
      label: `1 ${fromCurrency} = ${fmt.decimal} ${toCurrency}`,
    }
  }

  return null
}

function compareRates(
  customerRate: number | null,
  supplierRate: number | null
): RateMarginComparison | null {
  if (customerRate === null || supplierRate === null) return null
  const diff = customerRate - supplierRate
  const marginPct =
    customerRate > 0 ? (diff / customerRate) * 100 : supplierRate > 0 ? -100 : 0
  return {
    customerRate,
    supplierRate,
    marginPct,
    isNegative: customerRate < supplierRate - 1e-12,
  }
}

function findMatchingSupplierCandidates(
  existingVersions: readonly PriceVersionView[],
  modelId: string,
  operation: PricingOperation
): PriceVersionView[] {
  const targetModelId = modelId === WILDCARD_MODEL ? null : modelId
  const structured = existingVersions.filter(
    (ver) =>
      ver.side === 'SUPPLIER' &&
      ver.model_id === targetModelId &&
      !ver.pricing_spec.formula &&
      (ver.rates.input_tokens !== undefined ||
        ver.rates.output_tokens !== undefined) &&
      (ver.operation === operation || ver.operation === '*')
  )
  const exactOp = structured.filter((ver) => ver.operation === operation)
  const pool = exactOp.length > 0 ? exactOp : structured
  return [...pool].sort((a, b) => b.version - a.version)
}

function computeSimpleLiveMarginPreview({
  existingVersions,
  modelId,
  operation,
  currency,
  customerInputRaw,
  customerOutputRaw,
  fxRates,
  registry,
  nowMs,
}: {
  existingVersions: readonly PriceVersionView[]
  modelId: string
  operation: PricingOperation
  currency: string
  customerInputRaw: string
  customerOutputRaw: string
  fxRates: readonly FxRateVersionView[]
  registry: CurrencyRegistry
  nowMs: number
}): SimpleLiveMarginPreview | null {
  const candidates = findMatchingSupplierCandidates(
    existingVersions,
    modelId,
    operation
  )
  if (candidates.length === 0) return null

  let chosen: PriceVersionView | null =
    candidates.find((item) => item.currency === currency) ?? null
  let fxMultiplier = 1
  let fxLabel: string | null = null

  if (!chosen) {
    const ordered = [
      ...candidates.filter((item) => item.currency === 'USD'),
      ...candidates.filter((item) => item.currency !== 'USD'),
    ]
    for (const candidate of ordered) {
      const fx = resolveActiveFxConversion(
        candidate.currency,
        currency,
        fxRates,
        nowMs
      )
      if (fx) {
        chosen = candidate
        fxMultiplier = fx.multiplier
        fxLabel = fx.label
        break
      }
    }
  }

  if (!chosen) return null

  const custIn = parseNonNegativeRate(customerInputRaw)
  const custOut = parseNonNegativeRate(customerOutputRaw)
  if (custIn === null && custOut === null) return null

  const supInRaw = parseRatePerMillionNumber(
    atomRationalToDisplayRate(
      chosen.rates.input_tokens,
      chosen.currency,
      true,
      registry
    )
  )
  const supOutRaw = parseRatePerMillionNumber(
    atomRationalToDisplayRate(
      chosen.rates.output_tokens,
      chosen.currency,
      true,
      registry
    )
  )

  const supIn = supInRaw !== null ? supInRaw * fxMultiplier : null
  const supOut = supOutRaw !== null ? supOutRaw * fxMultiplier : null

  const input = compareRates(custIn, supIn)
  const output = compareRates(custOut, supOut)
  if (!input && !output) return null

  let blendedMarginPct: number | null = null
  let blendedNegative = false
  if (input && output) {
    const custSample = input.customerRate * 4 + output.customerRate
    const supSample = input.supplierRate * 4 + output.supplierRate
    blendedMarginPct =
      custSample > 0
        ? ((custSample - supSample) / custSample) * 100
        : supSample > 0
          ? -100
          : 0
    blendedNegative = custSample < supSample - 1e-12
  }

  const isNegative = Boolean(
    input?.isNegative || output?.isNegative || blendedNegative
  )
  const isLowMargin =
    !isNegative &&
    ((blendedMarginPct !== null && blendedMarginPct < 10) ||
      (input !== null && input.marginPct < 10) ||
      (output !== null && output.marginPct < 10))

  return {
    supplierVersion: chosen,
    customerCurrency: currency,
    fxLabel,
    input,
    output,
    blendedMarginPct,
    isNegative,
    isLowMargin,
  }
}

function formatPct(pct: number): string {
  return pct > 0 ? `+${pct.toFixed(1)}%` : `${pct.toFixed(1)}%`
}

export function PricingSimpleMarginPreview({
  existingVersions,
  modelId,
  operation,
  currency,
  customerInputRaw,
  customerOutputRaw,
  registry,
}: {
  existingVersions: readonly PriceVersionView[]
  modelId: string
  operation: PricingOperation
  currency: string
  customerInputRaw: string
  customerOutputRaw: string
  registry: CurrencyRegistry
}) {
  const [nowMs] = useState(() => Date.now())

  const supplierCandidates = useMemo(
    () => findMatchingSupplierCandidates(existingVersions, modelId, operation),
    [existingVersions, modelId, operation]
  )

  const needsFx = useMemo(
    () =>
      supplierCandidates.length > 0 &&
      !supplierCandidates.some((item) => item.currency === currency),
    [supplierCandidates, currency]
  )

  const fxQuery = useQuery({
    queryKey: ['admin-fx-rates', 'all', 'all', false],
    queryFn: () =>
      currenciesApi.listFxRates({ include_cancelled: false, limit: 100 }),
    enabled: needsFx,
    retry: false,
    staleTime: 60_000,
  })

  const preview = useMemo(
    () =>
      computeSimpleLiveMarginPreview({
        existingVersions,
        modelId,
        operation,
        currency,
        customerInputRaw,
        customerOutputRaw,
        fxRates: fxQuery.data?.items ?? [],
        registry,
        nowMs,
      }),
    [
      existingVersions,
      modelId,
      operation,
      currency,
      customerInputRaw,
      customerOutputRaw,
      fxQuery.data?.items,
      registry,
      nowMs,
    ]
  )

  if (!preview) return null

  const toneClass = preview.isNegative
    ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
    : preview.isLowMargin
      ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
      : 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'

  return (
    <div
      role='status'
      aria-label='实时参考毛利预览'
      className={cn('shrink-0 border-t px-7 py-2.5 text-[12px]', toneClass)}
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5 font-semibold'>
          {preview.isNegative ? (
            <AlertTriangle className='size-3.5 shrink-0' />
          ) : (
            <TrendingUp className='size-3.5 shrink-0' />
          )}
          <span>
            实时参考毛利预览
            {preview.isNegative
              ? '（存在负毛利，低于参考上游成本）'
              : preview.isLowMargin
                ? '（毛利率较低）'
                : ''}
          </span>
        </div>
        {preview.blendedMarginPct !== null && (
          <span className='font-mono-tabular font-semibold whitespace-nowrap'>
            4:1 综合毛利 {formatPct(preview.blendedMarginPct)}
          </span>
        )}
      </div>
      <div className='font-mono-tabular mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11.5px]'>
        {preview.input && (
          <span>
            输入：
            {formatRateWithCurrency(
              String(preview.input.customerRate),
              preview.customerCurrency,
              '1M',
              registry
            )}{' '}
            vs 成本{' '}
            {formatRateWithCurrency(
              String(preview.input.supplierRate),
              preview.customerCurrency,
              '1M',
              registry
            )}{' '}
            ({formatPct(preview.input.marginPct)})
          </span>
        )}
        {preview.output && (
          <span>
            输出：
            {formatRateWithCurrency(
              String(preview.output.customerRate),
              preview.customerCurrency,
              '1M',
              registry
            )}{' '}
            vs 成本{' '}
            {formatRateWithCurrency(
              String(preview.output.supplierRate),
              preview.customerCurrency,
              '1M',
              registry
            )}{' '}
            ({formatPct(preview.output.marginPct)})
          </span>
        )}
        {preview.fxLabel && (
          <span className='opacity-85'>按生效汇率 {preview.fxLabel} 折算</span>
        )}
      </div>
    </div>
  )
}
