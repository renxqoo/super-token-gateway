import {
  type PriceVersionLifecycleStatus,
  type PriceVersionView,
} from '@/api/pricing'

export function resolveLifecycleStatus(
  entry: PriceVersionView
): PriceVersionLifecycleStatus {
  if (entry.lifecycle_status) return entry.lifecycle_status
  if (entry.cancelled_at) return 'CANCELLED'
  const now = Date.now()
  if (Date.parse(entry.effective_from) > now) return 'SCHEDULED'
  if (entry.effective_to && Date.parse(entry.effective_to) <= now) {
    return 'RETIRED'
  }
  return 'ACTIVE'
}

export function estimateSameCurrencyMarginPct(
  customer: PriceVersionView,
  supplier: PriceVersionView | undefined
): number | null {
  if (!supplier || customer.currency !== supplier.currency) return null
  const cIn = customer.rates.input_tokens
  const sIn = supplier.rates.input_tokens
  const cOut = customer.rates.output_tokens
  const sOut = supplier.rates.output_tokens
  if (!cIn || !sIn || !cOut || !sOut) return null
  const toVal = (r: { numerator: string; denominator: string }) =>
    Number(r.numerator) / Number(r.denominator)
  const custSample = toVal(cIn) * 4 + toVal(cOut)
  const supSample = toVal(sIn) * 4 + toVal(sOut)
  if (
    !Number.isFinite(custSample) ||
    !Number.isFinite(supSample) ||
    custSample <= 0
  ) {
    return null
  }
  return ((custSample - supSample) / custSample) * 100
}
