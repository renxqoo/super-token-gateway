import { z } from 'zod';
import { walletCreditsPerUsd } from '../../../lib/credits';
import { payCurrencies } from './payment-contract';
import { isWeChatCheckoutMinor } from './stripe-values';

const positive = z.string().regex(/^[1-9]\d*$/);
export const stripeCheckoutRequestSchema = z.strictObject({
  amount: z.number().int().min(1).max(10000),
  payment_method: z.literal('stripe'),
  expected_checkout_amount_minor: z.string().refine(isWeChatCheckoutMinor).optional(),
});
export const paymentCapabilitiesSchema = z
  .object({
    enabled: z.boolean(),
    currency: z.literal('usd'),
    minAmountUsdCents: positive,
    maxAmountUsdCents: positive,
    maxPendingOrders: z.number().int().positive(),
    pendingOrderCount: z.string().regex(/^(0|[1-9]\d*)$/),
    paymentOptions: z
      .array(
        z.object({
          payCurrency: z.enum(payCurrencies),
          asset: z.enum(['USDT', 'USDC']),
          network: z.string().min(1),
          label: z.string().min(1),
        }),
      )
      .min(1)
      .max(8),
    defaultPayCurrency: z.enum(payCurrencies),
    paymentWindowSeconds: z.number().int().positive(),
    archiveEnabled: z.boolean(),
    cancellationEnabled: z.boolean(),
  })
  .refine(
    (value) =>
      BigInt(value.minAmountUsdCents) <= BigInt(value.maxAmountUsdCents) &&
      new Set(value.paymentOptions.map((option) => option.payCurrency)).size ===
        value.paymentOptions.length &&
      value.paymentOptions.some((option) => option.payCurrency === value.defaultPayCurrency),
  );
export const stripeCapabilitiesSchema = z.object({
  enabled: z.boolean(),
  minQuantity: z.number().int().min(1).max(10000),
  maxQuantity: z.literal(10000),
});
const pricing = z.object({
  amountUsdCents: positive,
  currency: z.literal('USD'),
  originalPayUsdCents: positive,
  payUsdCents: positive,
  discountUsdCents: z.literal('0'),
  discountRatio: z.literal('1.0000'),
  expectedCredits: z.string().regex(/^(0|[1-9]\d*)\.\d{4}$/),
  creditsPerUsd: z.literal(walletCreditsPerUsd),
  feeUsdCents: z.null(),
  estimatedNetCredits: z.null(),
  promotionCodesEnabled: z.boolean(),
  discountReason: z.enum(['no_discount', 'checkout_promotion_only']),
  finalPaymentAmountAtCheckout: z.literal(true),
});
export const previewSchema = z.discriminatedUnion('provider', [
  pricing.extend({
    provider: z.literal('stripe'),
    creditBasis: z.literal('purchased_quota'),
    feeMode: z.null(),
    checkoutRequest: stripeCheckoutRequestSchema,
  }),
  pricing.extend({
    provider: z.literal('nowpayments'),
    creditBasis: z.enum(['net_settlement', 'purchased_quota']),
    feeMode: z.enum(['deduct', 'on_top']),
    promotionCodesEnabled: z.literal(false),
    discountReason: z.literal('no_discount'),
    checkoutRequest: z
      .object({
        amount_usd_cents: positive,
        pay_currency: z.enum(payCurrencies),
        fee_mode: z.enum(['deduct', 'on_top']),
      })
      .strict(),
  }),
]);
