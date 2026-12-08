import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createPointsFixture,
  points,
  type PointOrderView,
  type PointsFixture,
} from "./helpers/points-fixture.ts";

let f: PointsFixture;
let yuan: { id: string; payment_currency: string; payment_minor: string };

beforeAll(async () => {
  f = await createPointsFixture();
  yuan = await f.savePackage({ payment_currency: "CNY", payment_minor: "2000" });
});

afterAll(async () => {
  await f?.h.close();
});

type ReadyRefund = {
  id: string;
  order_id: string;
  channel: string;
  payment_ref: string;
  payment_currency: string;
  payment_minor_digits: number;
  payment_minor: string;
  paid_at: string;
  refund_minor: string;
  created_at: string;
};

type StatementEntry = {
  kind: string;
  source: string;
  channel: string;
  reference: string;
  order_id: string;
  payment_ref: string;
  currency: string;
  minor_digits: number | null;
  amount_minor: string;
  occurred_at: string;
};

const readyRefunds = (query = "") =>
  f.h.adminApi<{ items: ReadyRefund[] }>("GET", `/internal/points-refunds/ready${query}`, f.token);

const statement = (query: Record<string, string>) =>
  f.h.adminApi<{ items: StatementEntry[] }>(
    "GET",
    `/internal/points-statement?${new URLSearchParams(query)}`,
    f.token,
  );

async function paidThrough(channel: string, email: string) {
  const customer = await f.pointsCustomer(email);
  const order = await f.placeOrder(customer, yuan.id);
  const paid = await f.pay(order.id, {
    payment_ref: `${channel}:${order.id}`,
    payment_currency: "CNY",
    payment_minor: "2000",
    paid_at: order.created_at,
  });
  expect(paid).toMatchObject({ status: 200, data: { state: "CREDITED" } });
  return { customer, order };
}

