import { afterAll, beforeAll, expect, test } from "bun:test";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { createPointsFixture, points, type PointsFixture } from "./helpers/points-fixture.ts";

let f: PointsFixture;
const max = 10n ** 38n - 1n;

beforeAll(async () => {
  f = await createPointsFixture({ reconcileIntervalMs: 50 });
});

afterAll(async () => {
  await f?.h.close();
});

function grant(accountId: string, amount: bigint, expiresAt?: string) {
  return f.h.adminApi<{ lot_id: string }>(
    "POST",
    `/admin/v1/finance/billing-accounts/${accountId}/grants`,
    f.admin,
    { amount_atoms: String(amount), external_ref: `capacity:${accountId}`, expires_at: expiresAt },
  );
}

function receipt(order: { id: string; created_at: string }, amount: string) {
  return {
    payment_ref: `checkout:${order.id}`,
    payment_currency: "CNY",
    payment_minor: amount,
    paid_at: order.created_at,
  };
}

test.each([
  { arrival: "refusal", fault: "none" },
  { arrival: "success", fault: "none" },
  { arrival: "refusal", fault: "transport" },
  { arrival: "success", fault: "transport" },
  { arrival: "refusal", fault: "persistence" },
  { arrival: "refusal", fault: "late_commit" },
  { arrival: "refusal", fault: "both_refused" },
] as const)(
  "symptom: an overlapping bonus credit leaves the wrong state with $arrival first and $fault fault",
  async ({ arrival, fault }) => {
    const customer = await f.pointsCustomer(`bonus-credit-${arrival}-${fault}@example.test`);
    const pkg = await f.savePackage({
      payment_currency: "CNY",
      payment_minor: "3",
      bonus_points_atoms: "4",
    });
    const order = await f.placeOrder(customer, pkg.id);
    const funding = await grant(customer.accountId, max - BigInt(points(3n)));
    expect(funding.status).toBe(200);
    const refused = Promise.withResolvers<number>();
    const credited = Promise.withResolvers<number>();
    const sendRefusal = Promise.withResolvers<void>();
    const sendCredit = Promise.withResolvers<void>();
    const delayedCredit = Promise.withResolvers<() => Promise<Response>>();
    const missingReceipt = Promise.withResolvers<number>();
    let bonusRequests = 0;
    let receiptRequests = 0;
    let failReceiptWrite = false;
    f.h.setGatewayInterceptor(async (url, init, forward) => {
      if (
        url.endsWith("/credits/receipt") &&
        String(init?.body).includes(`points-bonus:${order.id}`)
      ) {
        receiptRequests++;
        const response = await forward();
        if (receiptRequests === 1) missingReceipt.resolve(response.status);
        return response;
      }
      if (!url.endsWith("/credits") || !String(init?.body).includes(`points-bonus:${order.id}`))
        return forward();
      const attempt = ++bonusRequests;
      if (attempt === 2 && fault === "late_commit") {
        delayedCredit.resolve(forward);
        return new Response("lost bonus credit reply", { status: 503 });
      }
      const response = await forward();
      if (attempt > 2) return response;
      const signal = attempt === 1 ? refused : credited;
      signal.resolve(response.status);
      await (attempt === 1 ? sendRefusal.promise : sendCredit.promise);
      return fault === "transport" && attempt === 2
        ? new Response("lost bonus credit reply", { status: 503 })
        : response;
    });
    const first = f.pay(order.id, receipt(order, "3"));
    let second: ReturnType<typeof f.pay> | undefined;
    try {
      expect(await Promise.race([refused.promise, first.then(() => null)])).toBe(409);
      const makeRoom = async () => {
        expect(
          (await f.consume(customer.accountId, funding.data.lot_id, "GRANT", "4")).status,
        ).toBe(200);
      };
      if (fault !== "late_commit" && fault !== "both_refused") await makeRoom();
      second = f.pay(order.id, receipt(order, "3"));
      if (fault === "late_commit") {
        expect(await Promise.race([delayedCredit.promise, second.then(() => null)])).toBeFunction();
        expect(await second).toMatchObject({ status: 202, data: { state: "PAID" } });
      } else {
        expect(await Promise.race([credited.promise, second.then(() => null)])).toBe(
          fault === "both_refused" ? 409 : 200,
        );
      }
      expect(await f.walletAtoms(customer)).toBe(String(max));
      if (arrival === "refusal") {
        sendRefusal.resolve();
        expect(await first).toMatchObject({ status: 200, data: { bonus_credited: false } });
        if (fault === "persistence") {
          await f.h.conDb.unsafe(`
            CREATE FUNCTION refuse_bonus_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'bonus receipt write failed'; END $$;
            CREATE TRIGGER refuse_bonus_receipt BEFORE UPDATE OF bonus_lot_id ON public.point_orders
            FOR EACH ROW WHEN (NEW.bonus_lot_id IS NOT NULL) EXECUTE FUNCTION refuse_bonus_receipt();
          `);
          failReceiptWrite = true;
        }
        sendCredit.resolve();
        if (fault !== "late_commit") {
          expect(await second).toMatchObject({ status: 200, data: { state: "CREDITED" } });
        }
        if (failReceiptWrite) {
          await f.h.conDb`DROP TRIGGER refuse_bonus_receipt ON public.point_orders`;
          await f.h.conDb`DROP FUNCTION refuse_bonus_receipt()`;
          failReceiptWrite = false;
        }
      } else {
        sendCredit.resolve();
        if (fault !== "none") {
          expect(await second).toMatchObject({ status: 202, data: { state: "PAID" } });
        } else {
          expect(await second).toMatchObject({ status: 200, data: { bonus_credited: true } });
        }
        sendRefusal.resolve();
      }
      await Promise.all([first, second]);
      const path = `/internal/points-orders/${order.id}/refunds`;
      const refundId = crypto.randomUUID();
      const refund = { id: refundId, refund_minor: "1" };
      if (fault === "both_refused") {
        expect(await f.pay(order.id, receipt(order, "3"))).toMatchObject({
          status: 200,
          data: { bonus_credited: false, bonus_credit_error: "wallet_balance_limit_exceeded" },
        });
        expect(receiptRequests).toBe(0);
        expect(await f.walletAtoms(customer)).toBe(String(max));
        return;
      }
      if (fault !== "none") {
        expect(await f.h.adminApi("POST", path, f.token, refund)).toMatchObject({
          status: 409,
          data: { error: { code: "bonus_credit_pending" } },
        });
        await f.h.conDb`UPDATE public.point_orders SET next_credit_attempt_at = now()
          WHERE id = ${order.id}`;
        if (fault === "late_commit") {
          expect(
            await Promise.race([missingReceipt.promise, Bun.sleep(2_000).then(() => null)]),
          ).toBe(404);
          expect((await f.orderDetails(order.id)).data.bonus_lot_id).toBeNull();
          await makeRoom();
          expect(await f.pay(order.id, receipt(order, "3"))).toMatchObject({
            status: 200,
            data: { state: "CREDITED", bonus_credited: false },
          });
          expect(await f.walletAtoms(customer)).toBe(String(max - 4n));
          expect((await (await delayedCredit.promise)()).status).toBe(200);
          await f.h
            .conDb`UPDATE public.point_orders SET next_credit_attempt_at = now() WHERE id = ${order.id}`;
        }
        await waitFor(async () => receiptRequests > 0, 2_000);
        await waitFor(async () => Boolean((await f.orderDetails(order.id)).data.bonus_lot_id));
      }
      expect(await f.orderDetails(order.id)).toMatchObject({
        status: 200,
        data: { state: "CREDITED", bonus_credited: true, bonus_credit_error: null },
      });
      expect(await f.h.adminApi("POST", path, f.token, refund)).toMatchObject({
        status: 200,
        data: { state: "READY", points_atoms: points(1n), bonus_points_atoms: "2" },
      });
      expect(
        await f.h.adminApi("PUT", `${path}/${refundId}`, f.token, {
          action: "CANCEL",
          provider_ref: `checkout:cancel-${refundId}`,
        }),
      ).toMatchObject({ status: 200, data: { state: "CANCELED" } });
      expect(await f.walletAtoms(customer)).toBe(String(max));
      expect(bonusRequests).toBe(2);
      expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
    } finally {
      sendRefusal.resolve();
      sendCredit.resolve();
      await Promise.allSettled([first, second]);
      if (failReceiptWrite) {
        await f.h.conDb`DROP TRIGGER refuse_bonus_receipt ON public.point_orders`;
        await f.h.conDb`DROP FUNCTION refuse_bonus_receipt()`;
      }
      f.h.setGatewayInterceptor(null);
    }
  },
);

