import { afterAll, beforeAll, expect, test } from "bun:test";
import { createPointsFixture, points, type PointsFixture } from "./helpers/points-fixture.ts";
import { createCatalogRepository } from "@gateway/ledger";
import { waitFor } from "./adversarial-billing-fixture.ts";

let f: PointsFixture;

beforeAll(async () => {
  f = await createPointsFixture();
});

afterAll(async () => {
  await f?.h.close();
});

test.each(["CANCEL", "REFUND"] as const)(
  "a pending points refund protects its restoration capacity until %s",
  async (action) => {
    const customer = await f.pointsCustomer(`points-capacity-${action.toLowerCase()}@example.test`);
    const pkg = await f.savePackage({
      payment_currency: "CNY",
      payment_minor: "10",
      bonus_points_atoms: points(3n),
    });
    const order = await f.paidOrder(customer, pkg);
    const max = 10n ** 38n - 1n;
    const issued = 13n * 10n ** 18n;
    const grant = (amount: bigint, ref: string) =>
      f.h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${customer.accountId}/grants`,
        f.admin,
        { amount_atoms: String(amount), external_ref: ref },
      );
    const path = `/internal/points-orders/${order.id}/refunds`;
    const id = crypto.randomUUID();
    expect(await f.h.adminApi("POST", path, f.token, { id, refund_minor: "10" })).toMatchObject({
      status: 200,
      data: { state: "READY" },
    });
    expect(await grant(max - issued + 1n, "exceeds-capacity")).toMatchObject({
      status: 409,
      data: { error: { code: "wallet_balance_limit_exceeded" } },
    });
    expect((await grant(max - issued, "fits-capacity")).status).toBe(200);
    const result = {
      action,
      provider_ref: `checkout:capacity-${action.toLowerCase()}`,
      ...(action === "REFUND"
        ? { payment_currency: "CNY", refund_minor: "10", refunded_at: new Date().toISOString() }
        : {}),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await f.h.adminApi("PUT", `${path}/${id}`, f.token, result)).toMatchObject({
        status: 200,
        data: { state: action === "REFUND" ? "REFUNDED" : "CANCELED" },
      });
    }
    if (action === "REFUND")
      expect((await grant(issued, "refund-capacity-released")).status).toBe(200);
    expect(await f.walletAtoms(customer)).toBe(String(max));
    expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  },
);

test.each([
  ["bonus", 1n],
  ["bonus", 30n],
  ["paid", 1n],
  ["paid", 100n],
] as const)(
  "a pending %s inference reservation of %s points keeps a full refund waiting",
  async (kind, held) => {
    const bonus = kind === "bonus" ? 30n : 0n;
    const customer = await f.pointsCustomer(`points-refund-held-${kind}-${held}@example.test`);
    const pkg = await f.savePackage({
      payment_currency: "CNY",
      payment_minor: "100",
      bonus_points_atoms: points(bonus),
    });
    const order = await f.paidOrder(customer, pkg);
    const catalog = createCatalogRepository(f.h.gwDb);
    const supplier = await catalog.upsertUpstreamAccount({ name: `refund-hold-${kind}-${held}` });
    const channel = await catalog.upsertChannel({
      account_id: supplier.id,
      name: "refund hold",
      kind: "openai",
      base_url: f.h.mockUrl,
      secret_ciphertext: "fixture",
      rpm: 100,
      concurrency: 10,
    });
    const request = crypto.randomUUID();
    const ledger = f.h.gateway.ledger;
    await ledger.rechargeSupplier({
      account_id: supplier.id,
      currency: "USD",
      external_ref: "refund-hold",
      amount_atoms: "10",
    });
    try {
      expect(
        await ledger.acquireHold({
          request_id: request,
          attempt_id: crypto.randomUUID(),
          billing_account_id: customer.accountId,
          currency: "POINTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "points-refund-hold",
          customer_atoms: points(held),
          supplier_atoms: "1",
          supplier_account_id: supplier.id,
          supplier_channel_id: channel.id,
          supplier_currency: "USD",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true, held_atoms: points(held) });
      const refund = { id: crypto.randomUUID(), refund_minor: "100" };
      const path = `/internal/points-orders/${order.id}/refunds`;
      expect(await f.h.adminApi("POST", path, f.token, refund)).toMatchObject({
        status: 202,
        data: { state: "DEBITING" },
      });
      expect(await ledger.releaseHold(request)).toBe(true);
      await ledger.releaseIdleLeases();
      expect(await f.h.adminApi("POST", path, f.token, refund)).toMatchObject({
        status: 200,
        data: { state: "READY", bonus_points_atoms: points(bonus) },
      });
      expect(await f.walletAtoms(customer)).toBe("0");
      expect((await ledger.auditConservation()).ok).toBe(true);
    } finally {
      await ledger.releaseHold(request);
    }
  },
);

test("a customer with no usage still sees zero consumption during and after a full refund", async () => {
  const customer = await f.pointsCustomer("points-refund-consumption@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "3600",
    bonus_points_atoms: points(400n),
    bonus_valid_days: 30,
  });
  const order = await f.paidOrder(customer, pkg);
  const path = `/internal/points-orders/${order.id}/refunds`;
  const wallet = () =>
    f.h.clientApi(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/wallet`,
      customer.accessToken,
    );

  expect(await wallet()).toMatchObject({
    status: 200,
    data: { available_atoms: points(4000n), spent_atoms: "0" },
  });
  const id = crypto.randomUUID();
  const start = () => f.h.adminApi("POST", path, f.token, { id, refund_minor: "3600" });
  expect(await start()).toMatchObject({ status: 200, data: { state: "READY" } });
  expect(await start()).toMatchObject({ status: 200, data: { state: "READY" } });
  const debited = {
    status: 200,
    data: {
      available_atoms: "0",
      spent_atoms: "0",
      lots: [
        expect.objectContaining({ kind: "GRANT", spent_atoms: "0", available_atoms: "0" }),
        expect.objectContaining({ kind: "CASH", spent_atoms: "0", available_atoms: "0" }),
      ],
    },
  };
  expect(await wallet()).toMatchObject(debited);
  expect(
    await f.h.adminApi("PUT", `${path}/${id}`, f.token, {
      action: "REFUND",
      provider_ref: "checkout:full-refund-no-consumption",
      payment_currency: "CNY",
      refund_minor: "3600",
      refunded_at: new Date().toISOString(),
    }),
  ).toMatchObject({ status: 200, data: { state: "REFUNDED" } });
  expect(await wallet()).toMatchObject(debited);
  expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
});

