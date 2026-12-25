import type { SQL } from "bun";
import type { PaymentAdapter } from "../index.ts";

export const TEST_ORG_ID = "22222222-2222-4222-8222-222222222222";
export const TEST_ORDER_ID = "11111111-1111-4111-8111-111111111111";

export type MemOrder = {
  id: string;
  organization_id: string;
  kind: "TOPUP" | "SUBSCRIPTION";
  plan_id: string | null;
  provider: "stripe" | "alipay" | "wechat" | "epay";
  external_id: string | null;
  fiat_currency: "USD" | "CNY";
  fiat_amount_cents: number;
  credit_currency: "USD" | "CNY";
  credit_atoms: string;
  bonus_atoms: string;
  fx_rate_version_id: string | null;
  fx_rate_snapshot: string | null;
  refunded_fiat_cents: number;
  refunded_credit_atoms: string;
  status: string;
  checkout_url: string | null;
  paid_at: string | null;
  created_at: string;
};

export type MemRefund = {
  id: string;
  payment_order_id: string;
  provider: string;
  external_refund_id: string;
  kind: "REFUND" | "CHARGEBACK";
  fiat_cents: number;
  credit_atoms: string;
  bonus_clawback_atoms: string;
  status: "PENDING" | "SUCCEEDED" | "FAILED";
};

export type MemWallet = {
  organization_id: string;
  currency: "USD" | "CNY";
  cash_atoms: bigint;
  balance_version: bigint;
  frozen_debt: boolean;
};

export type MemSub = {
  id: string;
  organization_id: string;
  plan_id: string;
  status: "ACTIVE" | "PAST_DUE" | "CANCELLED" | "EXPIRED";
  allowance_atoms: bigint;
  remaining_atoms: bigint;
  reset_interval: "MONTHLY" | "DAILY";
  external_subscription_id: string | null;
  price_fiat_cents: number;
  price_fiat_currency: "USD" | "CNY";
};

export type MemInvoice = {
  id: string;
  organization_id: string;
  payment_order_id: string;
  invoice_number: string;
  currency: string;
  amount_cents: number;
  status: "ISSUED" | "VOID";
  external_pdf_url: string | null;
};

export type MemWalletTx = {
  id: string;
  idempotency_key: string;
  reference_type: string | null;
  reference_id: string | null;
  kind: string;
  cash_delta_atoms: bigint;
  sub_delta_atoms: bigint;
};

export type MemDbState = {
  wallets: Map<string, MemWallet>;
  orders: Map<string, MemOrder>;
  refunds: MemRefund[];
  subs: Map<string, MemSub>;
  invoices: MemInvoice[];
  walletTxs: MemWalletTx[];
  failPostCheckoutUpdate: boolean;
  failedOrderStatusUpdates: number;
};

export function makeOrder(overrides: Partial<MemOrder> = {}): MemOrder {
  return {
    id: TEST_ORDER_ID,
    organization_id: TEST_ORG_ID,
    kind: "TOPUP",
    plan_id: null,
    provider: "stripe",
    external_id: "pi_test_001",
    fiat_currency: "USD",
    fiat_amount_cents: 1000,
    credit_currency: "USD",
    credit_atoms: "10000000000",
    bonus_atoms: "0",
    fx_rate_version_id: null,
    fx_rate_snapshot: null,
    refunded_fiat_cents: 0,
    refunded_credit_atoms: "0",
    status: "PAID",
    checkout_url: "https://checkout.stripe.com/pay/cs_1",
    paid_at: "2026-12-24T12:00:00.000Z",
    created_at: "2026-12-24T12:00:00.000Z",
    ...overrides,
  };
}

