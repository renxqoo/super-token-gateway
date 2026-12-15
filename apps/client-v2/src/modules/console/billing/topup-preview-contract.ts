import type { AuthResult } from '../../auth';
import type { PayCurrency, PaymentProvider } from './payment-contract';

export type FeeMode = 'deduct' | 'on_top';
export function isFeeMode(value: unknown): value is FeeMode {
  return value === 'deduct' || value === 'on_top';
}
export interface StripeCheckoutRequest {
  amount: number;
  payment_method: 'stripe';
  expected_checkout_amount_minor?: string;
}
export interface NowCheckoutRequest {
  amount_usd_cents: string;
  pay_currency: PayCurrency;
  fee_mode: FeeMode;
}
interface PreviewFields {
  amountUsdCents: string;
  currency: 'USD';
  originalPayUsdCents: string;
  payUsdCents: string;
  discountUsdCents: string;
  discountRatio: string;
  expectedCredits: string;
  creditsPerUsd: number;
  feeUsdCents: string | null;
  estimatedNetCredits: string | null;
  promotionCodesEnabled: boolean;
  discountReason: 'no_discount' | 'checkout_promotion_only';
  finalPaymentAmountAtCheckout: true;
}
export interface StripePreview extends PreviewFields {
  provider: 'stripe';
  creditBasis: 'purchased_quota';
  feeMode: null;
  checkoutRequest: StripeCheckoutRequest;
}
export interface NowPreview extends PreviewFields {
  provider: 'nowpayments';
  creditBasis: 'net_settlement' | 'purchased_quota';
  feeMode: FeeMode;
  checkoutRequest: NowCheckoutRequest;
}
export interface TopupPreviewInput {
  amountUsdCents: string;
  payCurrency: PayCurrency;
  providers?: PaymentProvider[];
  wechat?: true;
}
export interface TopupPreview {
  amountUsdCents: string;
  payCurrency: PayCurrency;
  methods: {
    stripe?: AuthResult<StripePreview>;
    nowpayments?: AuthResult<NowPreview>;
  };
}
export type LoadTopupPreview = (input: TopupPreviewInput) => Promise<AuthResult<TopupPreview>>;