test("manual credits and positive adjustments cannot fund a points wallet but grants can", async () => {
  const customer = await f.pointsCustomer("points-manual-topup@example.test");
  const post = (operation: string, body: Record<string, string>) =>
    f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${customer.accountId}/${operation}`,
      f.admin,
      { external_ref: `release-safety:${operation}`, ...body },
    );
  expect(await post("topups", { amount_atoms: points(19n) })).toMatchObject({ status: 409 });
  expect(
    await post("adjustments", {
      delta_atoms: points(19n),
      lot_kind: "GRANT",
      reason: "Customer compensation",
    }),
  ).toMatchObject({ status: 409 });
  expect(
    await f.h.gatewayInternalApi("POST", `/internal/v1/wallets/${customer.accountId}/credits`, {
      currency: "POINTS",
      external_ref: "release-safety:direct-cash-credit",
      amount_atoms: points(19n),
      kind: "CASH",
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "points_manual_credit_unsupported" } } });
  expect(await f.walletAtoms(customer)).toBe("0");
  expect(await post("grants", { amount_atoms: points(7n) })).toMatchObject({ status: 200 });
  expect(await f.walletAtoms(customer)).toBe(points(7n));
});

test.each(["POINTS", "USD"] as const)(
  "Gateway enterprise enablement accepts contract accounts and rejects self-service %s points units",
  async (unit) => {
    const catalog = createCatalogRepository(f.h.gwDb);
    const account = await catalog.upsertBillingAccount({
      name: `enterprise compatibility ${unit}`,
      currency: unit,
      external_ref: `console:org:${crypto.randomUUID()}`,
      rpm: 60,
      tpm: 600,
      concurrency: 2,
    });
    const enable = () =>
      f.h.gatewayInternalApi(
        "PUT",
        `/internal/v1/console/billing-accounts/${account.id}/enterprise`,
        {},
      );
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await enable()).toMatchObject(
        unit === "POINTS"
          ? { status: 400, data: { error: { code: "invalid_billing_unit" } } }
          : { status: 200, data: { enabled: true } },
      );
    }
    const accounts = await f.h
      .gwDb`SELECT 1 FROM public.enterprise_accounts WHERE billing_account_id = ${account.id}`;
    expect(accounts).toHaveLength(unit === "POINTS" ? 0 : 1);
  },
);

test("wallet lot dates preserve the same instant and serialize with an explicit UTC offset", async () => {
  const customer = await f.pointsCustomer("points-lot-timezone@example.test");
  const expiresAt = "2099-12-08T10:12:13.123Z";
  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${customer.accountId}/grants`,
      f.admin,
      {
        amount_atoms: points(1n),
        external_ref: "release-safety:dated-grant",
        expires_at: expiresAt,
      },
    ),
  ).toMatchObject({ status: 200 });
  const started = Date.now() - 5000;
  const wallet = await f.h.clientApi<{ lots: { expires_at: string; created_at: string }[] }>(
    "GET",
    `/api/v1/billing-accounts/${customer.accountId}/wallet`,
    customer.accessToken,
  );
  expect(wallet).toMatchObject({ status: 200, data: { lots: [{ expires_at: expiresAt }] } });
  const createdAt = wallet.data.lots[0]!.created_at;
  expect(createdAt.endsWith("Z")).toBe(true);
  expect(Date.parse(createdAt)).toBeGreaterThanOrEqual(started);
  expect(Date.parse(createdAt)).toBeLessThanOrEqual(Date.now());
});

