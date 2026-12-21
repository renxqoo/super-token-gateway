import type { QuotaGuard } from "@gateway/billing";
import type { PaymentProvider } from "@gateway/db";
import type { SQL } from "bun";
import * as G from "./growth.ts";
import * as I from "./invoices.ts";
import * as O from "./orders.ts";
import * as P from "./types.ts";
import * as W from "./webhooks.ts";

export type PaymentsServiceOptions = {
  db: SQL;
  quotaGuard: QuotaGuard | null;
  adapters: Readonly<Partial<Record<PaymentProvider, P.PaymentAdapter>>>;
};

export function createPaymentsService(opts: PaymentsServiceOptions) {
  const map = new Map<PaymentProvider, P.PaymentAdapter>();
  for (const [p, a] of Object.entries(opts.adapters)) if (a) map.set(p as PaymentProvider, a);
  const getAdapter = (p: PaymentProvider): P.PaymentAdapter =>
    map.get(p) ??
    P.failPayment("PAYMENT_PROVIDER_UNCONFIGURED", `Unconfigured provider: ${p}`, 503);

  return {
    getAdapter,
    listProviders: () => [...map.keys()],
    createTopupOrder: (p: PaymentProvider, i: O.CreateTopupOrderParams) =>
      O.createTopupOrder(opts.db, getAdapter(p), i),
    createSubscriptionOrder: (p: PaymentProvider, i: O.CreateSubscriptionOrderParams) =>
      O.createSubscriptionOrder(opts.db, getAdapter(p), i),
    handleWebhook: (
      p: PaymentProvider,
      rawBody: Uint8Array,
      headers: Headers,
      o?: W.WebhookFulfillOptions,
    ) => W.handlePaymentWebhook(opts.db, opts.quotaGuard, getAdapter(p), rawBody, headers, o),
    initiateOrderRefund: (
      i: Omit<O.InitiateOrderRefundParams, "adapter"> & { provider?: PaymentProvider | undefined },
    ) =>
      O.initiateOrderRefund(opts.db, opts.quotaGuard, {
        ...i,
        adapter: i.provider ? map.get(i.provider) : undefined,
      }),
    createRedeemCode: (i: G.CreateRedeemCodeParams) => G.createRedeemCode(opts.db, i),
    claimRedeemCode: (i: { organizationId: string; code: string }) =>
      G.claimRedeemCode(opts.db, opts.quotaGuard, i),
    triggerReferralReward: (i: P.TriggerReferralRewardInput) =>
      G.triggerReferralReward(opts.db, opts.quotaGuard, i),
    listReferralRewards: (orgId: string, limit?: number) =>
      G.listReferralRewards(opts.db, orgId, limit),
    getInvoice: (p: { invoiceId: string; organizationId?: string | undefined }) =>
      I.getInvoice(opts.db, p),
    listInvoices: (p?: I.ListInvoicesParams) => I.listInvoices(opts.db, p),
    exportInvoicesCsv: (p?: I.ExportInvoicesCsvParams) => I.exportInvoicesCsv(opts.db, p),
    exportUsageChargesCsv: (p: I.ExportUsageChargesCsvParams) =>
      I.exportUsageChargesCsv(opts.db, p),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
