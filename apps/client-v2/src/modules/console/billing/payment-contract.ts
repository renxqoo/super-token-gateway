import type { AuthResult } from '../../auth';

export type PaymentProvider = 'nowpayments' | 'stripe';

export const orderStates = [
  'creating',
  'unknown',
  'open',
  'credit_pending',
  'paid',
  'expired',
  'failed',
] as const;
export type OrderState = (typeof orderStates)[number];
export const paymentStatuses = [
  'waiting',
  'confirming',
  'confirmed',
  'sending',
  'partially_paid',
  'finished',
  'failed',
  'refunded',
  'expired',
] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];

export function isOrderState(value: unknown): value is OrderState {
  return orderStates.some((state) => state === value);
}

export function isPaymentStatus(value: unknown): value is PaymentStatus {
  return paymentStatuses.some((status) => status === value);
}

export function isInvoiceId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,127}$/.test(value);
}

export const payCurrencies = [
  'usdttrc20',
  'usdtbsc',
  'usdterc20',
  'usdtmatic',
  'usdcsol',
  'usdcbsc',
  'usdc',
  'usdcmatic',
] as const;
export type PayCurrency = (typeof payCurrencies)[number];
export function isPayCurrency(value: unknown): value is PayCurrency {
  return payCurrencies.some((currency) => currency === value);
}
export interface PaymentOption {
  payCurrency: PayCurrency;
  asset: 'USDT' | 'USDC';
  network: string;
  label: string;
}

export interface PaymentCapabilities {
  enabled: boolean;
  currency: 'usd';
  minAmountUsdCents: string;
  maxAmountUsdCents: string;
  maxPendingOrders: number;
  pendingOrderCount: string;
  paymentOptions: PaymentOption[];
  defaultPayCurrency: PayCurrency;
  paymentWindowSeconds: number;
  archiveEnabled: boolean;
  cancellationEnabled: boolean;
}

export interface PaymentOrder {
  id: string;
  userId: string;
  currency: 'usd';
  amountUsdCents: string;
  creditMicro: string;
  state: OrderState;
  creditedCredits?: string;
  creditStatus?: 'none' | 'partial' | 'complete';
  feeMode?: 'deduct' | 'on_top';
  amountQuota?: string;
  invoiceId: string | null;
  checkoutUrl: string | null;
  latestPaymentStatus: PaymentStatus | null;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  archived: boolean;
  archivedAt: string | null;
  payCurrency: PayCurrency | null;
  expiresAt: string | null;
  paymentWindowExpired: boolean;
}

export interface PaymentIntent {
  key: string;
  amountUsdCents: string;
  payCurrency: PayCurrency;
  orderId?: string;
  feeMode?: 'deduct' | 'on_top';
}

export interface PaymentActions {
  create: (intent: PaymentIntent) => Promise<AuthResult<{ order: PaymentOrder; reused: boolean }>>;
}