test.each(["live", "expired"] as const)(
  "symptom: credit at the balance cap miscounts %s grants before the next sweep",
  async (state) => {
    const customer = await f.pointsCustomer(`capacity-${state}@example.test`);
    const funding = await grant(
      customer.accountId,
      max,
      new Date(Date.now() + 86_400_000).toISOString(),
    );
    expect(funding.status).toBe(200);
    expect(await f.walletAtoms(customer)).toBe(String(max));
    const pkg = await f.savePackage({ payment_currency: "CNY", payment_minor: "1" });
    const order = await f.placeOrder(customer, pkg.id);
    if (state === "expired") {
      await f.h
        .gwDb`UPDATE public.wallet_lots SET expires_at = clock_timestamp() - interval '1 second'
        WHERE id = ${funding.data.lot_id}`;
    }
    const payment = await f.pay(order.id, receipt(order, "1"));
    if (state === "live") {
      expect(payment).toMatchObject({
        status: 202,
        data: { state: "PAYMENT_REVIEW", credit_hold_reason: "wallet_balance_limit_exceeded" },
      });
      expect(await f.walletAtoms(customer)).toBe(String(max));
    } else {
      expect(payment).toMatchObject({ status: 200, data: { state: "CREDITED" } });
      expect(await f.walletAtoms(customer)).toBe(points(1n));
      const [lot] = await f.h
        .gwDb`SELECT available_atoms::text, expired_atoms::text FROM public.wallet_lots WHERE id = ${funding.data.lot_id}`;
      expect(lot).toEqual({ available_atoms: "0", expired_atoms: String(max) });
    }
    expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  },
);