async function readyRefund(orderId: string, refundMinor: string) {
  const refund = { id: crypto.randomUUID(), refund_minor: refundMinor };
  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${orderId}/refunds`, f.token, refund),
  ).toMatchObject({ status: 200, data: { state: "READY" } });
  return refund;
}

function resolveRefund(orderId: string, refundId: string, body: Record<string, string>) {
  return f.h.adminApi<{ state: string }>(
    "PUT",
    `/internal/points-orders/${orderId}/refunds/${refundId}`,
    f.token,
    body,
  );
}

test.each([1, 4])(
  "payment rights and sales use the accepted capture time with %d minutes of clock skew",
  async (minutes) => {
    const customer = await f.pointsCustomer(`reported-points-time-${minutes}@points.test`);
    const pkg = await f.savePackage({
      payment_currency: "CNY",
      payment_minor: "481",
      bonus_points_atoms: points(3n),
      bonus_valid_days: 3,
    });
    const order = await f.placeOrder(customer, pkg.id);
    const captured = Date.parse(order.created_at) + minutes * 60_000;
    const asUtc = (time: number) => new Date(time).toISOString();
    const paid_at = asUtc(captured);
    expect(
      await f.pay(order.id, {
        payment_ref: `clock-rights:${order.id}`,
        payment_currency: "CNY",
        payment_minor: "481",
        paid_at,
      }),
    ).toMatchObject({
      status: 200,
      data: {
        state: "CREDITED",
        paid_at,
        refund_deadline: asUtc(captured + 7 * 86_400_000),
        bonus_expires_at: asUtc(captured + 3 * 86_400_000),
      },
    });
    const wallet = await f.h.gateway.ledger.getWalletWithLots(customer.accountId, "POINTS");
    expect(wallet).toMatchObject({
      lots: expect.arrayContaining([
        expect.objectContaining({ kind: "GRANT", expires_at: asUtc(captured + 3 * 86_400_000) }),
      ]),
    });
    const query = new URLSearchParams({ from: paid_at, to: asUtc(captured + 1) });
    expect(
      await f.h.adminApi("GET", `/admin/v1/finance/points-summary?${query}`, f.admin),
    ).toMatchObject({
      status: 200,
      data: {
        items: [
          expect.objectContaining({ payment_currency: "CNY", order_count: 1, paid_minor: "481" }),
        ],
      },
    });
    const refund = await readyRefund(order.id, "1");
    expect(await readyRefunds("?channel=clock-rights")).toMatchObject({
      status: 200,
      data: {
        items: expect.arrayContaining([expect.objectContaining({ id: refund.id, paid_at })]),
      },
    });
  },
);

test.each(["settlement", "refund"] as const)(
  "a channel %s cannot precede the original payment timestamp even with accepted clock skew",
  async (operation) => {
    const customer = await f.pointsCustomer(`points-chronology-${operation}@example.test`);
    const order = await f.placeOrder(customer, yuan.id);
    const reported = new Date(Date.now() + 60_000).toISOString();
    expect(
      await f.pay(order.id, {
        payment_ref: `clock:${order.id}`,
        payment_currency: "CNY",
        payment_minor: "2000",
        paid_at: reported,
      }),
    ).toMatchObject({ status: 200, data: { state: "CREDITED" } });
    if (operation === "settlement") {
      const settle = (settled_at: string) =>
        f.h.adminApi("PUT", `/internal/points-orders/${order.id}/settlement`, f.token, {
          reference: `settle:${order.id}`,
          currency: "CNY",
          net_minor: "1990",
          fee_minor: "10",
          settled_at,
        });
      expect(await settle(new Date().toISOString())).toMatchObject({
        status: 409,
        data: { error: { code: "invalid_settlement_time" } },
      });
      expect((await settle(reported)).status).toBe(200);
    } else {
      const refund = await readyRefund(order.id, "100");
      const confirm = (refunded_at: string) =>
        resolveRefund(order.id, refund.id, {
          action: "REFUND",
          provider_ref: `clock:${refund.id}`,
          payment_currency: "CNY",
          refund_minor: refund.refund_minor,
          refunded_at,
        });
      expect(await confirm(new Date().toISOString())).toMatchObject({
        status: 409,
        data: { error: { code: "refund_receipt_mismatch" } },
      });
      expect(await confirm(reported)).toMatchObject({ status: 200, data: { state: "REFUNDED" } });
    }
  },
);

describe("ready refund queue", () => {
  test.each(["REFUND", "CANCEL"])(
    "lists a READY refund under its payment channel until %s is recorded",
    async (action) => {
      const channel = `queue-${action.toLowerCase()}`;
      const { order } = await paidThrough(channel, `${channel}@points.test`);
      const refund = await readyRefund(order.id, "300");
      const details = await f.orderDetails(order.id);

      const listed = await readyRefunds(`?channel=${channel}`);
      expect(listed.status).toBe(200);
      expect(listed.data.items).toHaveLength(1);
      expect(listed.data.items[0]).toMatchObject({
        id: refund.id,
        order_id: order.id,
        channel,
        payment_ref: `${channel}:${order.id}`,
        payment_currency: "CNY",
        payment_minor_digits: 2,
        payment_minor: "2000",
        refund_minor: "300",
      });
      expect(Date.parse(listed.data.items[0]!.paid_at)).toBe(Date.parse(details.data.paid_at!));
      expect((await readyRefunds()).data.items.map(({ id }) => id)).toContain(refund.id);
      expect(
        (await readyRefunds("?channel=another-channel")).data.items.map(({ id }) => id),
      ).not.toContain(refund.id);

      const outcome =
        action === "REFUND"
          ? {
              action,
              provider_ref: `${channel}:refund-${refund.id}`,
              payment_currency: "CNY",
              refund_minor: "300",
              refunded_at: new Date().toISOString(),
            }
          : { action, provider_ref: `${channel}:failed-${refund.id}` };
      const resolved = await resolveRefund(order.id, refund.id, outcome);
      expect([200, 202]).toContain(resolved.status);
      expect((await readyRefunds(`?channel=${channel}`)).data.items).toEqual([]);
    },
  );
});

test("the statement lists recorded payments and refunds of one channel by reported time", async () => {
  const channel = "stmt-pay";
  const from = new Date(Date.now() - 1000).toISOString();
  const { order: credited } = await paidThrough(channel, "statement-a@points.test");
  const refund = await readyRefund(credited.id, "500");
  const refundedAt = new Date().toISOString();
  expect(
    await resolveRefund(credited.id, refund.id, {
      action: "REFUND",
      provider_ref: `${channel}:refund-a`,
      payment_currency: "CNY",
      refund_minor: "500",
      refunded_at: refundedAt,
    }),
  ).toMatchObject({ status: 200, data: { state: "REFUNDED" } });
  const failed = await readyRefund(credited.id, "200");
  const canceled = await resolveRefund(credited.id, failed.id, {
    action: "CANCEL",
    provider_ref: `${channel}:failed-a`,
  });
  expect([200, 202]).toContain(canceled.status);

  const mismatchCustomer = await f.pointsCustomer("statement-b@points.test");
  const mismatched = await f.placeOrder(mismatchCustomer, yuan.id);
  expect(
    await f.pay(mismatched.id, {
      payment_ref: `${channel}:b`,
      payment_currency: "CNY",
      payment_minor: "1999",
      paid_at: mismatched.created_at,
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "payment_amount_mismatch" } } });
  const returnedAt = new Date(Date.now() + 1000).toISOString();
  expect(
    await f.h.adminApi(
      "PUT",
      `/internal/points-orders/${mismatched.id}/uncredited-refund`,
      f.token,
      {
        payment_ref: `${channel}:b`,
        provider_ref: `${channel}:return-b`,
        payment_currency: "CNY",
        refund_minor: "1999",
        refunded_at: returnedAt,
      },
    ),
  ).toMatchObject({ status: 200 });
  const { order: elsewhere } = await paidThrough("other-pay", "statement-c@points.test");
  const to = new Date(Date.now() + 60_000).toISOString();

  const listed = await statement({ channel, from, to });
  expect(listed.status).toBe(200);
  const times = listed.data.items.map(({ occurred_at }) => Date.parse(occurred_at));
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(listed.data.items).toHaveLength(4);
  const entry = (reference: string) =>
    listed.data.items.find((item) => item.reference === reference);
  expect(entry(`${channel}:${credited.id}`)).toMatchObject({
    kind: "PAYMENT",
    source: "ORDER_PAYMENT",
    channel,
    order_id: credited.id,
    payment_ref: `${channel}:${credited.id}`,
    currency: "CNY",
    minor_digits: 2,
    amount_minor: "2000",
    occurred_at: new Date(credited.created_at).toISOString(),
  });
  expect(entry(`${channel}:b`)).toMatchObject({
    kind: "PAYMENT",
    source: "EXCEPTION_PAYMENT",
    order_id: mismatched.id,
    currency: "CNY",
    minor_digits: 2,
    amount_minor: "1999",
    occurred_at: new Date(mismatched.created_at).toISOString(),
  });
  expect(entry(`${channel}:refund-a`)).toMatchObject({
    kind: "REFUND",
    source: "POINTS_REFUND",
    order_id: credited.id,
    payment_ref: `${channel}:${credited.id}`,
    amount_minor: "500",
    occurred_at: refundedAt,
  });
  expect(entry(`${channel}:return-b`)).toMatchObject({
    kind: "REFUND",
    source: "UNCREDITED_REFUND",
    order_id: mismatched.id,
    payment_ref: `${channel}:b`,
    amount_minor: "1999",
    occurred_at: returnedAt,
  });

  const bounded = await statement({ channel, from: credited.created_at, to: returnedAt });
  expect(bounded.data.items.map(({ reference }) => reference).sort()).toEqual(
    [`${channel}:${credited.id}`, `${channel}:b`, `${channel}:refund-a`].sort(),
  );

  const everyChannel = await statement({ from, to });
  const references = everyChannel.data.items.map(({ reference }) => reference);
  expect(references).toContain(`other-pay:${elsewhere.id}`);
  expect(references).toContain(`${channel}:return-b`);
});

test.each([
  ["an empty window", { from: "2026-12-01T00:00:00Z", to: "2026-12-01T00:00:00Z" }],
  ["a reversed window", { from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" }],
  ["a window over 31 days", { from: "2026-11-01T00:00:00Z", to: "2026-12-02T00:00:00.001Z" }],
  ["a missing start", { to: "2026-12-01T00:00:00Z" }],
  [
    "an uppercase channel",
    { channel: "WeChat", from: "2026-11-01T00:00:00Z", to: "2026-11-02T00:00:00Z" },
  ],
])("the statement rejects %s", async (_name, query) => {
  expect(await statement(query as Record<string, string>)).toMatchObject({
    status: 400,
    data: { error: { code: "validation_error" } },
  });
});

test("the statement accepts a window of exactly 31 days", async () => {
  expect(
    await statement({ from: "2026-11-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }),
  ).toMatchObject({ status: 200, data: { items: [] } });
});

test.each([
  "/internal/points-refunds/ready",
  "/internal/points-statement?from=2026-11-01T00:00:00Z&to=2026-11-02T00:00:00Z",
])("%s requires the payment service token", async (path) => {
  for (const token of [undefined, "x".repeat(40), f.admin]) {
    expect(await f.h.adminApi("GET", path, token)).toMatchObject({
      status: 401,
      data: { error: { code: "unauthorized" } },
    });
  }
  expect((await f.h.adminApi("GET", path, f.token)).status).toBe(200);
});

describe("payment references carry a channel", () => {
  test.each([
    ["no channel", "4200001234"],
    ["an uppercase channel", "WeChat:4200001234"],
    ["an empty transaction", "wechat:"],
    ["whitespace in the transaction", "wechat:4200 001234"],
    ["a channel over 32 characters", `${"c".repeat(33)}:4200001234`],
  ])("rejects %s without recording the payment", async (_name, paymentRef) => {
    const customer = await f.pointsCustomer(`${crypto.randomUUID()}@points.test`);
    const order = await f.placeOrder(customer, yuan.id);
    const payment = {
      payment_currency: "CNY",
      payment_minor: "2000",
      paid_at: order.created_at,
    };
    expect(await f.pay(order.id, { ...payment, payment_ref: paymentRef })).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
    expect(await f.orderDetails(order.id)).toMatchObject({
      status: 200,
      data: { state: "PENDING", payment_exceptions: [] },
    });
    expect(
      await f.pay(order.id, { ...payment, payment_ref: `wechat_pay-2:${order.id}` }),
    ).toMatchObject({ status: 200, data: { state: "CREDITED" } });
  });

  test("rejects a refund receipt without a channel and accepts the namespaced receipt", async () => {
    const { order } = await paidThrough("receipt-pay", "receipt-channel@points.test");
    const refund = await readyRefund(order.id, "100");
    const outcome = {
      action: "REFUND",
      payment_currency: "CNY",
      refund_minor: "100",
      refunded_at: new Date().toISOString(),
    };
    expect(
      await resolveRefund(order.id, refund.id, { ...outcome, provider_ref: "refund-100" }),
    ).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
    expect(
      await resolveRefund(order.id, refund.id, { ...outcome, provider_ref: "receipt-pay:r-100" }),
    ).toMatchObject({ status: 200, data: { state: "REFUNDED" } });
  });
});

describe("payment currencies from the catalog", () => {
  test.each([
    { mutation: "update", currency: "XZA", originalDigits: 0 },
    { mutation: "delete", currency: "XZB", originalDigits: 3 },
    { mutation: "add", currency: "XZC", originalDigits: null },
  ])(
    "retained payments and refunds keep their captured precision after a catalog $mutation",
    async ({ mutation, currency, originalDigits }) => {
      const catalog = "/admin/v1/currencies";
      if (originalDigits !== null) {
        expect(
          (
            await f.h.adminApi("POST", catalog, f.admin, {
              code: currency,
              name: currency,
              minor_digits: originalDigits,
            })
          ).status,
        ).toBe(201);
      }
      const customer = await f.pointsCustomer(`exception-${currency.toLowerCase()}@points.test`);
      const order = await f.placeOrder(customer, yuan.id);
      const channel = `precision-${mutation}`;
      const payment_ref = `${channel}:purchase-${order.id}`;
      expect(
        await f.pay(order.id, {
          payment_ref,
          payment_currency: currency,
          payment_minor: "135",
          paid_at: order.created_at,
        }),
      ).toMatchObject({
        status: 409,
        data: { error: { code: "payment_amount_mismatch" } },
      });
      const report = () =>
        statement({
          channel,
          from: order.created_at,
          to: new Date(Date.now() + 60_000).toISOString(),
        });
      const payment = {
        kind: "PAYMENT",
        currency,
        minor_digits: originalDigits,
        amount_minor: "135",
      };
      expect(await report()).toMatchObject({ status: 200, data: { items: [payment] } });
      const changed =
        mutation === "delete"
          ? await f.h.adminApi("DELETE", `${catalog}/${currency}`, f.admin)
          : mutation === "add"
            ? await f.h.adminApi("POST", catalog, f.admin, {
                code: currency,
                name: currency,
                minor_digits: 2,
              })
            : await f.h.adminApi("PUT", `${catalog}/${currency}`, f.admin, {
                name: currency,
                minor_digits: 2,
              });
      expect(changed.status).toBe(mutation === "add" ? 201 : mutation === "delete" ? 204 : 200);
      expect(
        await f.h.adminApi(
          "PUT",
          `/internal/points-orders/${order.id}/uncredited-refund`,
          f.token,
          {
            payment_ref,
            provider_ref: `${channel}:refund-${order.id}`,
            payment_currency: currency,
            refund_minor: "135",
            refunded_at: new Date().toISOString(),
          },
        ),
      ).toMatchObject({ status: 200 });
      expect(await report()).toMatchObject({
        status: 200,
        data: { items: [payment, { ...payment, kind: "REFUND" }] },
      });
      expect(await f.orderDetails(order.id)).toMatchObject({
        status: 200,
        data: { payment_exceptions: [{ payment_ref, minor_digits: originalDigits }] },
      });
    },
  );

  test("a currency without a minor unit quotes and credits whole units", async () => {
    expect(
      await f.h.adminApi("POST", "/admin/v1/currencies", f.admin, {
        code: "JPY",
        name: "日元",
        minor_digits: 0,
      }),
    ).toMatchObject({ status: 201 });
    expect(
      await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
        id: crypto.randomUUID(),
        base_currency: "JPY",
        points_numerator: "7",
        points_denominator: "10",
      }),
    ).toMatchObject({ status: 201 });
    const pkg = await f.savePackage({
      payment_currency: "JPY",
      payment_minor: "1000",
    });
    const offers = await f.h.adminApi<{ items: { id: string }[] }>(
      "GET",
      "/admin/v1/finance/point-packages",
      f.admin,
    );
    expect(offers.data.items.find(({ id }) => id === pkg.id)).toMatchObject({
      payment_currency: "JPY",
      payment_minor_digits: 0,
      points_atoms: points(700n),
    });

    const customer = await f.pointsCustomer("yen-buyer@points.test");
    const before = BigInt(await f.walletAtoms(customer));
    const order = await f.placeOrder(customer, pkg.id);
    expect(order).toMatchObject({ payment_minor_digits: 0, points_atoms: points(700n) });
    expect(
      await f.pay(order.id, {
        payment_ref: `yen-pay:${order.id}`,
        payment_currency: "JPY",
        payment_minor: "1000",
        paid_at: order.created_at,
      }),
    ).toMatchObject({ status: 200, data: { state: "CREDITED" } });
    expect(BigInt(await f.walletAtoms(customer)) - before).toBe(700n * 10n ** 18n);
  });

  test("a currency used by a points package keeps its catalog entry and minor digits", async () => {
    const currencies = "/admin/v1/currencies";
    expect(
      await f.h.adminApi("POST", currencies, f.admin, {
        code: "THB",
        name: "泰铢",
        minor_digits: 2,
      }),
    ).toMatchObject({ status: 201 });
    await f.savePackage({ payment_currency: "THB", payment_minor: "10000" });

    expect(await f.h.adminApi("DELETE", `${currencies}/THB`, f.admin)).toMatchObject({
      status: 409,
      data: { error: { code: "currency_in_use" } },
    });
    expect(
      await f.h.adminApi("PUT", `${currencies}/THB`, f.admin, { name: "泰铢", minor_digits: 0 }),
    ).toMatchObject({ status: 409, data: { error: { code: "currency_in_use" } } });
    expect(
      await f.h.adminApi("PUT", `${currencies}/THB`, f.admin, {
        name: "Thai baht",
        minor_digits: 2,
      }),
    ).toMatchObject({ status: 200, data: { code: "THB", name: "Thai baht", minor_digits: 2 } });
  });

  test("anchors, packages and settlements refuse a currency missing from the catalog", async () => {
    const missing = { status: 404, data: { error: { code: "currency_not_found" } } };
    expect(
      await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
        id: crypto.randomUUID(),
        base_currency: "HKD",
        points_numerator: "13",
        points_denominator: "1",
      }),
    ).toMatchObject(missing);
    expect(
      await f.h.adminApi("PUT", "/admin/v1/finance/point-packages", f.admin, {
        id: crypto.randomUUID(),
        name: "港币积分包",
        payment_currency: "HKD",
        amount_mode: "FIXED",
        payment_minor: "1000",
        bonus_points_atoms: "0",
        bonus_valid_days: null,
        enabled: true,
      }),
    ).toMatchObject(missing);

    const { order } = await paidThrough("settle-pay", "settlement-currency@points.test");
    const settlement = {
      reference: "settle-pay:batch-1",
      net_minor: "1988",
      fee_minor: "12",
      settled_at: new Date().toISOString(),
    };
    const settle = (currency: string) =>
      f.h.adminApi<PointOrderView & { settlement: Record<string, unknown> }>(
        "PUT",
        `/internal/points-orders/${order.id}/settlement`,
        f.token,
        { ...settlement, currency },
      );
    expect(await settle("HKD")).toMatchObject(missing);
    expect(await settle("CNY")).toMatchObject({
      status: 200,
      data: { settlement: { ...settlement, currency: "CNY", minor_digits: 2 } },
    });
  });
});
