import { type Dimension } from '@gateway/ai/values'
import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import {
  type CliffRule,
  type PricingSpec,
  type Rational,
} from '@gateway/kernel'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { displayRateToAtomRational, isPerMillionDimension } from '@/lib/pricing'
import { type ExtraRateRow } from './pricing-formula-helpers'
import {
  EDITABLE_CLIFF_RATE_DIMS,
  extractPreservedCliffRates,
  type TextFieldState,
} from './pricing-version-initializers'
import { type CliffRow } from './pricing-version-text-fields'

export function applyTextPricingPayload({
  operation,
  currency,
  textFields,
  extraRates,
  cliffEnabled,
  cliffRows,
  initialVersion,
  preserveInitialRates,
  registry,
  rates,
  pricingSpec,
}: {
  operation: PricingOperation
  currency: string
  textFields: TextFieldState
  extraRates: readonly ExtraRateRow[] | undefined
  cliffEnabled: boolean
  cliffRows: readonly CliffRow[]
  initialVersion: PriceVersionView | null | undefined
  preserveInitialRates: boolean
  registry: CurrencyRegistry
  rates: Partial<Record<Dimension, Rational>>
  pricingSpec: PricingSpec
}) {
  if (textFields.textInput.trim()) {
    rates.input_tokens = displayRateToAtomRational(
      textFields.textInput,
      currency,
      true,
      registry
    )
  }
  if (textFields.textOutput.trim()) {
    rates.output_tokens = displayRateToAtomRational(
      textFields.textOutput,
      currency,
      true,
      registry
    )
  }
  if (textFields.textCacheRead.trim()) {
    rates.cached_input_tokens = displayRateToAtomRational(
      textFields.textCacheRead,
      currency,
      true,
      registry
    )
  }
  if (textFields.textCacheWrite5m.trim()) {
    rates.cache_write_5m_tokens = displayRateToAtomRational(
      textFields.textCacheWrite5m,
      currency,
      true,
      registry
    )
  }
  if (textFields.textCacheWrite1h.trim()) {
    rates.cache_write_1h_tokens = displayRateToAtomRational(
      textFields.textCacheWrite1h,
      currency,
      true,
      registry
    )
  }
  if (operation === 'rerank' && textFields.searchUnitRate.trim()) {
    rates.search_units = displayRateToAtomRational(
      textFields.searchUnitRate,
      currency,
      false,
      registry
    )
  }
  for (const row of extraRates ?? []) {
    if (!row.rate.trim()) continue
    rates[row.dimension] = displayRateToAtomRational(
      row.rate,
      currency,
      isPerMillionDimension(row.dimension),
      registry
    )
  }
  if (textFields.textReasoning.trim()) {
    pricingSpec.reasoning_rate = displayRateToAtomRational(
      textFields.textReasoning,
      currency,
      true,
      registry
    )
  }
  if (!cliffEnabled) return

  if (cliffRows.length < 2) {
    throw new Error('长上下文阶梯至少需要 2 个档位（含 0 起始档）')
  }
  const initialCliffTiers = initialVersion?.pricing_spec.cliff?.tiers ?? []
  const tiers: CliffRule['tiers'] = cliffRows.map((row, idx) => {
    const minStr = idx === 0 ? '0' : row.minDriver.trim()
    if (!/^(0|[1-9][0-9]*)$/.test(minStr)) {
      throw new Error(`第 ${idx + 1} 档起始 Token 阈值必须为非负整数`)
    }
    const tierRates: Partial<Record<Dimension, Rational>> = {}
    if (preserveInitialRates) {
      const fallbackTier =
        initialCliffTiers.find((t) => t.min_driver === minStr) ??
        initialCliffTiers[idx]
      const preserved =
        row.preservedRates ?? extractPreservedCliffRates(fallbackTier?.rates)
      if (preserved) {
        for (const [dim, preservedRate] of Object.entries(preserved)) {
          const typedDim = dim as Dimension
          if (preservedRate && !EDITABLE_CLIFF_RATE_DIMS.has(typedDim)) {
            tierRates[typedDim] = preservedRate
          }
        }
      }
    }
    if (row.input.trim()) {
      tierRates.input_tokens = displayRateToAtomRational(
        row.input,
        currency,
        true,
        registry
      )
    }
    if (row.output.trim()) {
      tierRates.output_tokens = displayRateToAtomRational(
        row.output,
        currency,
        true,
        registry
      )
    }
    if (row.cacheRead.trim()) {
      tierRates.cached_input_tokens = displayRateToAtomRational(
        row.cacheRead,
        currency,
        true,
        registry
      )
    }
    if (Object.keys(tierRates).length === 0) {
      throw new Error(`第 ${idx + 1} 档至少需填写一项单价`)
    }
    return {
      min_driver: minStr,
      rates: tierRates,
      ...(row.reasoning.trim()
        ? {
            reasoning_rate: displayRateToAtomRational(
              row.reasoning,
              currency,
              true,
              registry
            ),
          }
        : {}),
    }
  })
  const initialDriver = initialVersion?.pricing_spec.cliff?.driver
  const driver: Dimension[] =
    initialDriver && initialDriver.length > 0
      ? [...initialDriver]
      : ['input_tokens']
  pricingSpec.cliff = { driver, tiers }
}