test("metrics track outstanding payment work and overdue refunds until resolved", async () => {
  const metrics = async () => {
    const response = await fetch(`${f.h.adminUrlHttp}/metrics`);
    expect(response.status).toBe(200);
    return response.text();
  };
  const awaitingMetric = 'stg_console_points_orders_pending{reason="awaiting_credit"}';
  const reviewMetric = 'stg_console_points_orders_pending{reason="payment_review"}';
  const bonusMetric = 'stg_console_points_orders_pending{reason="bonus_failure"}';
  const exceptionsMetric = "stg_console_points_payment_exceptions_pending";
  const readyMetric = 'stg_console_points_refunds_pending{state="READY"}';
  const overdueMetric = 'stg_console_points_refunds_overdue{state="READY"}';
  const oldestMetric = 'stg_console_points_refund_oldest_timestamp_seconds{state="READY"}';
  const sample = (body: string, name: string) =>
    Number(
      body
        .split("\n")
        .find((line) => line.startsWith(`${name} `))
        ?.slice(name.length + 1),
    );
  const before = await metrics();
  const customer = await f.pointsCustomer("points-metrics-backlog@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "50" });
  const withBonus = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "100",
    bonus_points_atoms: points(20n),
  });
  const exception = await f.placeOrder(customer, pkg.id);
  expect(
    await f.pay(exception.id, {
      payment_ref: "checkout:release-safety-underpaid",
      payment_currency: "CNY",
      payment_minor: "1",
      paid_at: exception.created_at!,
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "payment_amount_mismatch" } } });

  const waiting = await f.placeOrder(customer, pkg.id);
  const held = await f.placeOrder(customer, pkg.id);
  const bonus = await f.placeOrder(customer, withBonus.id);
  const report = (order: typeof waiting, paymentMinor: string) =>
    f.pay(order.id, {
      payment_ref: `checkout:release-safety-${order.id}`,
      payment_currency: "CNY",
      payment_minor: paymentMinor,
      paid_at: order.created_at,
    });
  const rejected = () =>
    Response.json(
      { error: { code: "wallet_balance_limit_exceeded", message: "Limit reached" } },
      { status: 409 },
    );
  f.h.setGatewayInterceptor(async (url, init, forward) => {
    if (!url.endsWith("/credits")) return forward();
    const { external_ref } = JSON.parse(String(init?.body)) as { external_ref: string };
    if (external_ref === `points-order:${waiting.id}`)
      return new Response("unavailable", { status: 503 });
    if (external_ref === `points-order:${held.id}` || external_ref === `points-bonus:${bonus.id}`)
      return rejected();
    return forward();
  });
  try {
    expect(await report(waiting, "50")).toMatchObject({ status: 202, data: { state: "PAID" } });
    expect(await report(held, "50")).toMatchObject({
      status: 202,
      data: { state: "PAYMENT_REVIEW" },
    });
    expect(await report(bonus, "100")).toMatchObject({ status: 200, data: { state: "CREDITED" } });
  } finally {
    f.h.setGatewayInterceptor(null);
  }
  const paid = await f.paidOrder(customer, pkg);
  const path = `/internal/points-orders/${paid.id}/refunds`;
  const id = crypto.randomUUID();
  expect(await f.h.adminApi("POST", path, f.token, { id, refund_minor: "50" })).toMatchObject({
    status: 200,
    data: { state: "READY" },
  });
  const fresh = await metrics();
  expect(sample(fresh, "stg_console_points_metrics_ready")).toBe(1);
  for (const name of [awaitingMetric, reviewMetric, bonusMetric, exceptionsMetric, readyMetric]) {
    expect(sample(fresh, name)).toBe(sample(before, name) + 1);
  }
  expect(sample(fresh, overdueMetric)).toBe(sample(before, overdueMetric));
  const twoHoursAgo = Math.floor(Date.now() / 1000) - 7200;
  await f.h
    .conDb`UPDATE public.point_refunds SET created_at = to_timestamp(${twoHoursAgo}) WHERE id = ${id}`;
  const stale = await metrics();
  expect(sample(stale, oldestMetric)).toBe(twoHoursAgo);
  expect(sample(stale, overdueMetric)).toBe(sample(before, overdueMetric) + 1);
  expect(
    await f.h.adminApi("PUT", `${path}/${id}`, f.token, {
      action: "CANCEL",
      provider_ref: "checkout:release-safety-refund-canceled",
    }),
  ).toMatchObject({ status: 200, data: { state: "CANCELED" } });
  const resolved = await metrics();
  expect(sample(resolved, overdueMetric)).toBe(sample(before, overdueMetric));
  expect(sample(resolved, oldestMetric)).toBe(sample(before, oldestMetric));
});

