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

export function createPaymentsService({ db, quotaGuard: qg, adapters }: PaymentsServiceOptions) {
  const map = new Map<PaymentProvider, P.PaymentAdapter>();
  for (const [p, a] of Object.entries(adapters)) if (a) map.set(p as PaymentProvider, a);
  const getAdapter = (p: PaymentProvider): P.PaymentAdapter =>
    map.get(p) ??
    P.failPayment("PAYMENT_PROVIDER_UNCONFIGURED", `Unconfigured provider: ${p}`, 503);

  return {
    getAdapter,
    listProviders: () => [...map.keys()],
    createTopupOrder: (p: PaymentProvider, i: O.CreateTopupOrderParams) =>
      O.createTopupOrder(db, getAdapter(p), i),
    createSubscriptionOrder: (p: PaymentProvider, i: O.CreateSubscriptionOrderParams) =>
      O.createSubscriptionOrder(db, getAdapter(p), i),
    handleWebhook: (p: PaymentProvider, raw: Uint8Array, h: Headers, o?: W.WebhookFulfillOptions) =>
      W.handlePaymentWebhook(db, qg, getAdapter(p), raw, h, o),
    initiateOrderRefund: (
      i: Omit<O.InitiateOrderRefundParams, "adapter"> & { provider?: PaymentProvider | undefined },
    ) =>
      O.initiateOrderRefund(db, qg, {
        ...i,
        adapter: i.provider ? map.get(i.provider) : undefined,
      }),
    createRedeemCode: (i: G.CreateRedeemCodeParams) => G.createRedeemCode(db, i),
    claimRedeemCode: (i: { organizationId: string; code: string }) => G.claimRedeemCode(db, qg, i),
    triggerReferralReward: (i: P.TriggerReferralRewardInput) => G.triggerReferralReward(db, qg, i),
    listReferralRewards: (orgId: string, limit?: number) => G.listReferralRewards(db, orgId, limit),
    getInvoice: (p: { invoiceId: string; organizationId?: string | undefined }) =>
      I.getInvoice(db, p),
    listInvoices: (p?: I.ListInvoicesParams) => I.listInvoices(db, p),
    exportInvoicesCsv: (p?: I.ExportInvoicesCsvParams) => I.exportInvoicesCsv(db, p),
    exportUsageChargesCsv: (p: I.ExportUsageChargesCsvParams) => I.exportUsageChargesCsv(db, p),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
