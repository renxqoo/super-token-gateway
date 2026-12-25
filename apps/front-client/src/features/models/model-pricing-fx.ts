import { type Dimension } from '@gateway/ai/values'
import {
  toCurrencyMap,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  parseRational,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  reduceRational,
  type CurrencyDecimalsMap,
  type ExactRational,
  type Rational,
  type SettlementCurrency,
} from '@gateway/kernel'
import {
  type MarketplaceDisplayRates,
  type PublicRateCardView,
} from '@/api/marketplace'

export function deriveCardFxAtomRatio(
  card: PublicRateCardView,
  customerRates: MarketplaceDisplayRates | null,
  orgCurrency: SettlementCurrency,
  currencies?: CurrencyCatalog,
  fxAtomRates?: Record<string, Rational> | null,
  displayCurrency?: string | null
): ExactRational | null {
  if (card.currency === orgCurrency) return null

  const exactByCurrency = fxAtomRates?.[card.currency]
  if (
    exactByCurrency &&
    (!displayCurrency || displayCurrency === orgCurrency)
  ) {
    try {
      const parsed = parseRational(exactByCurrency)
      if (parsed.numerator > 0n) return parsed
    } catch {
      void 0
    }
  }

  if (
    customerRates?.fx_atom_rate &&
    customerRates.currency === orgCurrency &&
    customerRates.source_currency === card.currency
  ) {
    try {
      const parsed = parseRational(customerRates.fx_atom_rate)
      if (parsed.numerator > 0n) return parsed
    } catch {
      void 0
    }
  }

  if (!customerRates || !customerRates.fx_applied) return null
  if (
    customerRates.currency !== orgCurrency ||
    customerRates.source_currency !== card.currency
  ) {
    return null
  }

  const map = toCurrencyMap(currencies)
  const decimalsMap: CurrencyDecimalsMap = Object.fromEntries(
    Object.entries(map).map(([code, meta]) => [code, meta.decimals])
  )
  const firstMatrix = card.pricing_spec.matrix?.[0]
  const firstCliff = card.pricing_spec.cliff?.tiers?.[0]
  const firstProg = (dim: Dimension) =>
    card.pricing_spec.progressive?.[dim]?.[0]?.rate
  const probes: {
    display: string | undefined
    cardRate: Rational | undefined
    perMillion: boolean
  }[] = [
    {
      display: customerRates.input,
      cardRate:
        card.rates.input_tokens ??
        firstCliff?.rates.input_tokens ??
        firstProg('input_tokens'),
      perMillion: true,
    },
    {
      display: customerRates.output,
      cardRate:
        card.rates.output_tokens ??
        firstCliff?.rates.output_tokens ??
        firstProg('output_tokens'),
      perMillion: true,
    },
    {
      display: customerRates.cache_read,
      cardRate:
        card.rates.cached_input_tokens ?? firstCliff?.rates.cached_input_tokens,
      perMillion: true,
    },
    {
      display: customerRates.reasoning,
      cardRate: card.pricing_spec.reasoning_rate ?? firstCliff?.reasoning_rate,
      perMillion: true,
    },
    {
      display: customerRates.image,
      cardRate: card.rates.images ?? firstMatrix?.rates.images,
      perMillion: false,
    },
    {
      display: customerRates.video_second,
      cardRate: card.rates.video_seconds ?? firstMatrix?.rates.video_seconds,
      perMillion: false,
    },
    {
      display: customerRates.audio_second,
      cardRate: card.rates.audio_seconds ?? firstMatrix?.rates.audio_seconds,
      perMillion: false,
    },
    {
      display: customerRates.character,
      cardRate: card.rates.characters,
      perMillion: true,
    },
    {
      display: customerRates.request,
      cardRate: card.rates.requests,
      perMillion: false,
    },
  ]

  for (const probe of probes) {
    if (!probe.display || !probe.cardRate) continue
    try {
      const source = parseRational(probe.cardRate)
      if (source.numerator <= 0n) continue
      const targetRational = probe.perMillion
        ? perMillionRateToAtomRational(probe.display, orgCurrency, decimalsMap)
        : perUnitRateToAtomRational(probe.display, orgCurrency, decimalsMap)
      const target = parseRational(targetRational)
      if (target.numerator <= 0n) continue
      return reduceRational(
        target.numerator * source.denominator,
        target.denominator * source.numerator
      )
    } catch {
      continue
    }
  }
  return null
}
