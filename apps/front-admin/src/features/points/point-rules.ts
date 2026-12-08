export type PaymentDeviation =
  | 'payment_amount_mismatch'
  | 'payment_duplicate'
  | 'payment_outside_quote_window'

export const paymentDeviationLabels: Record<PaymentDeviation, string> = {
  payment_amount_mismatch: '实付币种或金额与报价不符',
  payment_duplicate: '订单已有付款，本笔为重复付款',
  payment_outside_quote_window: '付款时间不在报价有效期内',
}

export function paymentDeviation(
  order: {
    payment_currency: string
    payment_minor: string
    paid_at: string | null
    created_at: string
    expires_at: string
  },
  receipt: { payment_currency: string; payment_minor: string; paid_at: string }
): PaymentDeviation | null {
  if (
    receipt.payment_currency !== order.payment_currency ||
    receipt.payment_minor !== order.payment_minor
  )
    return 'payment_amount_mismatch'
  if (order.paid_at) return 'payment_duplicate'
  const paidAt = Date.parse(receipt.paid_at)
  if (
    paidAt < Date.parse(order.created_at) ||
    paidAt > Date.parse(order.expires_at)
  )
    return 'payment_outside_quote_window'
  return null
}

type Rate = { numerator: string; denominator: string }

export const defaultCnyAnchorPoints = '100'

export function suggestedAnchorPoints(rateToCny: Rate, cnyAnchor: Rate) {
  const numerator = BigInt(rateToCny.numerator) * BigInt(cnyAnchor.numerator)
  const denominator =
    BigInt(rateToCny.denominator) * BigInt(cnyAnchor.denominator)
  return ((2n * numerator + denominator) / (2n * denominator)).toString()
}

export function effectiveRate<
  T extends {
    effective_from: string
    effective_to: string | null
    cancelled_at?: string
  },
>(versions: readonly T[], now: number) {
  return versions
    .filter(
      ({ effective_from, effective_to, cancelled_at }) =>
        !cancelled_at &&
        Date.parse(effective_from) <= now &&
        (effective_to === null || Date.parse(effective_to) > now)
    )
    .sort(
      (a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from)
    )[0]
}
