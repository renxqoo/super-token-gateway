import type { QuotaGuard } from "@gateway/billing";
import type { PaymentProvider } from "@gateway/db";
import type { SQL } from "bun";
import {
  type CreateRedeemCodeParams,
  claimRedeemCode,
  createRedeemCode,
  listReferralRewards,
  triggerReferralReward,
} from "./growth.ts";
import {
  type ExportInvoicesCsvParams,
  type ExportUsageChargesCsvParams,
  type ListInvoicesParams,
  exportInvoicesCsv,
  exportUsageChargesCsv,
  getInvoice,
  listInvoices,
} from "./invoices.ts";
import {
  type CreateSubscriptionOrderParams,
  type CreateTopupOrderParams,
  createSubscriptionOrder,
  createTopupOrder,
} from "./order-checkout.ts";
import { type InitiateOrderRefundParams, initiateOrderRefund } from "./order-refund.ts";
import { type PaymentAdapter, type TriggerReferralRewardInput, failPayment } from "./types.ts";
import { type WebhookFulfillOptions, handlePaymentWebhook } from "./webhooks.ts";

export type PaymentProviderCatalogEntry = {
  readonly id: PaymentProvider;
  readonly name: string;
  readonly supported_fiat_currencies: readonly string[];
};

export const PAYMENT_PROVIDER_CATALOG: readonly PaymentProviderCatalogEntry[] = [
  {
    id: "stripe",
    name: "Stripe",
    supported_fiat_currencies: ["USD", "CNY", "EUR", "GBP", "HKD", "JPY", "SGD"],
  },
  { id: "alipay", name: "Alipay", supported_fiat_currencies: ["CNY"] },
  { id: "wechat", name: "WeChat Pay", supported_fiat_currencies: ["CNY"] },
  { id: "epay", name: "Epay", supported_fiat_currencies: ["CNY"] },
];

export type PaymentsServiceOptions = {
  db: SQL;
  quotaGuard: QuotaGuard | null;
  adapters: Readonly<Partial<Record<PaymentProvider, PaymentAdapter>>>;
};

export function createPaymentsService({ db, quotaGuard, adapters }: PaymentsServiceOptions) {
  const adapterMap = new Map<PaymentProvider, PaymentAdapter>();
  for (const [provider, adapter] of Object.entries(adapters)) {
    if (adapter) adapterMap.set(provider as PaymentProvider, adapter);
  }
  const getAdapter = (provider: PaymentProvider): PaymentAdapter =>
    adapterMap.get(provider) ??
    failPayment("PAYMENT_PROVIDER_UNCONFIGURED", `Unconfigured provider: ${provider}`, 503);

  return {
    getAdapter,
    listProviders: () => [...adapterMap.keys()],
    createTopupOrder: (provider: PaymentProvider, params: CreateTopupOrderParams) =>
      createTopupOrder(db, getAdapter(provider), params),
    createSubscriptionOrder: (provider: PaymentProvider, params: CreateSubscriptionOrderParams) =>
      createSubscriptionOrder(db, getAdapter(provider), params),
    handleWebhook: (
      provider: PaymentProvider,
      rawBody: Uint8Array,
      headers: Headers,
      options?: WebhookFulfillOptions,
    ) => handlePaymentWebhook(db, quotaGuard, getAdapter(provider), rawBody, headers, options),
    initiateOrderRefund: (
      params: Omit<InitiateOrderRefundParams, "adapter"> & {
        provider?: PaymentProvider | undefined;
      },
    ) =>
      initiateOrderRefund(db, quotaGuard, {
        ...params,
        adapter: params.provider ? adapterMap.get(params.provider) : undefined,
      }),
    createRedeemCode: (params: CreateRedeemCodeParams) => createRedeemCode(db, params),
    claimRedeemCode: (params: { organizationId: string; code: string }) =>
      claimRedeemCode(db, quotaGuard, params),
    triggerReferralReward: (params: TriggerReferralRewardInput) =>
      triggerReferralReward(db, quotaGuard, params),
    listReferralRewards: (organizationId: string, limit?: number) =>
      listReferralRewards(db, organizationId, limit),
    getInvoice: (params: { invoiceId: string; organizationId?: string | undefined }) =>
      getInvoice(db, params),
    listInvoices: (params?: ListInvoicesParams) => listInvoices(db, params),
    exportInvoicesCsv: (params?: ExportInvoicesCsvParams) => exportInvoicesCsv(db, params),
    exportUsageChargesCsv: (params: ExportUsageChargesCsvParams) =>
      exportUsageChargesCsv(db, params),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
