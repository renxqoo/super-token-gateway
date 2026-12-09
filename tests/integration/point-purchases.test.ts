import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  createPointsFixture,
  points,
  type PointOrderView,
  type PointsFixture,
} from "./helpers/points-fixture.ts";

let f: PointsFixture;

beforeAll(async () => {
  f = await createPointsFixture();
});

afterAll(async () => {
  await f?.h.close();
});

test("sign-up opens prepaid points accounts that reject credit and allow points enterprise applications", async () => {
  expect(await f.h.clientApi("GET", "/api/v1/meta")).toMatchObject({
    status: 200,
    data: { self_service_billing_unit: "POINTS" },
  });
  const customer = await f.pointsCustomer("points-signup@example.test");
  const accounts = await f.h.clientApi<{ items: { id: string; currency: string }[] }>(
    "GET",
    `/api/v1/orgs/${customer.defaultOrgId}/billing-accounts`,
    customer.accessToken,
  );
  expect(accounts.data.items).toEqual([
    expect.objectContaining({ id: customer.accountId, currency: "POINTS" }),
  ]);
  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${customer.accountId}/credit-policy`,
      f.admin,
      { expected_version: "0", credit_limit_mode: "CUSTOM", credit_limit_atoms: points(10n) },
    ),
  ).toMatchObject({ status: 409, data: { error: { code: "points_credit_unsupported" } } });
  expect(
    await f.h.adminApi("PUT", "/admin/v1/finance/credit-policy/defaults/POINTS", f.admin, {
      credit_limit_atoms: "0",
    }),
  ).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
  expect(
    await f.h.clientApi("POST", "/api/v1/enterprise-applications", customer.accessToken, {
      id: crypto.randomUUID(),
      name: "Points enterprise",
      billing_currency: "POINTS",
      purpose: "Contracted usage",
    }),
  ).toMatchObject({
    status: 201,
    data: { billing_currency: "POINTS", status: "PENDING" },
  });
});

test("a workspace opened in fiat adds exactly one points account under concurrent requests", async () => {
  f.h.consoleConfig.selfServiceBillingUnit = "USD";
  const owner = await f.h.registerUser("points-existing-usd@example.test");
  f.h.consoleConfig.selfServiceBillingUnit = "POINTS";
  const outsider = await f.pointsCustomer("points-outsider@example.test");
  const accountsPath = `/api/v1/orgs/${owner.defaultOrgId}/billing-accounts`;
  const body = { currency: "POINTS" };
  expect((await f.h.clientApi("POST", accountsPath, outsider.accessToken, body)).status).toBe(404);
  const opened = await Promise.all(
    [1, 2].map(() => f.h.clientApi<{ id: string }>("POST", accountsPath, owner.accessToken, body)),
  );
  expect(opened.map(({ status }) => status).sort()).toEqual([200, 201]);
  expect(opened[0]!.data.id).toBe(opened[1]!.data.id);
  expect(await f.h.clientApi("GET", accountsPath, owner.accessToken)).toMatchObject({
    status: 200,
    data: {
      items: [
        { id: owner.defaultBillingAccountId, currency: "USD" },
        { id: opened[0]!.data.id, currency: "POINTS" },
      ],
    },
  });
});

test("orders quote paid points from the anchor at order time and keep the quote after the anchor changes", async () => {
  const customer = await f.pointsCustomer("points-anchor-quote@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "670" });
  const offer = await f.h.clientApi<{ items: { id: string; points_atoms: string }[] }>(
    "GET",
    "/api/v1/point-packages",
    customer.accessToken,
  );
  expect(offer.data.items.find(({ id }) => id === pkg.id)?.points_atoms).toBe(points(670n));
  const order = await f.placeOrder(customer, pkg.id);
  expect(order).toMatchObject({
    points_atoms: points(670n),
    state: "PENDING",
    checkout_url: `${f.checkoutUrl}?order_id=${order.id}`,
  });
  const repricing = {
    id: crypto.randomUUID(),
    base_currency: "CNY",
    points_numerator: "200",
    points_denominator: "1",
  };
  expect(
    (await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, repricing)).status,
  ).toBe(201);
  expect(
    (await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, repricing)).status,
  ).toBe(200);
  expect(
    await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
      ...repricing,
      id: crypto.randomUUID(),
      effective_from: new Date(Date.now() - 60_000).toISOString(),
    }),
  ).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
  const replay = await f.h.clientApi<PointOrderView>(
    "POST",
    `/api/v1/billing-accounts/${customer.accountId}/point-orders`,
    customer.accessToken,
    { id: order.id, package_id: pkg.id },
  );
  expect(replay).toMatchObject({ status: 200, data: { points_atoms: points(670n) } });
  expect((await f.placeOrder(customer, pkg.id)).points_atoms).toBe(points(1340n));
  const restore = { ...repricing, id: crypto.randomUUID(), points_numerator: "100" };
  expect(
    (await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, restore)).status,
  ).toBe(201);
});

test("payment credits paid and bonus lots once after a lost acknowledgement", async () => {
  const customer = await f.pointsCustomer("points-lost-ack@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "1000",
    bonus_points_atoms: points(50n),
    bonus_valid_days: 30,
  });
  const order = await f.placeOrder(customer, pkg.id);
  const payment = {
    payment_ref: `checkout:lost-ack:${order.id}`,
    payment_currency: "CNY",
    payment_minor: "1000",
    paid_at: order.created_at,
  };
  f.h.setGatewayInterceptor(async (url, init, forward) => {
    const response = await forward();
    return init?.method === "POST" && url.endsWith("/credits") && response.ok
      ? new Response("lost credit acknowledgement", { status: 503 })
      : response;
  });
  try {
    expect(await f.pay(order.id, payment)).toMatchObject({ status: 202, data: { state: "PAID" } });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  const completions = await Promise.all([1, 2].map(() => f.pay(order.id, payment)));
  for (const result of completions) {
    expect(result).toMatchObject({ status: 200, data: { state: "CREDITED" } });
  }
  expect(await f.walletAtoms(customer)).toBe(points(1050n));
  const details = await f.orderDetails(order.id);
  const lots = await f.h.gatewayInternalApi<{
    items: { id: string; kind: string; issued_atoms: string; expires_at: string | null }[];
  }>("POST", "/internal/v1/wallet-lots/query", {
    lot_ids: [details.data.lot_id, details.data.bonus_lot_id],
  });
  const expiry = new Date(Date.parse(order.created_at) + 30 * 86_400_000).getTime();
  expect(
    lots.data.items
      .map(({ kind, issued_atoms, expires_at }) => ({
        kind,
        issued_atoms,
        expires_at: expires_at ? new Date(expires_at).getTime() : null,
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind)),
  ).toEqual([
    { kind: "CASH", issued_atoms: points(1000n), expires_at: null },
    { kind: "GRANT", issued_atoms: points(50n), expires_at: expiry },
  ]);
});

test("payment receipts separate clock skew, retained exceptions and conflicting reports", async () => {
  const customer = await f.pointsCustomer("points-receipts@example.test");
  const exceptionQueue = () =>
    f.h.adminApi<{ items: { id: string }[]; attention: { payment_exceptions: number } }>(
      "GET",
      "/admin/v1/finance/point-orders?state=PAYMENT_EXCEPTION&billing_account_id=" +
        customer.accountId,
      f.admin,
    );
  const baseline = (await exceptionQueue()).data.attention.payment_exceptions;
  const pkg = await f.savePackage({ payment_currency: "USD", payment_minor: "999" });
  const order = await f.placeOrder(customer, pkg.id);
  const receipt = {
    payment_ref: `checkout:receipt:${order.id}`,
    payment_currency: "USD",
    payment_minor: "999",
    paid_at: order.created_at,
  };
  expect(
    await f.pay(order.id, { ...receipt, paid_at: new Date(Date.now() + 600_000).toISOString() }),
  ).toMatchObject({ status: 409, data: { error: { code: "payment_time_in_future" } } });
  expect(
    await f.pay(order.id, { ...receipt, payment_ref: "checkout:short", payment_minor: "998" }),
  ).toMatchObject({ status: 409, data: { error: { code: "payment_amount_mismatch" } } });
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: {
      state: "PENDING",
      payment_exceptions: [{ payment_ref: "checkout:short", reason: "payment_amount_mismatch" }],
    },
  });
  expect(await f.pay(order.id, receipt)).toMatchObject({
    status: 200,
    data: { state: "CREDITED", points_atoms: "7192800000000000000000" },
  });
  const later = new Date(Date.parse(order.created_at) + 1000).toISOString();
  expect(await f.pay(order.id, { ...receipt, paid_at: later })).toMatchObject({
    status: 409,
    data: { error: { code: "payment_receipt_conflict" } },
  });
  expect(await f.pay(order.id, { ...receipt, payment_ref: "checkout:twice" })).toMatchObject({
    status: 409,
    data: { error: { code: "payment_duplicate" } },
  });
  expect(await f.pay(order.id, { ...receipt, payment_ref: "checkout:short" })).toMatchObject({
    status: 409,
    data: { error: { code: "payment_reference_conflict" } },
  });
  const details = await f.orderDetails(order.id);
  expect(details.data.payment_exceptions).toEqual([
    expect.objectContaining({ payment_ref: "checkout:short", reason: "payment_amount_mismatch" }),
    expect.objectContaining({ payment_ref: "checkout:twice", reason: "payment_duplicate" }),
  ]);

  const exceptions = await exceptionQueue();
  expect(exceptions.data.items.map((row) => row.id)).toEqual([order.id]);
  expect(exceptions.data.attention.payment_exceptions).toBe(baseline + 1);

  const late = await f.placeOrder(customer, pkg.id);
  expect(
    await f.pay(late.id, {
      ...receipt,
      payment_ref: `checkout:early:${late.id}`,
      paid_at: new Date(Date.parse(late.created_at) - 60_000).toISOString(),
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "payment_outside_quote_window" } } });
  expect(await f.orderDetails(late.id)).toMatchObject({
    data: { state: "PENDING", payment_exceptions: [{ reason: "payment_outside_quote_window" }] },
  });
});

test("rejected credits hold the payment and only refundable holds accept an uncredited refund", async () => {
  const customer = await f.pointsCustomer("points-credit-holds@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "500" });
  const rejectCredits = (code: string) =>
    f.h.setGatewayInterceptor(async (url, _init, forward) =>
      url.endsWith("/credits")
        ? Response.json({ error: { code, message: "rejected" } }, { status: 409 })
        : forward(),
    );
  const refundBody = (paymentRef: string, providerRef: string) => ({
    payment_ref: paymentRef,
    provider_ref: providerRef,
    payment_currency: "CNY",
    refund_minor: "500",
    refunded_at: new Date().toISOString(),
  });

  const conflicted = await f.placeOrder(customer, pkg.id);
  const conflictedReceipt = {
    payment_ref: `checkout:conflict:${conflicted.id}`,
    payment_currency: "CNY",
    payment_minor: "500",
    paid_at: conflicted.created_at,
  };
  rejectCredits("credit_external_ref_conflict");
  try {
    expect(await f.pay(conflicted.id, conflictedReceipt)).toMatchObject({
      status: 202,
      data: { state: "PAYMENT_REVIEW", credit_hold_reason: "credit_reference_conflict" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(
    await f.h.adminApi(
      "PUT",
      `/internal/points-orders/${conflicted.id}/uncredited-refund`,
      f.token,
      refundBody(conflictedReceipt.payment_ref, "refund:conflict"),
    ),
  ).toMatchObject({ status: 409, data: { error: { code: "uncredited_refund_conflict" } } });

  const full = await f.placeOrder(customer, pkg.id);
  const fullReceipt = { ...conflictedReceipt, payment_ref: `checkout:full:${full.id}` };
  fullReceipt.paid_at = full.created_at;
  rejectCredits("wallet_balance_limit_exceeded");
  try {
    expect(await f.pay(full.id, fullReceipt)).toMatchObject({
      status: 202,
      data: { state: "PAYMENT_REVIEW", credit_hold_reason: "wallet_balance_limit_exceeded" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  expect(await f.pay(full.id, fullReceipt)).toMatchObject({
    status: 202,
    data: { state: "PAYMENT_REVIEW" },
  });
  const returned = refundBody(fullReceipt.payment_ref, "refund:wallet-full");
  const uncreditedPath = `/internal/points-orders/${full.id}/uncredited-refund`;
  expect(
    await f.h.adminApi("POST", uncreditedPath, f.token, { payment_ref: fullReceipt.payment_ref }),
  ).toMatchObject({ status: 200 });
  expect(await f.h.adminApi("PUT", uncreditedPath, f.token, returned)).toMatchObject({
    status: 200,
  });
  expect(await f.h.adminApi("PUT", uncreditedPath, f.token, returned)).toMatchObject({
    status: 200,
  });
  expect(await f.orderDetails(full.id)).toMatchObject({
    data: { state: "REFUNDED", refunded_minor: "500" },
  });
  expect(await f.walletAtoms(customer)).toBe("0");
});

test("refunds follow unused paid points, claw back unused bonus proportionally and restore both on cancel", async () => {
  const customer = await f.pointsCustomer("points-refunds@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "10000",
    bonus_points_atoms: points(2000n),
    bonus_valid_days: 30,
  });
  const order = await f.paidOrder(customer, pkg);
  const lots = (await f.orderDetails(order.id)).data;
  expect(
    (await f.consume(customer.accountId, lots.bonus_lot_id!, "GRANT", points(500n))).status,
  ).toBe(200);
  expect((await f.consume(customer.accountId, lots.lot_id!, "CASH", points(1000n))).status).toBe(
    200,
  );
  expect(await f.orderDetails(order.id)).toMatchObject({ data: { refundable_minor: "9000" } });

  const refunds = `/internal/points-orders/${order.id}/refunds`;
  const replayOrder = () =>
    f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${customer.accountId}/point-orders`,
      customer.accessToken,
      { id: order.id, package_id: pkg.id },
    );
  const begin = (refund_minor: string) =>
    f.h.adminApi("POST", refunds, f.token, { id: crypto.randomUUID(), refund_minor });
  expect(await begin("9001")).toMatchObject({
    status: 409,
    data: { error: { code: "refund_amount_exceeded" } },
  });
  const partial = await begin("4500");
  expect(partial).toMatchObject({
    status: 200,
    data: { state: "READY", points_atoms: points(4500n), bonus_points_atoms: points(900n) },
  });
  expect(await replayOrder()).toMatchObject({
    status: 200,
    data: { refunded_minor: "0", refund_in_progress: true, refundable_minor: "0" },
  });
  expect(await f.walletAtoms(customer)).toBe(points(5100n));
  expect(await begin("100")).toMatchObject({
    status: 409,
    data: { error: { code: "refund_in_progress" } },
  });
  const cancel = { action: "CANCEL", provider_ref: "refund:declined-by-channel" };
  for (const _retry of [1, 2]) {
    expect(
      await f.h.adminApi("PUT", `${refunds}/${String(partial.data.id)}`, f.token, cancel),
    ).toMatchObject({ status: 200, data: { state: "CANCELED" } });
  }
  expect(await f.walletAtoms(customer)).toBe(points(10_500n));

  const completedRefundOrders = () =>
    f.h.adminApi(
      "GET",
      "/admin/v1/finance/point-orders?state=HAS_REFUND&billing_account_id=" + customer.accountId,
      f.admin,
    );
  expect(await completedRefundOrders()).toMatchObject({ status: 200, data: { items: [] } });
  const full = await begin("9000");
  expect(full).toMatchObject({
    status: 200,
    data: { state: "READY", points_atoms: points(9000n), bonus_points_atoms: points(1500n) },
  });
  expect(await f.walletAtoms(customer)).toBe("0");
  expect(
    await f.h.adminApi("PUT", `${refunds}/${String(full.data.id)}`, f.token, {
      action: "REFUND",
      provider_ref: "refund:completed",
      payment_currency: "CNY",
      refund_minor: "9000",
      refunded_at: new Date().toISOString(),
    }),
  ).toMatchObject({ status: 200, data: { state: "REFUNDED" } });
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { refunded_minor: "9000", refundable_minor: "0" },
  });
  expect(await replayOrder()).toMatchObject({
    status: 200,
    data: { refunded_minor: "9000", refund_in_progress: false, refundable_minor: "0" },
  });
  expect(await completedRefundOrders()).toMatchObject({
    status: 200,
    data: { items: [{ id: order.id }] },
  });
  expect(await begin("1")).toMatchObject({
    status: 409,
    data: { error: { code: "refund_amount_exceeded" } },
  });
  expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
});

