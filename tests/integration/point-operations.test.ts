import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import {
  createPointsFixture,
  points,
  type PointOrderView,
  type PointsFixture,
} from "./helpers/points-fixture.ts";

let f: PointsFixture;

beforeAll(async () => {
  f = await createPointsFixture({ reconcileIntervalMs: 50 });
});

afterAll(async () => {
  await f?.h.close();
});

const refuseCredits = (code: string, matches: (body: string) => boolean = () => true) =>
  f.h.setGatewayInterceptor(async (url, init, forward) =>
    url.endsWith("/credits") && matches(String(init?.body))
      ? Response.json({ error: { code, message: "rejected" } }, { status: 409 })
      : forward(),
  );

const retry = (orderId: string) =>
  f.h.adminApi<PointOrderView & { error?: { code: string } }>(
    "POST",
    `/admin/v1/finance/point-orders/${orderId}/credit-retry`,
    f.admin,
  );

const receiptFor = (order: PointOrderView, amount: string) => ({
  payment_ref: `checkout:ops:${order.id}`,
  payment_currency: "CNY",
  payment_minor: amount,
  paid_at: order.created_at,
});

async function attentionIds(accountId: string) {
  const queue = await f.h.adminApi<{ items: { id: string }[] }>(
    "GET",
    `/admin/v1/finance/point-orders?state=ATTENTION&billing_account_id=${accountId}`,
    f.admin,
  );
  expect(queue.status).toBe(200);
  return queue.data.items.map(({ id }) => id);
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  const deadline = Date.now() + 10_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(50);
    value = await read();
  }
  return value;
}

