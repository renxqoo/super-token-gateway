import type { TopupPreview, TopupPreviewInput } from './topup-preview-contract';

export function previewData(input: TopupPreviewInput): TopupPreview {
  const common = {
    amountUsdCents: input.amountUsdCents,
    currency: 'USD' as const,
    originalPayUsdCents: input.amountUsdCents,
    payUsdCents: input.amountUsdCents,
    discountUsdCents: '0',
    discountRatio: '1.0000',
    expectedCredits: `${input.amountUsdCents}.0000`,
    creditsPerUsd: 100,
    feeUsdCents: null,
    estimatedNetCredits: null,
    promotionCodesEnabled: false,
    discountReason: 'no_discount' as const,
    finalPaymentAmountAtCheckout: true as const,
  };
  return {
    amountUsdCents: input.amountUsdCents,
    payCurrency: input.payCurrency,
    methods: {
      stripe: {
        ok: true,
        data: {
          ...common,
          provider: 'stripe',
          creditBasis: 'purchased_quota',
          feeMode: null,
          checkoutRequest: stripeCheckoutRequest(input),
        },
      },
      nowpayments: {
        ok: true,
        data: {
          ...common,
          provider: 'nowpayments',
          creditBasis: 'net_settlement',
          feeMode: 'deduct',
          checkoutRequest: {
            amount_usd_cents: input.amountUsdCents,
            pay_currency: input.payCurrency,
            fee_mode: 'deduct',
          },
        },
      },
    },
  };
}

function stripeCheckoutRequest(input: TopupPreviewInput) {
  return {
    amount: Number(input.amountUsdCents) / 100,
    payment_method: 'stripe' as const,
    ...(input.wechat && { expected_checkout_amount_minor: '7833' }),
  };
}