test("refunds close seven days after payment", async () => {
  const customer = await f.pointsCustomer("points-refund-window@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "300" });
  const order = await f.paidOrder(customer, pkg);
  const paidAt = new Date(Date.parse(order.paid_at!) - 8 * 86_400_000);
  await f.h.conDb`
    UPDATE public.point_orders SET created_at = created_at - interval '8 days',
      expires_at = expires_at - interval '8 days', paid_at = ${paidAt},
      payment_receipt = jsonb_set(payment_receipt, '{paid_at}', to_jsonb(${paidAt.toISOString()}::text))
    WHERE id = ${order.id}
  `;
  expect(await f.orderDetails(order.id)).toMatchObject({ data: { refundable_minor: "0" } });
  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
      id: crypto.randomUUID(),
      refund_minor: "1",
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "refund_window_closed" } } });
});

test("the operations queue isolates attention orders and the summary splits payment currencies", async () => {
  const from = new Date().toISOString();
  const customer = await f.pointsCustomer("points-operations@example.test");
  const yuan = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "2000",
    bonus_points_atoms: points(100n),
    bonus_valid_days: 30,
  });
  const dollar = await f.savePackage({ payment_currency: "USD", payment_minor: "500" });
  const credited = await f.paidOrder(customer, yuan);
  await f.settlePointsInference(customer);
  expect(
    await f.h.clientApi(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/wallet`,
      customer.accessToken,
    ),
  ).toMatchObject({ status: 200, data: { spent_atoms: points(500n) } });
  const refunding = await f.paidOrder(customer, dollar);
  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${refunding.id}/refunds`, f.token, {
      id: crypto.randomUUID(),
      refund_minor: "100",
    }),
  ).toMatchObject({ status: 200, data: { state: "READY" } });
  const awaiting = await f.placeOrder(customer, yuan.id);
  f.h.setGatewayInterceptor(async (url, _init, forward) =>
    url.endsWith("/credits") ? new Response("unavailable", { status: 503 }) : forward(),
  );
  try {
    expect(
      await f.pay(awaiting.id, {
        payment_ref: `checkout:awaiting:${awaiting.id}`,
        payment_currency: "CNY",
        payment_minor: "2000",
        paid_at: awaiting.created_at,
      }),
    ).toMatchObject({ status: 202, data: { state: "PAID" } });
  } finally {
    f.h.setGatewayInterceptor(null);
  }

  const queue = (state: string) =>
    f.h.adminApi<{
      items: { id: string }[];
      attention: { awaiting_credit: number; refunds_in_progress: number };
    }>(
      "GET",
      `/admin/v1/finance/point-orders?state=${state}&billing_account_id=${customer.accountId}`,
      f.admin,
    );
  const attention = await queue("ATTENTION");
  expect(attention.status).toBe(200);
  expect(attention.data.items.map(({ id }) => id)).toEqual([awaiting.id, refunding.id]);
  expect(attention.data.attention.awaiting_credit).toBeGreaterThanOrEqual(1);
  expect(attention.data.attention.refunds_in_progress).toBeGreaterThanOrEqual(1);
  expect((await queue("CREDITED")).data.items.map(({ id }) => id)).toEqual([
    refunding.id,
    credited.id,
  ]);

  expect((await queue("REFUND_IN_PROGRESS")).data.items.map((row) => row.id)).toEqual([
    refunding.id,
  ]);
  expect((await queue("BONUS_FAILURE")).data.items).toEqual([]);
  const contributions = await f.h.adminApi(
    "GET",
    "/admin/v1/finance/points-summary?metric=refunding_minor&currency=USD&digits=2&from=" +
      encodeURIComponent(from),
    f.admin,
  );
  expect(contributions.status).toBe(200);
  expect(contributions.data.breakdown).toMatchObject({
    total: 1,
    items: [{ order_id: refunding.id, amount_minor: "100" }],
  });

  const summary = await f.h.adminApi<{ items: Record<string, unknown>[] }>(
    "GET",
    `/admin/v1/finance/points-summary?from=${encodeURIComponent(from)}`,
    f.admin,
  );
  expect(summary.status).toBe(200);
  expect(
    [...summary.data.items].sort((a, b) =>
      String(a.payment_currency).localeCompare(String(b.payment_currency)),
    ),
  ).toEqual([
    {
      payment_currency: "CNY",
      payment_minor_digits: 2,
      order_count: 1,
      paid_minor: "2000",
      refunded_minor: "0",
      refunding_minor: "0",
      deferred_minor: "1600",
      recognized_minor: "400",
      bonus: {
        issued_atoms: points(100n),
        remaining_atoms: "0",
        expired_atoms: "0",
        clawed_back_atoms: "0",
        other_adjusted_atoms: "0",
        consumed_atoms: points(100n),
        consumed_minor: "100",
      },
    },
    {
      payment_currency: "USD",
      payment_minor_digits: 2,
      order_count: 1,
      paid_minor: "500",
      refunded_minor: "0",
      refunding_minor: "100",
      deferred_minor: "400",
      recognized_minor: "0",
      bonus: {
        issued_atoms: "0",
        remaining_atoms: "0",
        expired_atoms: "0",
        clawed_back_atoms: "0",
        other_adjusted_atoms: "0",
        consumed_atoms: "0",
        consumed_minor: "0",
      },
    },
  ]);
});

