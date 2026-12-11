import { afterAll, beforeAll, expect, test } from "bun:test";
import { createPointsFixture, type PointsFixture } from "./helpers/points-fixture.ts";

let f: PointsFixture;

beforeAll(async () => {
  f = await createPointsFixture();
});

afterAll(async () => {
  await f?.h.close();
});

function orderRefunds(orderId: string, currency: string, fixture = f) {
  const path = `/internal/points-orders/${orderId}/refunds`;
  return {
    begin: (id: string, refund_minor: string) =>
      fixture.h.adminApi("POST", path, fixture.token, { id, refund_minor }),
    finish: (id: string, refund_minor: string) =>
      fixture.h.adminApi("PUT", `${path}/${id}`, fixture.token, {
        action: "REFUND",
        provider_ref: `refund:${id}`,
        payment_currency: currency,
        refund_minor,
        refunded_at: new Date().toISOString(),
      }),
    cancel: (id: string) =>
      fixture.h.adminApi("PUT", `${path}/${id}`, fixture.token, {
        action: "CANCEL",
        provider_ref: `cancel:${id}`,
      }),
  };
}

test.each([
  { name: "single", pieces: [["2", "3"]] },
  {
    name: "split",
    pieces: [
      ["1", "2"],
      ["1", "1"],
    ],
  },
] as const)(
  "a $name refund of two thirds of the payment claws back exactly three gift atoms",
  async ({ name, pieces }) => {
    const customer = await f.pointsCustomer(`points-rounding-${name}@example.test`);
    const order = await f.paidOrder(
      customer,
      await f.savePackage({
        payment_currency: "CNY",
        payment_minor: "3",
        bonus_points_atoms: "4",
      }),
    );
    const refunds = orderRefunds(order.id, "CNY");
    for (const [minor, bonus] of pieces) {
      const id = crypto.randomUUID();
      expect(await refunds.begin(id, minor)).toMatchObject({
        status: 200,
        data: { state: "READY", bonus_points_atoms: bonus },
      });
      expect(await refunds.finish(id, minor)).toMatchObject({
        status: 200,
        data: { state: "REFUNDED" },
      });
    }
    expect(await f.walletAtoms(customer)).toBe("1000000000000000001");
    expect(await f.orderDetails(order.id)).toMatchObject({
      data: { refunded_minor: "2", refundable_minor: "1" },
    });
  },
);

test("rounding up the first refund does not strand cash backed by a single paid atom", async () => {
  const currency = "XRA";
  expect(
    await f.h.adminApi("POST", "/admin/v1/currencies", f.admin, {
      code: currency,
      name: "Refund rounding fixture",
      minor_digits: 0,
    }),
  ).toMatchObject({ status: 201 });
  expect(
    await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
      id: crypto.randomUUID(),
      base_currency: currency,
      points_numerator: "1",
      points_denominator: "3000000000000000000",
    }),
  ).toMatchObject({ status: 201 });
  const customer = await f.pointsCustomer("points-rounding-tiny@example.test");
  const order = await f.paidOrder(
    customer,
    await f.savePackage({
      payment_currency: currency,
      payment_minor: "3",
      bonus_points_atoms: "1",
    }),
  );
  expect(order.points_atoms).toBe("1");
  const refunds = orderRefunds(order.id, currency);
  const first = crypto.randomUUID();
  expect(await refunds.begin(first, "1")).toMatchObject({
    status: 200,
    data: { state: "READY", points_atoms: "1", bonus_points_atoms: "1" },
  });
  expect(await refunds.finish(first, "1")).toMatchObject({
    status: 200,
    data: { state: "REFUNDED" },
  });
  expect(await f.walletAtoms(customer)).toBe("0");
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { refunded_minor: "1", refundable_minor: "2" },
  });

  const canceled = crypto.randomUUID();
  expect(await refunds.begin(canceled, "1")).toMatchObject({
    status: 200,
    data: { state: "READY", points_atoms: "0", bonus_points_atoms: "0" },
  });
  expect(await refunds.cancel(canceled)).toMatchObject({
    status: 200,
    data: { state: "CANCELED" },
  });
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { refunded_minor: "1", refundable_minor: "2" },
  });

  const last = crypto.randomUUID();
  expect(await refunds.begin(last, "2")).toMatchObject({
    status: 200,
    data: { state: "READY", points_atoms: "0", bonus_points_atoms: "0" },
  });
  expect(await refunds.finish(last, "2")).toMatchObject({
    status: 200,
    data: { state: "REFUNDED" },
  });
  expect(await refunds.begin(last, "2")).toMatchObject({
    status: 200,
    data: { state: "REFUNDED" },
  });
  expect(await f.orderDetails(order.id)).toMatchObject({
    data: { refunded_minor: "3", refundable_minor: "0" },
  });
  expect(await refunds.begin(crypto.randomUUID(), "1")).toMatchObject({
    status: 409,
    data: { error: { code: "refund_amount_exceeded" } },
  });
});

const refundPartitions = Array.from({ length: 8 }, (_, boundaries) => {
  const parts = [1];
  for (let boundary = 0; boundary < 3; boundary++) {
    if ((boundaries & (1 << boundary)) !== 0) parts.push(1);
    else parts[parts.length - 1]! += 1;
  }
  return { boundaries, parts };
});

test.each(refundPartitions)(
  "property: splitting four minor units as $parts preserves the rounded bonus debit",
  async ({ boundaries, parts }) => {
    const customer = await f.pointsCustomer(`points-rounding-parts-${boundaries}@example.test`);
    const order = await f.paidOrder(
      customer,
      await f.savePackage({ payment_currency: "CNY", payment_minor: "5", bonus_points_atoms: "7" }),
    );
    const refunds = orderRefunds(order.id, "CNY");
    let totalBonus = 0n;
    let totalMinor = 0n;
    for (const part of parts) {
      const id = crypto.randomUUID();
      const minor = String(part);
      const refund = await refunds.begin(id, minor);
      expect(refund).toMatchObject({ status: 200, data: { state: "READY" } });
      totalBonus += BigInt(String(refund.data.bonus_points_atoms));
      totalMinor += BigInt(part);
      expect(5n * totalBonus).toBeGreaterThanOrEqual(7n * totalMinor);
      expect(5n * (totalBonus - 1n)).toBeLessThan(7n * totalMinor);
      expect(await refunds.finish(id, minor)).toMatchObject({
        status: 200,
        data: { state: "REFUNDED" },
      });
    }
    expect(await f.orderDetails(order.id)).toMatchObject({
      status: 200,
      data: { refunded_minor: "4", refundable_minor: "1" },
    });
    expect(await f.walletAtoms(customer)).toBe("1000000000000000001");
  },
);