test("manual points reductions preserve an expired lot and do not count as sales or bonus usage", async () => {
  const from = new Date().toISOString();
  const customer = await f.pointsCustomer("points-adjustment-accounting@example.test");
  const finance = `/admin/v1/finance/billing-accounts/${customer.accountId}`;
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "900",
    bonus_points_atoms: points(40n),
  });
  await f.paidOrder(customer, pkg);
  expect(
    await f.h.adminApi("POST", `${finance}/grants`, f.admin, {
      amount_atoms: points(20n),
      external_ref: "release-safety:expired-grant",
      expires_at: "2020-01-01T00:00:00.000Z",
    }),
  ).toMatchObject({ status: 200 });
  expect(
    await f.h.adminApi("POST", `${finance}/adjustments`, f.admin, {
      external_ref: "release-safety:points-reduced",
      delta_atoms: `-${points(50n)}`,
      reason: "Correction",
    }),
  ).toMatchObject({ status: 200 });
  expect(
    await f.h.clientApi(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/wallet`,
      customer.accessToken,
    ),
  ).toMatchObject({
    status: 200,
    data: {
      spent_atoms: "0",
      expired_atoms: points(20n),
      lots: expect.arrayContaining([
        expect.objectContaining({
          external_ref: "release-safety:expired-grant",
          available_atoms: "0",
          expired_atoms: points(20n),
        }),
      ]),
    },
  });
  expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  expect(
    await f.h.adminApi(
      "GET",
      `/admin/v1/finance/points-summary?from=${encodeURIComponent(from)}`,
      f.admin,
    ),
  ).toMatchObject({
    status: 200,
    data: {
      items: [
        {
          payment_currency: "CNY",
          recognized_minor: "0",
          deferred_minor: "900",
          bonus: { consumed_atoms: "0" },
        },
      ],
    },
  });
});

test("failed refund restores cash but an expired bonus stays unavailable", async () => {
  const customer = await f.pointsCustomer("points-refund-expired-bonus@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "240",
    bonus_points_atoms: points(30n),
    bonus_valid_days: 1,
  });
  const order = await f.paidOrder(customer, pkg);
  const refund = `/internal/points-orders/${order.id}/refunds`;
  const id = crypto.randomUUID();
  expect(await f.h.adminApi("POST", refund, f.token, { id, refund_minor: "240" })).toMatchObject({
    status: 200,
    data: { state: "READY" },
  });
  const bonusLot = (await f.orderDetails(order.id)).data.bonus_lot_id;
  expect(bonusLot).toBeDefined();
  await f.h
    .gwDb`UPDATE public.wallet_lots SET expires_at = now() - interval '1 second' WHERE id = ${bonusLot!}`;
  const outcome = { action: "CANCEL", provider_ref: "checkout:refund-canceled-after-bonus-expiry" };
  for (const _attempt of [1, 2]) {
    expect(await f.h.adminApi("PUT", `${refund}/${id}`, f.token, outcome)).toMatchObject({
      status: 200,
      data: { state: "CANCELED" },
    });
  }
  expect(
    await f.h.clientApi(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/wallet`,
      customer.accessToken,
    ),
  ).toMatchObject({
    status: 200,
    data: {
      available_atoms: points(240n),
      expired_atoms: points(30n),
      spent_atoms: "0",
      lots: expect.arrayContaining([
        expect.objectContaining({ id: bonusLot, available_atoms: "0", expired_atoms: points(30n) }),
      ]),
    },
  });
  expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
});