test("a held payment is credited once the operator lifts the refusal and retries", async () => {
  const customer = await f.pointsCustomer("points-retry-held@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "500" });
  const order = await f.placeOrder(customer, pkg.id);
  refuseCredits("wallet_balance_limit_exceeded");
  try {
    expect(await f.pay(order.id, receiptFor(order, "500"))).toMatchObject({
      status: 202,
      data: { state: "PAYMENT_REVIEW", credit_hold_reason: "wallet_balance_limit_exceeded" },
    });
    refuseCredits("credit_limit_exceeded");
    expect(await retry(order.id)).toMatchObject({
      status: 409,
      data: { error: { code: "credit_limit_exceeded" } },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { state: "PAYMENT_REVIEW", credit_hold_reason: "credit_limit_exceeded" },
  });

  expect(await retry(order.id)).toMatchObject({
    status: 200,
    data: { state: "CREDITED", credit_hold_reason: null },
  });
  expect(await f.walletAtoms(customer)).toBe(points(500n));
  expect(await attentionIds(customer.accountId)).toEqual([]);
  expect(await retry(order.id)).toMatchObject({
    status: 409,
    data: { error: { code: "credit_retry_unavailable" } },
  });
  expect(await f.walletAtoms(customer)).toBe(points(500n));
});

test.each([
  [
    "Gateway already holds a credit under the order reference",
    "credit_external_ref_conflict",
    false,
  ],
  ["the payment was already returned to the customer", "wallet_balance_limit_exceeded", true],
])("credit retry is refused when %s", async (_, refusal, returned) => {
  const customer = await f.pointsCustomer(`points-retry-refused-${refusal}@example.test`);
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "600" });
  const order = await f.placeOrder(customer, pkg.id);
  const receipt = receiptFor(order, "600");
  refuseCredits(refusal);
  try {
    expect((await f.pay(order.id, receipt)).status).toBe(202);
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  if (returned) {
    const refund = await f.h.adminApi(
      "PUT",
      `/internal/points-orders/${order.id}/uncredited-refund`,
      f.token,
      {
        payment_ref: receipt.payment_ref,
        provider_ref: `refund:ops:${order.id}`,
        payment_currency: "CNY",
        refund_minor: "600",
        refunded_at: new Date().toISOString(),
      },
    );
    expect(refund.status).toBe(200);
  }

  expect(await retry(order.id)).toMatchObject({
    status: 409,
    data: { error: { code: "credit_retry_unavailable" } },
  });
  expect(await f.walletAtoms(customer)).toBe("0");
});

test("a refused bonus blocks refunds until a retry issues it with its original expiry", async () => {
  const customer = await f.pointsCustomer("points-retry-bonus@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "1000",
    bonus_points_atoms: points(200n),
    bonus_valid_days: 30,
  });
  const order = await f.placeOrder(customer, pkg.id);
  const isBonus = (body: string) => body.includes("points-bonus:");
  refuseCredits("wallet_balance_limit_exceeded", isBonus);
  try {
    expect(await f.pay(order.id, receiptFor(order, "1000"))).toMatchObject({
      status: 200,
      data: { state: "CREDITED", bonus_credited: false },
    });
    refuseCredits("credit_limit_exceeded", isBonus);
    expect(await retry(order.id)).toMatchObject({
      status: 409,
      data: { error: { code: "credit_limit_exceeded" } },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { bonus_credit_error: "credit_limit_exceeded" },
  });
  const refunds = `/internal/points-orders/${order.id}/refunds`;
  expect(
    await f.h.adminApi("POST", refunds, f.token, { id: crypto.randomUUID(), refund_minor: "500" }),
  ).toMatchObject({ status: 409, data: { error: { code: "bonus_credit_pending" } } });
  expect(await f.walletAtoms(customer)).toBe(points(1000n));

  const retried = await retry(order.id);
  expect(retried).toMatchObject({
    status: 200,
    data: { bonus_credited: true, bonus_credit_error: null },
  });
  expect(await attentionIds(customer.accountId)).toEqual([]);
  const wallet = await f.h.gatewayInternalApi<{
    lots: { id: string; expires_at: string | null; issued_atoms: string }[];
  }>("GET", `/internal/v1/wallets/${customer.accountId}?currency=POINTS&include_lots=true`);
  const bonusLot = wallet.data.lots.find(({ id }) => id === retried.data.bonus_lot_id);
  expect(bonusLot).toMatchObject({ issued_atoms: points(200n) });
  expect(Date.parse(bonusLot!.expires_at!)).toBe(Date.parse(order.created_at) + 30 * 86_400_000);

  expect(
    await f.h.adminApi("POST", refunds, f.token, { id: crypto.randomUUID(), refund_minor: "500" }),
  ).toMatchObject({ status: 200, data: { state: "READY", bonus_points_atoms: points(100n) } });
  expect(await f.walletAtoms(customer)).toBe(points(600n));
});

test("the reconcile loop credits a payment whose credit got no Gateway response", async () => {
  const customer = await f.pointsCustomer("points-reconcile-credit@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "700" });
  const order = await f.placeOrder(customer, pkg.id);
  f.h.setGatewayInterceptor(async (url, _init, forward) =>
    url.endsWith("/credits") ? new Response("unavailable", { status: 503 }) : forward(),
  );
  try {
    expect(await f.pay(order.id, receiptFor(order, "700"))).toMatchObject({
      status: 202,
      data: { state: "PAID" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  await f.h.conDb`
    UPDATE public.point_orders SET next_credit_attempt_at = now() WHERE id = ${order.id}
  `;

  const credited = await eventually(
    () => f.orderDetails(order.id),
    ({ data }) => data.state === "CREDITED",
  );
  expect(credited.data.state).toBe("CREDITED");
  expect(await f.walletAtoms(customer)).toBe(points(700n));
});

test("the reconcile loop finishes a refund whose points debit got no Gateway response", async () => {
  const customer = await f.pointsCustomer("points-reconcile-refund@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "800" });
  const order = await f.paidOrder(customer, pkg);
  const refundId = crypto.randomUUID();
  f.h.setGatewayInterceptor(async (url, _init, forward) =>
    url.endsWith("/adjustments") ? new Response("unavailable", { status: 503 }) : forward(),
  );
  try {
    expect(
      await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
        id: refundId,
        refund_minor: "300",
      }),
    ).toMatchObject({ status: 202, data: { state: "DEBITING" } });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  await f.h.conDb`UPDATE public.point_refunds SET next_retry_at = now() WHERE id = ${refundId}`;

  const settled = await eventually(
    () =>
      f.h.adminApi<{ refunds: { id: string; state: string }[] }>(
        "GET",
        `/admin/v1/finance/point-orders/${order.id}`,
        f.admin,
      ),
    ({ data }) => data.refunds.some(({ id, state }) => id === refundId && state === "READY"),
  );
  expect(settled.data.refunds).toEqual([expect.objectContaining({ id: refundId, state: "READY" })]);
  expect(await f.walletAtoms(customer)).toBe(points(500n));
});

test("retrying a hold credits the paid points even when the bonus is refused and leaves the bonus to its own retry", async () => {
  const customer = await f.pointsCustomer("points-retry-partial@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "400",
    bonus_points_atoms: points(40n),
    bonus_valid_days: 30,
  });
  const order = await f.placeOrder(customer, pkg.id);
  refuseCredits("wallet_balance_limit_exceeded");
  try {
    expect((await f.pay(order.id, receiptFor(order, "400"))).status).toBe(202);
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  refuseCredits("wallet_balance_limit_exceeded", (body) => body.includes("points-bonus:"));
  try {
    expect(await retry(order.id)).toMatchObject({
      status: 200,
      data: {
        state: "CREDITED",
        bonus_credited: false,
        bonus_credit_error: "wallet_balance_limit_exceeded",
      },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.walletAtoms(customer)).toBe(points(400n));
  expect(await attentionIds(customer.accountId)).toEqual([order.id]);
  expect(await retry(order.id)).toMatchObject({ status: 200, data: { bonus_credited: true } });
  expect(await f.walletAtoms(customer)).toBe(points(440n));
});

const refusal = () =>
  Response.json(
    { error: { code: "wallet_balance_limit_exceeded", message: "rejected" } },
    { status: 409 },
  );

async function heldOrder(email: string, amount: string) {
  const customer = await f.pointsCustomer(email);
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: amount });
  const order = await f.placeOrder(customer, pkg.id);
  refuseCredits("wallet_balance_limit_exceeded");
  try {
    expect(await f.pay(order.id, receiptFor(order, amount))).toMatchObject({
      status: 202,
      data: { state: "PAYMENT_REVIEW" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  return { customer, order };
}

test("a retried hold that gets no Gateway response is credited by the reconcile loop", async () => {
  const { customer, order } = await heldOrder("points-retry-silent@example.test", "450");
  f.h.setGatewayInterceptor(async (url, _init, forward) =>
    url.endsWith("/credits") ? new Response("unavailable", { status: 503 }) : forward(),
  );
  try {
    expect(await retry(order.id)).toMatchObject({
      status: 202,
      data: { state: "PAID", credit_hold_reason: null },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  await f.h.conDb`
    UPDATE public.point_orders SET next_credit_attempt_at = now() WHERE id = ${order.id}
  `;
  const credited = await eventually(
    () => f.orderDetails(order.id),
    ({ data }) => data.state === "CREDITED",
  );
  expect(credited.data.state).toBe("CREDITED");
  expect(await f.walletAtoms(customer)).toBe(points(450n));
});

test("a retry refused while syncing the account puts the order back on hold", async () => {
  const { customer, order } = await heldOrder("points-retry-sync@example.test", "350");
  f.h.setGatewayInterceptor(async (url, init, forward) =>
    url.endsWith("/internal/v1/billing-accounts") && init?.method === "PUT"
      ? Response.json(
          { error: { code: "billing_unit_conflict", message: "rejected" } },
          { status: 409 },
        )
      : forward(),
  );
  try {
    await f.h.conDb`
      UPDATE public.billing_accounts SET desired_revision = desired_revision + 1
      WHERE id = ${customer.accountId}
    `;
    expect(await retry(order.id)).toMatchObject({
      status: 409,
      data: { error: { code: "billing_unit_conflict" } },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { state: "PAYMENT_REVIEW", credit_hold_reason: "billing_unit_conflict" },
  });
  expect(await retry(order.id)).toMatchObject({ status: 200, data: { state: "CREDITED" } });
  expect(await f.walletAtoms(customer)).toBe(points(350n));
});

test("a bonus retry that gets no Gateway response keeps the bonus pending for another retry", async () => {
  const customer = await f.pointsCustomer("points-retry-bonus-silent@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "300",
    bonus_points_atoms: points(30n),
    bonus_valid_days: 30,
  });
  const order = await f.placeOrder(customer, pkg.id);
  const isBonus = (body: string) => body.includes("points-bonus:");
  refuseCredits("wallet_balance_limit_exceeded", isBonus);
  try {
    expect((await f.pay(order.id, receiptFor(order, "300"))).status).toBe(200);
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  f.h.setGatewayInterceptor(async (url, init, forward) =>
    url.endsWith("/credits") && isBonus(String(init?.body))
      ? new Response("unavailable", { status: 503 })
      : forward(),
  );
  try {
    expect(await retry(order.id)).toMatchObject({
      status: 503,
      data: { error: { code: "gateway_upstream_error" } },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { bonus_credited: false, bonus_credit_error: "wallet_balance_limit_exceeded" },
  });
  expect(await retry(order.id)).toMatchObject({ status: 200, data: { bonus_credited: true } });
  expect(await f.walletAtoms(customer)).toBe(points(330n));
});

test("a bonus whose reference is taken by a different credit cannot be retried and does not block refunds", async () => {
  const customer = await f.pointsCustomer("points-bonus-conflict@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "1000",
    bonus_points_atoms: points(100n),
    bonus_valid_days: 30,
  });
  const order = await f.placeOrder(customer, pkg.id);
  refuseCredits("credit_external_ref_conflict", (body) => body.includes("points-bonus:"));
  try {
    expect(await f.pay(order.id, receiptFor(order, "1000"))).toMatchObject({
      status: 200,
      data: { state: "CREDITED", bonus_credit_error: "credit_reference_conflict" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await retry(order.id)).toMatchObject({
    status: 409,
    data: { error: { code: "credit_retry_unavailable" } },
  });
  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
      id: crypto.randomUUID(),
      refund_minor: "400",
    }),
  ).toMatchObject({ status: 200, data: { state: "READY", bonus_points_atoms: "0" } });
  expect(await f.walletAtoms(customer)).toBe(points(600n));
});

test("a retry that succeeds after a stale attempt re-held the order still marks it credited", async () => {
  const customer = await f.pointsCustomer("points-retry-stale@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "250" });
  const order = await f.placeOrder(customer, pkg.id);
  const stale = Promise.withResolvers<void>();
  const staleArrived = Promise.withResolvers<void>();
  const retried = Promise.withResolvers<void>();
  const retryArrived = Promise.withResolvers<void>();
  let calls = 0;
  f.h.setGatewayInterceptor(async (url, init, forward) => {
    if (!url.endsWith("/credits") || !String(init?.body).includes(`points-order:${order.id}`)) {
      return forward();
    }
    calls += 1;
    if (calls === 1) {
      staleArrived.resolve();
      await stale.promise;
      return refusal();
    }
    if (calls === 2) return refusal();
    retryArrived.resolve();
    await retried.promise;
    return forward();
  });
  try {
    const payment = f.pay(order.id, receiptFor(order, "250"));
    await staleArrived.promise;
    await f.h.conDb`
      UPDATE public.point_orders SET next_credit_attempt_at = now() WHERE id = ${order.id}
    `;
    const held = await eventually(
      () => f.orderDetails(order.id),
      ({ data }) => data.state === "PAYMENT_REVIEW",
    );
    expect(held.data.state).toBe("PAYMENT_REVIEW");
    const retrying = retry(order.id);
    await retryArrived.promise;
    stale.resolve();
    expect((await payment).data).toMatchObject({ state: "PAYMENT_REVIEW" });
    retried.resolve();
    expect(await retrying).toMatchObject({
      status: 200,
      data: { state: "CREDITED", credit_hold_reason: null },
    });
  } finally {
    stale.resolve();
    retried.resolve();
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.walletAtoms(customer)).toBe(points(250n));
});

test("anchors whose rate would overflow the largest order are refused", async () => {
  const anchor = (points_numerator: string) =>
    f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
      id: crypto.randomUUID(),
      base_currency: "USD",
      points_numerator,
      points_denominator: "1",
      effective_from: new Date(Date.now() + 365 * 86_400_000).toISOString(),
    });
  expect(await anchor("10000000000")).toMatchObject({
    status: 400,
    data: { error: { code: "validation_error" } },
  });
  expect((await anchor("9999999999")).status).toBe(201);
});

test("an anchor without a start time takes effect even when the clock ticks during the request", async () => {
  const realNow = Date.now.bind(Date);
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + 5);
  try {
    const created = await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
      id: crypto.randomUUID(),
      base_currency: "CNY",
      points_numerator: "100",
      points_denominator: "1",
    });
    expect(created).toMatchObject({ status: 201, data: { base_currency: "CNY" } });
  } finally {
    clock.mockRestore();
  }
});
