import { builtinAdapterVersionId } from "../../fixtures/provider-adapters.ts";
import { expect } from "bun:test";
import type { ConsoleConfig } from "@gateway/console-api";
import { createConsoleTestHarness } from "./console-harness.ts";

export const POINT = 10n ** 18n;
export const points = (value: bigint) => (value * POINT).toString();

export type PointOrderView = {
  id: string;
  state: string;
  created_at: string;
  paid_at?: string | null;
  points_atoms: string;
  bonus_points_atoms: string;
  refundable_minor: string;
  refunded_minor: string;
  credit_hold_reason?: string | null;
  bonus_lot_id?: string | null;
  lot_id?: string | null;
  payment_exceptions?: { payment_ref: string; reason: string }[];
};

type Customer = { accessToken: string; accountId: string };

export async function createPointsFixture(overrides: Partial<ConsoleConfig> = {}) {
  const token = "points-payment-fixture-0000000000000000";
  const checkoutUrl = "https://checkout.example.test/points";
  const h = await createConsoleTestHarness({
    enableWorker: false,
    consoleConfigOverrides: {
      selfServiceBillingUnit: "POINTS",
      pointsPaymentToken: token,
      pointsCheckoutUrl: checkoutUrl,
      ...overrides,
    },
  });
  const admin = (await h.bootstrapAdmin()).accessToken;
  for (const [currency, rate] of [
    ["CNY", "100"],
    ["USD", "720"],
  ] as const) {
    const created = await h.adminApi("POST", "/admin/v1/finance/point-anchors", admin, {
      id: crypto.randomUUID(),
      base_currency: currency,
      points_numerator: rate,
      points_denominator: "1",
    });
    expect(created.status).toBe(201);
  }

  async function pointsCustomer(email: string) {
    const user = await h.registerUser(email);
    return { ...user, accountId: user.defaultBillingAccountId };
  }

  async function savePackage(input: {
    payment_currency: string;
    payment_minor: string;
    bonus_points_atoms?: string;
    bonus_valid_days?: number | null;
  }) {
    const body = {
      id: crypto.randomUUID(),
      name: `积分包 ${input.payment_minor}`,
      amount_mode: "FIXED",
      bonus_points_atoms: "0",
      bonus_valid_days: null,
      enabled: true,
      ...input,
    };
    const saved = await h.adminApi("PUT", "/admin/v1/finance/point-packages", admin, body);
    expect(saved.status).toBe(200);
    return body;
  }

  async function placeOrder(customer: Customer, packageId: string) {
    const order = await h.clientApi<PointOrderView>(
      "POST",
      `/api/v1/billing-accounts/${customer.accountId}/point-orders`,
      customer.accessToken,
      { id: crypto.randomUUID(), package_id: packageId },
    );
    expect(order.status).toBe(201);
    return order.data;
  }

  function pay(orderId: string, body: Record<string, string>) {
    return h.adminApi<PointOrderView>(
      "POST",
      `/internal/points-orders/${orderId}/payment`,
      token,
      body,
    );
  }

  async function paidOrder(
    customer: Customer,
    pkg: { id: string; payment_currency: string; payment_minor: string },
  ) {
    const order = await placeOrder(customer, pkg.id);
    const result = await pay(order.id, {
      payment_ref: `checkout:${order.id}`,
      payment_currency: pkg.payment_currency,
      payment_minor: pkg.payment_minor,
      paid_at: order.created_at,
    });
    expect(result).toMatchObject({ status: 200, data: { state: "CREDITED" } });
    return result.data;
  }

  const orderDetails = (orderId: string) =>
    h.adminApi<PointOrderView>("GET", `/internal/points-orders/${orderId}`, token);

  async function walletAtoms(customer: Customer) {
    const wallet = await h.clientApi<{ available_atoms: string }>(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/wallet`,
      customer.accessToken,
    );
    expect(wallet.status).toBe(200);
    return wallet.data.available_atoms;
  }

  function consume(accountId: string, lotId: string, kind: "CASH" | "GRANT", atoms: string) {
    return h.gatewayInternalApi("POST", `/internal/v1/wallets/${accountId}/adjustments`, {
      currency: "POINTS",
      external_ref: `usage:${lotId}`,
      delta_atoms: `-${atoms}`,
      lot_kind: kind,
      target_lot_id: lotId,
      reason: "Simulated points usage",
    });
  }

  async function settlePointsInference(customer: Customer) {
    const post = async <T extends Record<string, unknown>>(path: string, body: object) => {
      const response = await h.adminApi<T>("POST", `/admin/v1/${path}`, admin, body);
      expect(response.status).toBe(201);
      return response.data;
    };
    const model = `points-accounting-chat-${customer.accountId}`;
    const account = await post<{ id: string }>("upstream-accounts", { name: model });
    await h.adminApi("POST", `/admin/v1/upstream-accounts/${account.id}/recharges`, admin, {
      currency: "USD",
      external_ref: model,
      amount_atoms: "10000000",
    });
    const { data: channel } = await h.createActiveChannel<{ id: string }>(admin, {
      account_id: account.id,
      name: model,
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: h.mockUrl,
      api_key: "points-fixture-key",
    });
    const billing = await post<{ id: string; currentPriceVersionId: string }>("pricing-templates", {
      name: model,
      side: "CUSTOMER",
      currency: "POINTS",
      rates: {
        input_tokens: { numerator: points(4n), denominator: "1" },
        output_tokens: { numerator: points(2n), denominator: "1" },
      },
      ceilings: { input_tokens: "100", output_tokens: "50" },
    });
    const supplier = await post<{ currentPriceVersionId: string }>("pricing-templates", {
      name: `${model}-supplier`,
      side: "SUPPLIER",
      currency: "USD",
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      ceilings: { input_tokens: "100", output_tokens: "50" },
    });
    await post("models", {
      name: model,
      display_name: model,
      operations: ["chat"],
      max_output_tokens: 50,
      market_price_version_id: billing.currentPriceVersionId,
    });
    await post("routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: model,
      operation_allowlist: ["chat"],
      billing_price_id: billing.currentPriceVersionId,
      cost_version_id: supplier.currentPriceVersionId,
    });
    const key = await h.clientApi<{ key: string }>(
      "POST",
      `/api/v1/billing-accounts/${customer.accountId}/api-keys`,
      customer.accessToken,
      { name: model },
    );
    expect(key.status).toBe(201);
    const inference = await fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key.data.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Points accounting" }],
        max_tokens: 50,
      }),
    });
    expect(inference.status).toBe(200);
    await inference.json();
  }

  return {
    h,
    admin,
    token,
    checkoutUrl,
    pointsCustomer,
    savePackage,
    placeOrder,
    pay,
    paidOrder,
    orderDetails,
    walletAtoms,
    consume,
    settlePointsInference,
  };
}

export type PointsFixture = Awaited<ReturnType<typeof createPointsFixture>>;