test("a bonus clawback stays classified by its ledger effect while Console retries the cancellation", async () => {
  const from = new Date().toISOString();
  const customer = await f.pointsCustomer("points-clawback-report-retry@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "100",
    bonus_points_atoms: "10",
  });
  const order = await f.paidOrder(customer, pkg);
  const bonus = (await f.orderDetails(order.id)).data.bonus_lot_id!;
  expect((await f.consume(customer.accountId, bonus, "GRANT", "2")).status).toBe(200);
  const id = crypto.randomUUID();
  const refundPath = `/internal/points-orders/${order.id}/refunds`;
  expect(
    await f.h.adminApi("POST", refundPath, f.token, { id, refund_minor: "100" }),
  ).toMatchObject({
    status: 200,
    data: { state: "READY", bonus_points_atoms: "8" },
  });
  const summary = async (clawed_back_atoms: string, remaining_atoms: string) => {
    expect(
      await f.h.adminApi(
        "GET",
        `/admin/v1/finance/points-summary?from=${encodeURIComponent(from)}`,
        f.admin,
      ),
    ).toMatchObject({
      status: 200,
      data: {
        items: [
          {
            bonus: {
              issued_atoms: "10",
              other_adjusted_atoms: "2",
              clawed_back_atoms,
              remaining_atoms,
            },
          },
        ],
      },
    });
  };
  const cancel = () =>
    f.h.adminApi("PUT", `${refundPath}/${id}`, f.token, {
      action: "CANCEL",
      provider_ref: `checkout:declined-${id}`,
    });
  await summary("8", "0");
  for (const afterCommit of [false, true]) {
    f.h.setGatewayInterceptor(async (url, init, forward) => {
      if (!url.endsWith("/adjustments") || !String(init?.body).includes("restore:points-refund"))
        return forward();
      if (afterCommit) {
        const result = await forward();
        if (!String(init?.body).includes("restore:points-refund-bonus:")) return result;
        expect(result.status).toBe(200);
      }
      return new Response("unavailable", { status: 503 });
    });
    try {
      expect(await cancel()).toMatchObject({ status: 202, data: { state: "RESTORING" } });
      await summary(afterCommit ? "0" : "8", afterCommit ? "8" : "0");
    } finally {
      f.h.setGatewayInterceptor(null);
    }
  }
  expect(await cancel()).toMatchObject({ status: 200, data: { state: "CANCELED" } });
  await summary("0", "8");
});