test.each(["already paid", "underpaid", "outside the quote window"] as const)(
  "a payment reference credited on another order is refused for an order that is %s without retaining an exception",
  async (variant) => {
    const customer = await f.pointsCustomer(
      `points-claimed-ref-${variant.replaceAll(" ", "-")}@example.test`,
    );
    const pkg = await f.savePackage({ payment_currency: "USD", payment_minor: "700" });
    const first = await f.paidOrder(customer, pkg);
    const second =
      variant === "already paid"
        ? await f.paidOrder(customer, pkg)
        : await f.placeOrder(customer, pkg.id);
    const receipt = {
      payment_ref: `checkout:${first.id}`,
      payment_currency: "USD",
      payment_minor: variant === "underpaid" ? "699" : "700",
      paid_at:
        variant === "outside the quote window"
          ? new Date(Date.parse(second.created_at) - 60_000).toISOString()
          : second.created_at,
    };
    expect(await f.pay(second.id, receipt)).toMatchObject({
      status: 409,
      data: { error: { code: "payment_reference_conflict" } },
    });
    expect((await f.orderDetails(second.id)).data.payment_exceptions).toEqual([]);
  },
);

test("reserved points references are refused by manual grants and adjustments", async () => {
  const customer = await f.pointsCustomer("points-reserved-refs@example.test");
  const order = crypto.randomUUID();
  const path = (kind: string) => `/admin/v1/finance/billing-accounts/${customer.accountId}/${kind}`;
  const grant = (external_ref: string) =>
    f.h.adminApi("POST", path("grants"), f.admin, {
      currency: "POINTS",
      external_ref,
      amount_atoms: points(1n),
    });
  const adjust = (external_ref: string, delta: string) =>
    f.h.adminApi("POST", path("adjustments"), f.admin, {
      currency: "POINTS",
      external_ref,
      delta_atoms: delta,
      lot_kind: "GRANT",
      reason: "Manual correction",
    });
  for (const ref of [`points-order:${order}`, `points-bonus:${order}`]) {
    expect(await grant(ref)).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
  }
  for (const ref of [
    `points-refund:${order}`,
    `points-refund-bonus:${order}`,
    `restore:points-refund-bonus:${order}`,
  ]) {
    expect(await adjust(ref, `-${points(1n)}`)).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
  }
  expect((await grant(`manual-grant:${order}`)).status).toBe(200);
  expect((await adjust(`manual-adjust:${order}`, `-${points(1n)}`)).status).toBe(200);
});

