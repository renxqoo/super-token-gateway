import 'server-only';
import { z } from 'zod';
import { walletCreditsPerUsd } from '../../../lib/credits';
import { parseStripeQuote } from './stripe-values';
import type { NowPreview, StripePreview, TopupPreviewInput } from './topup-preview-contract';
import { stripeCheckoutRequestSchema } from './billing-read-schema';

const pricing = z.object({
  amount_usd_cents: z.string().regex(/^[1-9]\d*$/),
  currency: z.literal('USD'),
  original_pay_usd_cents: z.string(),
  pay_usd_cents: z.string(),
  discount_usd_cents: z.literal('0'),
  discount_ratio: z.literal('1.0000'),
  expected_credits: z
    .string()
    .regex(/^(0|[1-9]\d*)\.\d{4}$/)
    .refine((value) => value !== '0.0000'),
  credits_per_usd: z.literal(walletCreditsPerUsd),
  fee_usd_cents: z.null(),
  estimated_net_credits: z.null(),
  promotion_codes_enabled: z.boolean(),
  discount_reason: z.enum(['no_discount', 'checkout_promotion_only']),
  final_payment_amount_at_checkout: z.literal(true),
});
const feeMode = z.enum(['deduct', 'on_top']);
const currency = z.enum([
  'usdttrc20',
  'usdtbsc',
  'usdterc20',
  'usdtmatic',
  'usdcsol',
  'usdcbsc',
  'usdc',
  'usdcmatic',
]);
const schema = z.discriminatedUnion('provider', [
  pricing.extend({
    provider: z.literal('stripe'),
    credit_basis: z.literal('purchased_quota'),
    fee_mode: z.null(),
    checkout_request: stripeCheckoutRequestSchema.omit({ expected_checkout_amount_minor: true }),
  }),
  pricing.extend({
    provider: z.literal('nowpayments'),
    credit_basis: z.enum(['net_settlement', 'purchased_quota']),
    fee_mode: feeMode,
    promotion_codes_enabled: z.literal(false),
    discount_reason: z.literal('no_discount'),
    checkout_request: z
      .object({ amount_usd_cents: z.string(), pay_currency: currency, fee_mode: feeMode })
      .strict(),
  }),
]);
const wechatSchema = pricing
  .omit({
    amount_usd_cents: true,
    fee_usd_cents: true,
    estimated_net_credits: true,
  })
  .extend({
    amount: stripeCheckoutRequestSchema.shape.amount,
    amount_unit: z.literal('quota_usd'),
    checkout_currency: z.literal('HKD'),
    checkout_amount_minor:
      stripeCheckoutRequestSchema.shape.expected_checkout_amount_minor.unwrap(),
    checkout_request: stripeCheckoutRequestSchema.required(),
  });

export function isPreviewPrincipal(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

export function parseTopupPreview(
  value: unknown,
  input: TopupPreviewInput,
): StripePreview | NowPreview | null {
  if (input.wechat) return parseWeChatPreview(value, input);
  const parsed = schema.safeParse(value);
  if (!parsed.success) return null;
  const { data } = parsed;
  if (
    (data.provider === 'stripe' && !parseStripeQuote(data.pay_usd_cents, data.expected_credits)) ||
    [data.amount_usd_cents, data.pay_usd_cents, data.original_pay_usd_cents].some(
      (cents) => cents !== input.amountUsdCents,
    ) ||
    data.discount_reason !==
      (data.promotion_codes_enabled ? 'checkout_promotion_only' : 'no_discount')
  )
    return null;
  const common = previewPricing(data);
  if (data.provider === 'stripe')
    return {
      ...common,
      provider: 'stripe',
      creditBasis: data.credit_basis,
      feeMode: null,
      checkoutRequest: data.checkout_request,
    };
  if (
    data.credit_basis !== (data.fee_mode === 'deduct' ? 'net_settlement' : 'purchased_quota') ||
    data.checkout_request.amount_usd_cents !== input.amountUsdCents ||
    data.checkout_request.pay_currency !== input.payCurrency ||
    data.checkout_request.fee_mode !== data.fee_mode
  )
    return null;
  return {
    ...common,
    provider: 'nowpayments',
    creditBasis: data.credit_basis,
    feeMode: data.fee_mode,
    checkoutRequest: data.checkout_request,
  };
}

function parseWeChatPreview(value: unknown, input: TopupPreviewInput): StripePreview | null {
  const parsed = wechatSchema.safeParse(value);
  if (!parsed.success) return null;
  const { data } = parsed;
  if (
    !parseStripeQuote(data.pay_usd_cents, data.expected_credits) ||
    data.pay_usd_cents !== input.amountUsdCents ||
    data.original_pay_usd_cents !== input.amountUsdCents ||
    data.discount_reason !==
      (data.promotion_codes_enabled ? 'checkout_promotion_only' : 'no_discount') ||
    data.checkout_request.amount !== data.amount ||
    data.checkout_request.expected_checkout_amount_minor !== data.checkout_amount_minor
  )
    return null;
  return {
    ...previewPricing({
      ...data,
      amount_usd_cents: data.pay_usd_cents,
      fee_usd_cents: null,
      estimated_net_credits: null,
    }),
    provider: 'stripe',
    creditBasis: 'purchased_quota',
    feeMode: null,
    checkoutRequest: data.checkout_request,
  };
}

function previewPricing(data: z.infer<typeof pricing>) {
  return {
    amountUsdCents: data.amount_usd_cents,
    currency: data.currency,
    originalPayUsdCents: data.original_pay_usd_cents,
    payUsdCents: data.pay_usd_cents,
    discountUsdCents: data.discount_usd_cents,
    discountRatio: data.discount_ratio,
    expectedCredits: data.expected_credits,
    creditsPerUsd: data.credits_per_usd,
    feeUsdCents: data.fee_usd_cents,
    estimatedNetCredits: data.estimated_net_credits,
    promotionCodesEnabled: data.promotion_codes_enabled,
    discountReason: data.discount_reason,
    finalPaymentAmountAtCheckout: data.final_payment_amount_at_checkout,
  };
}