test.each(["empty", "mismatched"] as const)(
  "a %s Gateway restore receipt keeps the refund pending until the original funds are restored",
  async (receipt) => {
    const customer = await f.pointsCustomer(`points-restore-receipt-${receipt}@example.test`);
    const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "10" });
    const order = await f.paidOrder(customer, pkg);
    const id = crypto.randomUUID();
    const refunds = `/internal/points-orders/${order.id}/refunds`;
    expect(await f.h.adminApi("POST", refunds, f.token, { id, refund_minor: "10" })).toMatchObject({
      status: 200,
      data: { state: "READY" },
    });
    const cancel = () =>
      f.h.adminApi("PUT", `${refunds}/${id}`, f.token, {
        action: "CANCEL",
        provider_ref: `checkout:failed-${order.id}`,
      });
    f.h.setGatewayInterceptor(async (url, init, forward) => {
      if (!url.endsWith("/adjustments") || !String(init?.body).includes("restore:points-refund:"))
        return forward();
      return receipt === "empty"
        ? new Response(null, { status: 200 })
        : Response.json({ funded_atoms: "1", delta_atoms: "1" });
    });
    try {
      expect(await cancel()).toMatchObject({ status: 202, data: { state: "RESTORING" } });
      expect(await f.walletAtoms(customer)).toBe("0");
    } finally {
      f.h.setGatewayInterceptor(null);
    }
    expect(await cancel()).toMatchObject({ status: 200, data: { state: "CANCELED" } });
    expect(await f.walletAtoms(customer)).toBe(points(10n));
    expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  },
);

test("a refund awaiting debit cannot count cash already consumed by a concurrent inference", async () => {
  const from = new Date().toISOString();
  const customer = await f.pointsCustomer("points-refund-and-inference@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "500" });
  const order = await f.paidOrder(customer, pkg);
  const path = `/internal/points-orders/${order.id}/refunds`;
  const debitStarted = Promise.withResolvers<void>();
  const continueDebit = Promise.withResolvers<void>();
  f.h.setGatewayInterceptor(async (url, _init, forward) => {
    if (url.endsWith("/adjustments")) {
      debitStarted.resolve();
      await continueDebit.promise;
    }
    return forward();
  });
  const refund = f.h.adminApi("POST", path, f.token, {
    id: crypto.randomUUID(),
    refund_minor: "500",
  });
  try {
    await Promise.race([
      debitStarted.promise,
      refund.then(() => {
        throw new Error("Refund completed before its debit was held");
      }),
    ]);
    await f.settlePointsInference(customer);
    expect(
      await f.h.adminApi(
        "GET",
        `/admin/v1/finance/points-summary?from=${encodeURIComponent(from)}`,
        f.admin,
      ),
    ).toMatchObject({
      status: 200,
      data: {
        items: [
          { paid_minor: "500", recognized_minor: "500", refunding_minor: "0", deferred_minor: "0" },
        ],
      },
    });
  } finally {
    continueDebit.resolve();
    f.h.setGatewayInterceptor(null);
    await refund;
  }
  expect(await refund).toMatchObject({ status: 200, data: { state: "REJECTED" } });
});

test("a late replay cannot debit a refund already refused by Gateway after the same lot is replenished", async () => {
  const customer = await f.pointsCustomer("points-refund-debit-decision@example.test");
  const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "500" });
  const order = await f.paidOrder(customer, pkg);
  const path = `/internal/points-orders/${order.id}/refunds`;
  const refund = { id: crypto.randomUUID(), refund_minor: "500" };
  const reachedGateway = Promise.withResolvers<void>();
  const allowDebit = Promise.withResolvers<void>();
  const decisionStored = Promise.withResolvers<void>();
  const releaseReply = Promise.withResolvers<void>();
  let firstDebit = true;
  f.h.setGatewayInterceptor(async (url, init, forward) => {
    if (
      firstDebit &&
      url.endsWith("/adjustments") &&
      String(init?.body).includes(`points-refund:${refund.id}`)
    ) {
      firstDebit = false;
      reachedGateway.resolve();
      await allowDebit.promise;
      const result = await forward();
      decisionStored.resolve();
      await releaseReply.promise;
      return result;
    }
    return forward();
  });
  const first = f.h.adminApi("POST", path, f.token, refund);
  try {
    await Promise.race([
      reachedGateway.promise,
      first.then(() => {
        throw new Error("Refund did not reach Gateway");
      }),
    ]);
    await f.settlePointsInference(customer);
    const [charge] = await f.h.gwDb<{ id: string }[]>`
      SELECT id FROM public.billing_charges WHERE billing_account_id = ${customer.accountId}
    `;
    expect(charge?.id).toBeString();
    allowDebit.resolve();
    await Promise.race([
      decisionStored.promise,
      first.then(() => {
        throw new Error("Gateway debit was not observed");
      }),
    ]);
    expect(
      await f.h.gatewayInternalApi("POST", `/internal/v1/charges/${charge!.id}/refunds`, {
        external_ref: `restore-usage:${order.id}`,
        amount_atoms: points(500n),
        reason: "Reverse usage charge",
      }),
    ).toMatchObject({ status: 200 });
    expect(await f.h.adminApi("POST", path, f.token, refund)).toMatchObject({
      status: 200,
      data: { state: "REJECTED" },
    });
    releaseReply.resolve();
    expect(await first).toMatchObject({ status: 200, data: { state: "REJECTED" } });
    expect(await f.walletAtoms(customer)).toBe(points(500n));
    expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  } finally {
    allowDebit.resolve();
    releaseReply.resolve();
    await first;
    f.h.setGatewayInterceptor(null);
  }
});

