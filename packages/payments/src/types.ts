import type {
  FiatCurrency,
  PaymentOrderKind,
  PaymentOrderStatus,
  PaymentProvider,
  PlanBillingCycle,
  ReferralTriggerType,
} from "@gateway/db";
import { DomainError, type SettlementCurrency } from "@gateway/kernel";

type U<T> = T | undefined;
type NU<T> = T | null | undefined;
type R<K extends string, V> = Record<K, V>;
type PR<K extends string, V> = Partial<Record<K, V>>;

export class PaymentError extends DomainError {
  constructor(
    code: string,
    message: string,
    public readonly statusCode = 400,
    opts?: ErrorOptions,
  ) {
    super(code, message);
    this.name = "PaymentError";
    if (opts?.cause !== undefined) this.cause = opts.cause;
  }
}

export function failPayment(code: string, message: string, status = 400, cause?: unknown): never {
  throw new PaymentError(code, message, status, cause !== undefined ? { cause } : undefined);
}

export type PaymentHttpFetch = (url: URL, init: RequestInit) => Promise<Response>;
export type HttpClientOptions = {
  fetchFn?: U<PaymentHttpFetch>;
  allowPrivate?: U<boolean>;
  privateCidrs?: U<readonly string[]>;
  timeoutMs?: U<number>;
};
export type PaymentAckResponse = {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
};
export type CheckoutPlanInfo = R<"id" | "code" | "name", string> & {
  billingCycle: PlanBillingCycle;
  stripePriceId?: NU<string>;
};
export type CreateCheckoutInput = R<"orderId" | "organizationId" | "description", string> &
  PR<"returnUrl" | "cancelUrl" | "notifyUrl", U<string>> & {
    kind: PaymentOrderKind;
    fiatCurrency: FiatCurrency;
    fiatAmountCents: number;
    plan?: U<CheckoutPlanInfo>;
  };
export type CreateCheckoutResult = {
  externalId: string | null;
  checkoutUrl: string;
  raw?: U<Record<string, unknown>>;
};
export type RefundCheckoutInput = R<"orderId" | "externalOrderId" | "refundRequestId", string> &
  R<"fiatCents" | "totalFiatCents", number> & { fiatCurrency: FiatCurrency; reason?: U<string> };
export type RefundCheckoutResult = { externalRefundId: string; status: "SUCCEEDED" | "PENDING" };

export type VerifiedWebhookEvent =
  | (R<"orderId" | "externalId", string> &
      PR<"externalSubscriptionId" | "externalInvoicePdfUrl", U<string>> & {
        type: "order.paid";
        provider: PaymentProvider;
        fiatCurrency: FiatCurrency;
        fiatAmountCents: number;
      })
  | (PR<"externalId" | "reason", U<string>> & {
      type: "order.failed";
      provider: PaymentProvider;
      orderId: string;
    })
  | (PR<"orderId" | "externalOrderId", U<string>> & {
      type: "order.refunded" | "order.chargeback";
      provider: PaymentProvider;
      externalRefundId: string;
      fiatCents: number;
    })
  | (R<"externalSubscriptionId" | "externalInvoiceId" | "periodStart" | "periodEnd", string> & {
      type: "subscription.renewed";
      provider: PaymentProvider;
      externalInvoicePdfUrl?: U<string>;
    })
  | (R<"externalSubscriptionId" | "eventId", string> & {
      type: "subscription.cancelled" | "subscription.payment_failed";
      provider: PaymentProvider;
    });

export interface PaymentAdapter {
  readonly provider: PaymentProvider;
  readonly ackResponse: PaymentAckResponse;
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  verifyWebhook(rawBody: Uint8Array, headers: Headers): Promise<VerifiedWebhookEvent | null>;
  refund(input: RefundCheckoutInput): Promise<RefundCheckoutResult>;
  getInvoiceUrl?(externalId: string): Promise<string | null>;
}

export type StripeAdapterConfig = R<"secretKey" | "webhookSecret", string> & {
  apiBaseUrl?: U<string>;
  toleranceSec?: U<number>;
  nowSec?: U<() => number>;
  http?: U<HttpClientOptions>;
};
export type AlipayAdapterConfig = R<
  "appId" | "sellerId" | "privateKeyPem" | "alipayPublicKeyPem",
  string
> &
  PR<"gatewayUrl" | "notifyUrl" | "returnUrl", U<string>> & { http?: U<HttpClientOptions> };
export type WechatAdapterConfig = R<
  "appId" | "mchId" | "merchantSerialNo" | "merchantPrivateKeyPem" | "apiV3Key",
  string
> & {
  platformPublicKeys: Readonly<Record<string, string>>;
  refreshPlatformKeys?: U<() => Promise<Readonly<Record<string, string>>>>;
  apiBaseUrl?: U<string>;
  notifyUrl?: U<string>;
  tradeType?: U<"native" | "h5">;
  toleranceSec?: U<number>;
  nowSec?: U<() => number>;
  http?: U<HttpClientOptions>;
};
export type EpayAdapterConfig = R<"apiBaseUrl" | "merchantId" | "merchantKey", string> &
  PR<"paymentType" | "notifyUrl" | "returnUrl", U<string>> & { http?: U<HttpClientOptions> };
export type CommerceSettings = {
  pointsPerUsd: bigint;
  referralRateBps: number;
  cnyPerUsdBps: bigint;
};
export type WebhookProcessResult = PR<"orderId" | "refundId" | "subscriptionId", U<string>> &
  PR<"invoiceId" | "referralRewardId", NU<string>> & {
    handled: boolean;
    applied: boolean;
    eventType: VerifiedWebhookEvent["type"] | null;
    ack: PaymentAckResponse;
    orderStatus?: U<PaymentOrderStatus>;
  };
export type TriggerReferralRewardInput = R<"refereeOrgId" | "triggerId", string> & {
  triggerType: ReferralTriggerType;
  baseAtoms: bigint;
  sourceCurrency?: U<SettlementCurrency>;
  referrerOrgId?: U<string>;
  rateBpsOverride?: U<number>;
};
