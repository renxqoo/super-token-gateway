import type { AuthResult } from '../../auth';
import type { StripeCheckoutRequest } from './topup-preview-contract';

export interface StripeEnabledMethods {
  card: boolean;
  wechat_pay: boolean;
  alipay: boolean;
  google_pay: boolean;
  apple_pay: boolean;
  paypal: boolean;
}

export interface StripeCapabilities {
  enabled: boolean;
  minQuantity: number;
  maxQuantity: number;
  methods?: StripeEnabledMethods;
}

export type StripePurchase = StripeCheckoutRequest;

export interface StripeQuote {
  payUsdCents: string;
  expectedCredits: string;
}

export interface StripeCheckout {
  checkoutUrl: string;
  tradeNo: string;
  preview: StripeQuote & { amount: number; checkoutHkdMinor?: string };
}

export type StripeOrderStatus = 'pending' | 'success' | 'expired' | 'failed';

export interface StripeOrder {
  id: string;
  userId: string;
  amount: number;
  amountUsdCents: string | null;
  creditMicro: string | null;
  tradeNo: string;
  paymentMethod: string;
  paymentProvider: string;
  createdAt: string;
  completedAt: string | null;
  status: StripeOrderStatus;
}

export interface StripeOrderQuery {
  page: number;
  size: number;
  keyword?: string;
}

export interface StripeOrderPage {
  page: number;
  size: number;
  total: number;
  items: StripeOrder[];
}

export interface StripeActions {
  create: (purchase: StripePurchase) => Promise<AuthResult<StripeCheckout>>;
}