test.each(["same amount", "different amount"] as const)(
  "parallel initial requests for one refund ID settle consistently with %s",
  async (scenario) => {
    const customer = await f.pointsCustomer(
      `points-initial-refund-${scenario.startsWith("same")}@example.test`,
    );
    const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "100" });
    const order = await f.paidOrder(customer, pkg);
    const entered = Promise.withResolvers<void>();
    const start = Promise.withResolvers<void>();
    f.h.setGatewayInterceptor(async (url, _init, forward) => {
      if (!url.endsWith("/wallet-lots/query")) return forward();
      const response = await forward();
      entered.resolve();
      await start.promise;
      return response;
    });
    const id = crypto.randomUUID();
    const path = `/internal/points-orders/${order.id}/refunds`;
    const request = (refund_minor: string) =>
      f.h.adminApi<{ refund_minor?: string; state?: string; error?: { code: string } }>(
        "POST",
        path,
        f.token,
        { id, refund_minor },
      );
    const first = request("25");
    let second: ReturnType<typeof request> | undefined;
    try {
      await Promise.race([
        entered.promise,
        first.then(() => {
          throw new Error("Refund finished before its wallet quote");
        }),
      ]);
      second = request(scenario === "same amount" ? "25" : "50");
      await waitFor(async () => {
        const [waiting] = await f.h.conDb`
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND wait_event_type = 'Lock' AND query LIKE '%public.point_orders%'
        `;
        return Boolean(waiting);
      });
      start.resolve();
      const outcomes = await Promise.all([first, second]);
      if (scenario === "same amount") {
        for (const outcome of outcomes)
          expect(outcome).toMatchObject({
            status: 200,
            data: { id, state: "READY", refund_minor: "25" },
          });
      } else {
        expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 409]);
        expect(outcomes.find(({ status }) => status === 409)?.data).toMatchObject({
          error: { code: "refund_conflict" },
        });
      }
      const [orderState] = outcomes.filter(({ status }) => status === 200);
      expect(orderState?.data.refund_minor).toBeString();
      expect(await f.walletAtoms(customer)).toBe(
        points(100n - BigInt(orderState!.data.refund_minor!)),
      );
    } finally {
      start.resolve();
      await Promise.allSettled(second ? [first, second] : [first]);
      f.h.setGatewayInterceptor(null);
    }
  },
);
