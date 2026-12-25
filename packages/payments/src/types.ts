import type {
  FiatCurrency,
  PaymentOrderKind,
  PaymentOrderStatus,
  PaymentProvider,
  PlanBillingCycle,
  ReferralTriggerType,
} from "@gateway/db";
import { DomainError, type SettlementCurrency } from "@gateway/kernel";

export class PaymentError extends DomainError {
  constructor(
    code: string,
    message: string,
    public readonly statusCode = 400,
    options?: ErrorOptions,
  ) {
    super(code, message);
    this.name = "PaymentError";
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export function failPayment(code: string, message: string, status = 400, cause?: unknown): never {
  throw new PaymentError(code, message, status, cause !== undefined ? { cause } : undefined);
}

export type PaymentHttpFetch = (url: URL, init: RequestInit) => Promise<Response>;

export type HttpClientOptions = {
  fetchFn?: PaymentHttpFetch | undefined;
  allowPrivate?: boolean | undefined;
  privateCidrs?: readonly string[] | undefined;
  timeoutMs?: number | undefined;
};

export type PaymentAckResponse = {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
};

export type CheckoutPlanInfo = {
  id: string;
  code: string;
  name: string;
  billingCycle: PlanBillingCycle;
  stripePriceId?: string | null | undefined;
};

export type CreateCheckoutInput = {
  orderId: string;
  organizationId: string;
  description: string;
  returnUrl?: string | undefined;
  cancelUrl?: string | undefined;
  notifyUrl?: string | undefined;
  payerClientIp?: string | undefined;
  kind: PaymentOrderKind;
  fiatCurrency: FiatCurrency;
  fiatAmountCents: number;
  plan?: CheckoutPlanInfo | undefined;
};

export type CreateCheckoutResult = {
  externalId: string | null;
  checkoutUrl: string;
  raw?: Record<string, unknown> | undefined;
};

export type RefundCheckoutInput = {
  orderId: string;
  externalOrderId: string;
  refundRequestId: string;
  fiatCents: number;
  totalFiatCents: number;
  fiatCurrency: FiatCurrency;
  reason?: string | undefined;
};

export type RefundCheckoutResult = {
  externalRefundId: string;
  status: "SUCCEEDED" | "PENDING";
};

export type VerifiedWebhookEvent =
  | {
      type: "order.paid";
      provider: PaymentProvider;
      orderId: string;
      externalId: string;
      fiatCurrency: FiatCurrency;
      fiatAmountCents: number;
      externalSubscriptionId?: string | undefined;
      externalInvoicePdfUrl?: string | undefined;
    }
  | {
      type: "order.failed";
      provider: PaymentProvider;
      orderId: string;
      externalId?: string | undefined;
      reason?: string | undefined;
    }
  | {
      type: "order.refunded" | "order.chargeback";
      provider: PaymentProvider;
      orderId?: string | undefined;
      externalOrderId?: string | undefined;
      externalRefundId: string;
      refundRequestId?: string | undefined;
      fiatCents: number;
      fiatCurrency: FiatCurrency;
      refundItems?:
        | readonly {
            externalRefundId: string;
            fiatCents: number;
            refundRequestId?: string | undefined;
          }[]
        | undefined;
    }
  | {
      type: "subscription.renewed";
      provider: PaymentProvider;
      externalSubscriptionId: string;
      externalInvoiceId: string;
      periodStart: string;
      periodEnd: string;
      externalInvoicePdfUrl?: string | undefined;
    }
  | {
      type: "subscription.cancelled" | "subscription.payment_failed";
      provider: PaymentProvider;
      externalSubscriptionId: string;
      eventId: string;
    };

export interface PaymentAdapter {
  readonly provider: PaymentProvider;
  readonly ackResponse: PaymentAckResponse;
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  verifyWebhook(rawBody: Uint8Array, headers: Headers): Promise<VerifiedWebhookEvent | null>;
  refund(input: RefundCheckoutInput): Promise<RefundCheckoutResult>;
  getInvoiceUrl?(externalId: string): Promise<string | null>;
}

export type StripeAdapterConfig = {
  secretKey: string;
  webhookSecret: string;
  apiBaseUrl?: string | undefined;
  returnUrl?: string | undefined;
  cancelUrl?: string | undefined;
  http?: HttpClientOptions | undefined;
  toleranceSec?: number | undefined;
  nowSec?: (() => number) | undefined;
};

export type AlipayAdapterConfig = {
  appId: string;
  sellerId: string;
  privateKeyPem: string;
  alipayPublicKeyPem: string;
  gatewayUrl?: string | undefined;
  notifyUrl?: string | undefined;
  returnUrl?: string | undefined;
  http?: HttpClientOptions | undefined;
};

export type WechatAdapterConfig = {
  appId: string;
  mchId: string;
  merchantSerialNo: string;
  merchantPrivateKeyPem: string;
  apiV3Key: string;
  platformPublicKeys: Readonly<Record<string, string>>;
  refreshPlatformKeys?: (() => Promise<Readonly<Record<string, string>>>) | undefined;
  refreshCooldownSec?: number | undefined;
  apiBaseUrl?: string | undefined;
  notifyUrl?: string | undefined;
  tradeType?: "native" | "h5" | undefined;
  defaultPayerClientIp?: string | undefined;
  http?: HttpClientOptions | undefined;
  toleranceSec?: number | undefined;
  nowSec?: (() => number) | undefined;
};

export type EpayAdapterConfig = {
  apiBaseUrl: string;
  merchantId: string;
  merchantKey: string;
  paymentType?: string | undefined;
  notifyUrl?: string | undefined;
  returnUrl?: string | undefined;
  http?: HttpClientOptions | undefined;
};

export type CommerceSettings = {
  pointsPerUsd: bigint;
  referralRateBps: number;
};

export type WebhookProcessResult = {
  handled: boolean;
  applied: boolean;
  eventType: VerifiedWebhookEvent["type"] | null;
  ack: PaymentAckResponse;
  orderId?: string | undefined;
  orderStatus?: PaymentOrderStatus | undefined;
  refundId?: string | undefined;
  subscriptionId?: string | undefined;
  invoiceId?: string | null | undefined;
  referralRewardId?: string | null | undefined;
};

export type TriggerReferralRewardInput = {
  refereeOrgId: string;
  triggerId: string;
  triggerType: ReferralTriggerType;
  baseAtoms: bigint;
  sourceCurrency?: SettlementCurrency | undefined;
  referrerOrgId?: string | undefined;
  rateBpsOverride?: number | undefined;
};