test("attention lists held payments that need a ledger check and orders whose bonus was not issued", async () => {
  const customer = await f.pointsCustomer("points-manual-attention@example.test");
  const plain = await f.savePackage({ payment_currency: "CNY", payment_minor: "800" });
  const bonus = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "900",
    bonus_points_atoms: points(10n),
    bonus_valid_days: 7,
  });
  const receiptFor = (order: PointOrderView, amount: string) => ({
    payment_ref: `checkout:attention:${order.id}`,
    payment_currency: "CNY",
    payment_minor: amount,
    paid_at: order.created_at,
  });
  const conflicted = await f.placeOrder(customer, plain.id);
  f.h.setGatewayInterceptor(async (url, _init, forward) =>
    url.endsWith("/credits")
      ? Response.json(
          { error: { code: "credit_external_ref_conflict", message: "rejected" } },
          { status: 409 },
        )
      : forward(),
  );
  try {
    expect(await f.pay(conflicted.id, receiptFor(conflicted, "800"))).toMatchObject({
      status: 202,
      data: { credit_hold_reason: "credit_reference_conflict" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  const bonusless = await f.placeOrder(customer, bonus.id);
  f.h.setGatewayInterceptor(async (url, init, forward) =>
    url.endsWith("/credits") && String(init?.body).includes("points-bonus:")
      ? Response.json(
          { error: { code: "wallet_balance_limit_exceeded", message: "rejected" } },
          { status: 409 },
        )
      : forward(),
  );
  try {
    expect(await f.pay(bonusless.id, receiptFor(bonusless, "900"))).toMatchObject({
      status: 200,
      data: { state: "CREDITED", bonus_credited: false },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  const attention = await f.h.adminApi<{
    items: { id: string }[];
    attention: { payment_review: number; bonus_failures: number };
  }>(
    "GET",
    `/admin/v1/finance/point-orders?state=ATTENTION&billing_account_id=${customer.accountId}`,
    f.admin,
  );
  expect(attention.status).toBe(200);
  expect(attention.data.items.map(({ id }) => id).sort()).toEqual(
    [conflicted.id, bonusless.id].sort(),
  );
  expect(attention.data.attention.payment_review).toBeGreaterThanOrEqual(1);
  expect(attention.data.attention.bonus_failures).toBeGreaterThanOrEqual(1);
});

test("the summary counts a refund whose paid points are already debited as refunding", async () => {
  const from = new Date().toISOString();
  const customer = await f.pointsCustomer("points-summary-debiting@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "1000",
    bonus_points_atoms: points(100n),
    bonus_valid_days: 30,
  });
  const order = await f.paidOrder(customer, pkg);
  const refund = { id: crypto.randomUUID(), refund_minor: "400" };
  const refunds = `/internal/points-orders/${order.id}/refunds`;
  f.h.setGatewayInterceptor(async (url, init, forward) =>
    url.endsWith("/adjustments") && String(init?.body).includes("points-refund-bonus:")
      ? new Response("unavailable", { status: 503 })
      : forward(),
  );
  try {
    expect(await f.h.adminApi("POST", refunds, f.token, refund)).toMatchObject({
      status: 202,
      data: { state: "DEBITING" },
    });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  const summary = await f.h.adminApi<{ items: Record<string, unknown>[] }>(
    "GET",
    `/admin/v1/finance/points-summary?from=${encodeURIComponent(from)}`,
    f.admin,
  );
  expect(summary.data.items).toEqual([
    expect.objectContaining({
      payment_currency: "CNY",
      paid_minor: "1000",
      refunded_minor: "0",
      refunding_minor: "400",
      deferred_minor: "600",
      recognized_minor: "0",
    }),
  ]);
  expect(await f.h.adminApi("POST", refunds, f.token, refund)).toMatchObject({
    status: 200,
    data: { state: "READY" },
  });
});

test.each([true, false])(
  "a concurrent refund replay writes the Gateway clawback receipt once (lost response: %s)",
  async (lostResponse) => {
    const customer = await f.pointsCustomer(`points-clawback-${lostResponse}@example.test`);
    const pkg = await f.savePackage({
      payment_currency: "CNY",
      payment_minor: "1000",
      bonus_points_atoms: points(100n),
      bonus_valid_days: 30,
    });
    const order = await f.paidOrder(customer, pkg);
    const firstClawback = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    let clawbacks = 0;
    f.h.setGatewayInterceptor(async (url, init, forward) => {
      if (!url.endsWith("/adjustments") || !String(init?.body).includes("points-refund-bonus:")) {
        return forward();
      }
      const response = await forward();
      if (++clawbacks !== 1) return response;
      firstClawback.resolve();
      await releaseFirst.promise;
      return lostResponse ? new Response("lost response", { status: 503 }) : response;
    });
    const refunds = `/internal/points-orders/${order.id}/refunds`;
    const refund = { id: crypto.randomUUID(), refund_minor: "600" };
    const begin = () => f.h.adminApi("POST", refunds, f.token, refund);
    const first = begin();
    try {
      await Promise.race([
        firstClawback.promise,
        first.then(() => {
          throw new Error("Refund finished before the bonus debit");
        }),
      ]);
      const ready = { status: 200, data: { state: "READY", bonus_points_atoms: points(60n) } };
      expect(await begin()).toMatchObject(ready);
      releaseFirst.resolve();
      expect(await first).toMatchObject(ready);
      expect(await f.walletAtoms(customer)).toBe(points(440n));
    } finally {
      releaseFirst.resolve();
      await first;
      f.h.setGatewayInterceptor(null);
    }
  },
);