test("symptom: a late capacity rejection overwrites the confirmed bonus reference conflict", async () => {
  const customer = await f.pointsCustomer("bonus-credit-concurrent-conflict@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "3",
    bonus_points_atoms: "4",
  });
  const order = await f.placeOrder(customer, pkg.id);
  const funding = await grant(customer.accountId, max - BigInt(points(3n)));
  expect(funding.status).toBe(200);
  expect(await f.pay(order.id, receipt(order, "3"))).toMatchObject({
    status: 200,
    data: { bonus_credit_error: "wallet_balance_limit_exceeded" },
  });

  const refused = Promise.withResolvers<number>();
  const sendRefusal = Promise.withResolvers<void>();
  let held = false;
  f.h.setGatewayInterceptor(async (url, init, forward) => {
    if (
      held ||
      !url.endsWith("/credits") ||
      !String(init?.body).includes(`points-bonus:${order.id}`)
    ) {
      return forward();
    }
    held = true;
    const response = await forward();
    refused.resolve(response.status);
    await sendRefusal.promise;
    return response;
  });
  const retry = () =>
    f.h.adminApi("POST", `/admin/v1/finance/point-orders/${order.id}/credit-retry`, f.admin);
  const first = retry();
  try {
    expect(await Promise.race([refused.promise, first.then(() => null)])).toBe(409);
    expect((await f.consume(customer.accountId, funding.data.lot_id, "GRANT", "5")).status).toBe(
      200,
    );
    expect(
      await f.h.gatewayInternalApi("POST", `/internal/v1/wallets/${customer.accountId}/credits`, {
        currency: "POINTS",
        external_ref: `points-bonus:${order.id}`,
        amount_atoms: "1",
        kind: "GRANT",
      }),
    ).toMatchObject({ status: 200 });
    const conflict = { status: 409, data: { error: { code: "credit_reference_conflict" } } };
    expect(await retry()).toMatchObject(conflict);
    sendRefusal.resolve();
    expect(await first).toMatchObject(conflict);
    expect(
      await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
        id: crypto.randomUUID(),
        refund_minor: "1",
      }),
    ).toMatchObject({ status: 200, data: { state: "READY", bonus_points_atoms: "0" } });
    expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  } finally {
    sendRefusal.resolve();
    await first;
    f.h.setGatewayInterceptor(null);
  }
});

test("symptom: a late cash receipt reopens a confirmed bonus reference conflict", async () => {
  const customer = await f.pointsCustomer("bonus-credit-late-cash@example.test");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "3",
    bonus_points_atoms: "4",
  });
  const order = await f.placeOrder(customer, pkg.id);
  expect((await grant(customer.accountId, 1n)).status).toBe(200);
  expect(
    await f.h.gatewayInternalApi("POST", `/internal/v1/wallets/${customer.accountId}/credits`, {
      currency: "POINTS",
      external_ref: `points-bonus:${order.id}`,
      amount_atoms: "1",
      kind: "GRANT",
    }),
  ).toMatchObject({ status: 200 });

  const cashIssued = Promise.withResolvers<number>();
  const sendCash = Promise.withResolvers<void>();
  let cashRequests = 0;
  let bonusRequests = 0;
  f.h.setGatewayInterceptor(async (url, init, forward) => {
    if (!url.endsWith("/credits")) return forward();
    const body = String(init?.body);
    if (body.includes(`points-bonus:${order.id}`) && ++bonusRequests > 1) {
      return new Response("unexpected retry", { status: 503 });
    }
    const response = await forward();
    if (body.includes(`points-order:${order.id}`) && ++cashRequests === 1) {
      cashIssued.resolve(response.status);
      await sendCash.promise;
    }
    return response;
  });
  const first = f.pay(order.id, receipt(order, "3"));
  try {
    expect(await Promise.race([cashIssued.promise, first.then(() => null)])).toBe(200);
    const conflict = { status: 200, data: { bonus_credit_error: "credit_reference_conflict" } };
    expect(await f.pay(order.id, receipt(order, "3"))).toMatchObject(conflict);
    sendCash.resolve();
    expect(await first).toMatchObject(conflict);
    expect(bonusRequests).toBe(1);
    expect(
      await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
        id: crypto.randomUUID(),
        refund_minor: "1",
      }),
    ).toMatchObject({ status: 200, data: { state: "READY", bonus_points_atoms: "0" } });
    expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
  } finally {
    sendCash.resolve();
    await Promise.allSettled([first]);
    f.h.setGatewayInterceptor(null);
  }
});