export function makeStubAdapter(overrides: Partial<PaymentAdapter> = {}): PaymentAdapter {
  return {
    provider: "stripe",
    ackResponse: { status: 200, contentType: "application/json", body: '{"received":true}' },
    createCheckout: async () => ({
      externalId: "cs_stub_1",
      checkoutUrl: "https://checkout.stripe.com/pay/cs_stub_1",
    }),
    verifyWebhook: async () => null,
    refund: async (input) => ({
      externalRefundId: `re_${input.refundRequestId}`,
      status: "SUCCEEDED",
    }),
    ...overrides,
  };
}

export function createInMemoryPaymentsDb(initial?: Partial<MemDbState>): {
  db: SQL;
  state: MemDbState;
} {
  const state: MemDbState = {
    wallets: initial?.wallets ?? new Map(),
    orders: initial?.orders ?? new Map(),
    refunds: initial?.refunds ?? [],
    subs: initial?.subs ?? new Map(),
    invoices: initial?.invoices ?? [],
    walletTxs: initial?.walletTxs ?? [],
    failPostCheckoutUpdate: initial?.failPostCheckoutUpdate ?? false,
    failedOrderStatusUpdates: 0,
  };

  const executeQuery = async (sqlText: string, params: unknown[]): Promise<unknown[]> => {
    const q = sqlText.replace(/\s+/g, " ").trim();

    if (q.includes("FROM public.wallets WHERE organization_id = ANY")) {
      const ids = params[0] as string[];
      return ids
        .map((id) => state.wallets.get(id))
        .filter((w): w is MemWallet => Boolean(w))
        .map((w) => ({
          organization_id: w.organization_id,
          currency: w.currency,
          cash_atoms: w.cash_atoms.toString(),
          balance_version: w.balance_version.toString(),
          frozen_debt: w.cash_atoms < 0n,
        }));
    }

    if (q.startsWith("WITH eff AS")) {
      const ids = params[1] as string[] | null;
      const list = ids
        ? ids.map((id) => state.wallets.get(id)).filter((w): w is MemWallet => Boolean(w))
        : [...state.wallets.values()];
      return list.map((w) => {
        const subAtoms = [...state.subs.values()]
          .filter((s) => s.organization_id === w.organization_id && s.status === "ACTIVE")
          .reduce((acc, s) => acc + s.remaining_atoms, 0n);
        return {
          organization_id: w.organization_id,
          currency: w.currency,
          cash_atoms: w.cash_atoms.toString(),
          balance_version: w.balance_version.toString(),
          frozen_debt: w.cash_atoms < 0n,
          hydrated_as_of_ms: String(Date.now()),
          grant_atoms: "0",
          sub_atoms: subAtoms.toString(),
          next_expiry_ms: "0",
        };
      });
    }

    if (q.includes("FROM public.organizations o JOIN public.wallets w")) {
      const orgId = String(params[0]);
      const wallet = state.wallets.get(orgId);
      if (!wallet) return [];
      return [
        {
          id: orgId,
          settlement_currency: wallet.currency,
          disabled: false,
          wallet_currency: wallet.currency,
        },
      ];
    }

    if (q.includes("FROM public.currencies WHERE code =")) {
      return [
        {
          code: String(params[0]),
          decimals: 9,
          minor_digits: 2,
          fiat_payment_enabled: true,
          settlement_enabled: true,
        },
      ];
    }

    if (q.startsWith("INSERT INTO public.payment_orders")) {
      if (q.includes("ON CONFLICT (provider, external_id)")) {
        const id = String(params[0]);
        const provider = String(params[3]) as MemOrder["provider"];
        const externalId = String(params[4]);
        const dup = [...state.orders.values()].find(
          (o) => o.provider === provider && o.external_id === externalId,
        );
        if (dup) return [];
        state.orders.set(
          id,
          makeOrder({
            id,
            organization_id: String(params[1]),
            kind: "SUBSCRIPTION",
            plan_id: String(params[2]),
            provider,
            external_id: externalId,
            fiat_currency: String(params[5]) as MemOrder["fiat_currency"],
            fiat_amount_cents: Number(params[6]),
            credit_currency: String(params[7]) as MemOrder["credit_currency"],
            credit_atoms: "0",
            checkout_url: null,
          }),
        );
        return [{ id, yyyymm: "202612" }];
      }
      const id = String(params[0]);
      state.orders.set(
        id,
        makeOrder({
          id,
          organization_id: String(params[1]),
          kind: String(params[2]) as MemOrder["kind"],
          plan_id: params[3] ? String(params[3]) : null,
          provider: String(params[4]) as MemOrder["provider"],
          external_id: null,
          fiat_currency: String(params[5]) as MemOrder["fiat_currency"],
          fiat_amount_cents: Number(params[6]),
          credit_currency: String(params[7]) as MemOrder["credit_currency"],
          credit_atoms: String(params[8]),
          bonus_atoms: String(params[9]),
          fx_rate_version_id: params[10] ? String(params[10]) : null,
          fx_rate_snapshot: params[11] ? String(params[11]) : null,
          status: "PENDING",
          checkout_url: null,
          paid_at: null,
        }),
      );
      return [];
    }

    if (q.startsWith("UPDATE public.payment_orders SET external_id = $1, checkout_url = $2")) {
      if (state.failPostCheckoutUpdate) {
        throw new Error("simulated post-checkout DB connection drop");
      }
      const order = state.orders.get(String(params[2]));
      if (!order) return [];
      order.external_id = params[0] ? String(params[0]) : null;
      order.checkout_url = params[1] ? String(params[1]) : null;
      return [{ ...order }];
    }

    if (q.startsWith("UPDATE public.payment_orders SET status = 'FAILED'")) {
      state.failedOrderStatusUpdates += 1;
      const order = state.orders.get(String(params[0]));
      if (order && order.status === "PENDING") order.status = "FAILED";
      return [];
    }

    if (q.includes("FROM public.payment_orders o LEFT JOIN public.referral_rewards")) {
      const order = q.includes("WHERE o.id =")
        ? state.orders.get(String(params[0]))
        : [...state.orders.values()].find(
            (o) => o.provider === String(params[0]) && o.external_id === String(params[1]),
          );
      return order
        ? [{ id: order.id, organization_id: order.organization_id, referrer_org_ids: null }]
        : [];
    }

    if (q.includes("FROM public.payment_orders WHERE id =") && q.includes("FOR UPDATE")) {
      const order = state.orders.get(String(params[0]));
      return order ? [{ ...order }] : [];
    }

    if (q.startsWith("SELECT id FROM public.payment_orders WHERE provider =")) {
      const order = [...state.orders.values()].find(
        (o) => o.provider === String(params[0]) && o.external_id === String(params[1]),
      );
      return order ? [{ id: order.id }] : [];
    }

    if (q.startsWith("UPDATE public.payment_orders SET refunded_fiat_cents =")) {
      const order = state.orders.get(String(params[3]));
      if (order) {
        order.refunded_fiat_cents = Number(params[0]);
        order.refunded_credit_atoms = String(params[1]);
        order.status = String(params[2]);
      }
      return [];
    }

    if (q.includes("FROM public.payment_refunds WHERE provider = $1 AND external_refund_id = $2")) {
      const found = state.refunds.find(
        (r) => r.provider === String(params[0]) && r.external_refund_id === String(params[1]),
      );
      return found ? [{ ...found }] : [];
    }

    if (
      q.includes(
        "FROM public.payment_refunds WHERE payment_order_id = $1::uuid AND status = 'PENDING'",
      )
    ) {
      return state.refunds
        .filter((r) => r.payment_order_id === String(params[0]) && r.status === "PENDING")
        .map((r) => ({ ...r }));
    }

    if (q.startsWith("SELECT status FROM public.payment_refunds WHERE id =")) {
      const found = state.refunds.find((r) => r.id === String(params[0]));
      return found ? [{ status: found.status }] : [];
    }

    if (q.startsWith("INSERT INTO public.payment_refunds")) {
      state.refunds.push({
        id: String(params[0]),
        payment_order_id: String(params[1]),
        provider: String(params[2]),
        external_refund_id: String(params[3]),
        kind: String(params[4]) as "REFUND" | "CHARGEBACK",
        fiat_cents: Number(params[5]),
        credit_atoms: String(params[6]),
        bonus_clawback_atoms: String(params[7]),
        status: String(params[8]) as "PENDING" | "SUCCEEDED" | "FAILED",
      });
      return [];
    }

    if (
      q.startsWith("UPDATE public.payment_refunds SET status = 'SUCCEEDED', external_refund_id =")
    ) {
      const found = state.refunds.find((r) => r.id === String(params[1]));
      if (found) {
        found.status = "SUCCEEDED";
        found.external_refund_id = String(params[0]);
      }
      return [];
    }

    if (q.startsWith("UPDATE public.payment_refunds SET status = 'SUCCEEDED' WHERE id =")) {
      const found = state.refunds.find((r) => r.id === String(params[0]));
      if (found) found.status = "SUCCEEDED";
      return [];
    }

    if (q.startsWith("UPDATE public.payment_refunds SET status = 'FAILED' WHERE id =")) {
      const found = state.refunds.find((r) => r.id === String(params[0]));
      if (found) found.status = "FAILED";
      return [];
    }

    if (
      q.startsWith("UPDATE public.payment_refunds SET status =") &&
      q.includes("RETURNING status")
    ) {
      const found = state.refunds.find((r) => r.id === String(params[2]) && r.status === "PENDING");
      if (!found) return [];
      found.status = String(params[0]) as MemRefund["status"];
      if (params[1]) found.external_refund_id = String(params[1]);
      return [{ status: found.status }];
    }

    if (q.startsWith("SELECT reference_id FROM public.wallet_transactions")) {
      const keys = new Set([String(params[0]), String(params[1])]);
      const found = state.walletTxs.find(
        (t) => keys.has(t.idempotency_key) && t.reference_type === "payment_refund",
      );
      return found ? [{ reference_id: found.reference_id }] : [];
    }

    if (q.startsWith("SELECT id FROM public.wallet_transactions WHERE idempotency_key =")) {
      const found = state.walletTxs.find((t) => t.idempotency_key === String(params[0]));
      return found ? [{ id: found.id }] : [];
    }

    if (q.startsWith("INSERT INTO public.wallet_transactions")) {
      state.walletTxs.push({
        id: String(params[0]),
        idempotency_key: String(params[2]),
        kind: String(params[3]),
        sub_delta_atoms: BigInt(String(params[5])),
        cash_delta_atoms: BigInt(String(params[7])),
        reference_type: params[10] ? String(params[10]) : null,
        reference_id: params[11] ? String(params[11]) : null,
      });
      return [];
    }

    if (q.startsWith("UPDATE public.wallets SET cash_atoms = cash_atoms +")) {
      const wallet = state.wallets.get(String(params[2]));
      if (wallet) {
        wallet.cash_atoms += BigInt(String(params[0]));
        wallet.balance_version = BigInt(String(params[1]));
        wallet.frozen_debt = wallet.cash_atoms < 0n;
      }
      return [];
    }

    if (q.startsWith("UPDATE public.wallets SET balance_version =")) {
      const wallet = state.wallets.get(String(params[1]));
      if (wallet) wallet.balance_version = BigInt(String(params[0]));
      return [];
    }

    if (
      q.includes("FROM public.referral_rewards") ||
      q.includes("FROM public.wallet_grants") ||
      q.includes("FROM public.org_billing_profiles")
    ) {
      return [];
    }

    if (
      q.includes("FROM public.subscriptions WHERE organization_id =") &&
      q.includes("plan_id =")
    ) {
      const sub = [...state.subs.values()].find(
        (s) =>
          s.organization_id === String(params[0]) &&
          s.plan_id === String(params[1]) &&
          (s.status === "ACTIVE" || s.status === "PAST_DUE"),
      );
      return sub
        ? [
            {
              id: sub.id,
              status: sub.status,
              allowance_atoms: sub.allowance_atoms.toString(),
              remaining_atoms: sub.remaining_atoms.toString(),
            },
          ]
        : [];
    }

    if (q.includes("WHERE s.external_subscription_id =")) {
      const sub = [...state.subs.values()].find(
        (s) => s.external_subscription_id === String(params[0]),
      );
      return sub
        ? [
            {
              id: sub.id,
              organization_id: sub.organization_id,
              plan_id: sub.plan_id,
              status: sub.status,
              plan_allowance_atoms: sub.allowance_atoms.toString(),
              reset_interval: sub.reset_interval,
            },
          ]
        : [];
    }

    if (
      q.includes("FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id WHERE s.id =")
    ) {
      const sub = state.subs.get(String(params[0]));
      return sub
        ? [
            {
              id: sub.id,
              plan_id: sub.plan_id,
              status: sub.status,
              remaining_atoms: sub.remaining_atoms.toString(),
              plan_allowance_atoms: sub.allowance_atoms.toString(),
              reset_interval: sub.reset_interval,
              price_fiat_cents: sub.price_fiat_cents,
              price_fiat_currency: sub.price_fiat_currency,
            },
          ]
        : [];
    }

    if (q.startsWith("UPDATE public.subscriptions SET status = 'CANCELLED'")) {
      const sub = state.subs.get(String(params[0]));
      if (sub) {
        sub.status = "CANCELLED";
        sub.remaining_atoms = 0n;
      }
      return [];
    }

    if (q.startsWith("UPDATE public.subscriptions SET status = 'ACTIVE'")) {
      const sub = state.subs.get(String(params[5]));
      if (sub) {
        sub.status = "ACTIVE";
        sub.allowance_atoms = BigInt(String(params[0]));
        sub.remaining_atoms = BigInt(String(params[1]));
      }
      return [];
    }

    if (q.startsWith("UPDATE public.invoices SET status = 'VOID'")) {
      const orderId = String(params[0]);
      const matched: { id: string }[] = [];
      for (const inv of state.invoices) {
        if (inv.payment_order_id === orderId && inv.status === "ISSUED") {
          inv.status = "VOID";
          matched.push({ id: inv.id });
        }
      }
      return matched;
    }

    if (q.startsWith("INSERT INTO public.invoices")) {
      const paymentOrderId = String(params[1]);
      const invoiceNumber = String(params[2]);
      const conflict = state.invoices.some(
        (inv) => inv.payment_order_id === paymentOrderId || inv.invoice_number === invoiceNumber,
      );
      if (conflict) return [];
      const id = crypto.randomUUID();
      state.invoices.push({
        id,
        organization_id: String(params[0]),
        payment_order_id: paymentOrderId,
        invoice_number: invoiceNumber,
        currency: String(params[3]),
        amount_cents: Number(params[4]),
        status: "ISSUED",
        external_pdf_url: params[6] ? String(params[6]) : null,
      });
      return [{ id }];
    }

    if (q.startsWith("SELECT id FROM public.invoices WHERE payment_order_id =")) {
      const found = state.invoices.find((inv) => inv.payment_order_id === String(params[0]));
      return found ? [{ id: found.id }] : [];
    }

    throw new Error(`Unhandled SQL in test harness: ${q}`);
  };

  const makeSql = (): SQL => {
    const tag = (strings: TemplateStringsArray, ...values: unknown[]) =>
      executeQuery(strings.join("$?"), values);
    return Object.assign(tag, {
      unsafe: (sqlText: string, params: unknown[] = []) => executeQuery(sqlText, params),
      array: (values: unknown[]) => values,
      json: (value: unknown) => value,
      begin: async (_iso: string, cb: (tx: SQL) => Promise<unknown>) => cb(makeSql()),
    }) as unknown as SQL;
  };

  return { db: makeSql(), state };
}
