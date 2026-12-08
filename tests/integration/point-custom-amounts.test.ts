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

type CustomPackage = {
  id: string;
  name: string;
  payment_currency: "CNY" | "USD";
  amount_mode: "CUSTOM";
  min_payment_minor: string;
  max_payment_minor: string;
  enabled: boolean;
};

function customPackage(
  currency: "CNY" | "USD",
  min: string,
  max: string,
  enabled = true,
): CustomPackage {
  return {
    id: crypto.randomUUID(),
    name: `${currency} 自定义金额`,
    payment_currency: currency,
    amount_mode: "CUSTOM",
    min_payment_minor: min,
    max_payment_minor: max,
    enabled,
  };
}

const savePackage = (body: Record<string, unknown>) =>
  f.h.adminApi("PUT", "/admin/v1/finance/point-packages", f.admin, body);

async function onSale(pkg: CustomPackage, run: () => Promise<void>) {
  expect((await savePackage(pkg)).status).toBe(200);
  try {
    await run();
  } finally {
    expect((await savePackage({ ...pkg, enabled: false })).status).toBe(200);
  }
}

function order(
  customer: { accessToken: string; accountId: string },
  body: { id?: string; package_id: string; payment_minor?: string },
) {
  return f.h.clientApi<PointOrderView & { payment_minor: string }>(
    "POST",
    `/api/v1/billing-accounts/${customer.accountId}/point-orders`,
    customer.accessToken,
    { id: crypto.randomUUID(), ...body },
  );
}

test("a custom-amount order converts the entered amount at the anchor and credits those paid points", async () => {
  const customer = await f.pointsCustomer("points-custom-credit@example.test");
  const pkg = customPackage("USD", "500", "100000");
  await onSale(pkg, async () => {
    const offers = await f.h.clientApi<{ items: Record<string, unknown>[] }>(
      "GET",
      "/api/v1/point-packages",
      customer.accessToken,
    );
    expect(offers.data.items.find(({ id }) => id === pkg.id)).toMatchObject({
      amount_mode: "CUSTOM",
      min_payment_minor: "500",
      max_payment_minor: "100000",
      payment_minor: null,
      points_atoms: null,
      bonus_points_atoms: "0",
      anchor: { points_numerator: "720", points_denominator: "1" },
    });

    const placed = await order(customer, { package_id: pkg.id, payment_minor: "1234" });
    expect(placed).toMatchObject({
      status: 201,
      data: {
        state: "PENDING",
        payment_minor: "1234",
        points_atoms: "8884800000000000000000",
        bonus_points_atoms: "0",
      },
    });
    const paid = await f.pay(placed.data.id, {
      payment_ref: `checkout:${placed.data.id}`,
      payment_currency: "USD",
      payment_minor: "1234",
      paid_at: placed.data.created_at,
    });
    expect(paid).toMatchObject({
      status: 200,
      data: { state: "CREDITED", refundable_minor: "1234" },
    });
    expect(await f.walletAtoms(customer)).toBe("8884800000000000000000");
  });
});

test("custom-amount orders accept both range bounds and create nothing outside them", async () => {
  const customer = await f.pointsCustomer("points-custom-range@example.test");
  const pkg = customPackage("CNY", "1000", "5000");
  await onSale(pkg, async () => {
    for (const amount of ["999", "5001"]) {
      expect(await order(customer, { package_id: pkg.id, payment_minor: amount })).toMatchObject({
        status: 409,
        data: { error: { code: "payment_amount_out_of_range" } },
      });
    }
    expect(await order(customer, { package_id: pkg.id, payment_minor: "1000" })).toMatchObject({
      status: 201,
      data: { payment_minor: "1000", points_atoms: points(1000n) },
    });
    expect(await order(customer, { package_id: pkg.id, payment_minor: "5000" })).toMatchObject({
      status: 201,
      data: { payment_minor: "5000", points_atoms: points(5000n) },
    });
    const listed = await f.h.clientApi<{ items: { payment_minor: string }[] }>(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/point-orders`,
      customer.accessToken,
    );
    expect(listed.data.items.map(({ payment_minor }) => payment_minor).sort()).toEqual([
      "1000",
      "5000",
    ]);
  });
});

test("replaying a custom-amount order returns its quote and refuses a different amount", async () => {
  const customer = await f.pointsCustomer("points-custom-replay@example.test");
  const pkg = customPackage("CNY", "100", "100000");
  await onSale(pkg, async () => {
    const id = crypto.randomUUID();
    const first = await order(customer, { id, package_id: pkg.id, payment_minor: "2000" });
    expect(first.status).toBe(201);
    expect(await order(customer, { id, package_id: pkg.id, payment_minor: "2000" })).toMatchObject({
      status: 200,
      data: { id, payment_minor: "2000", points_atoms: points(2000n) },
    });
    expect(await order(customer, { id, package_id: pkg.id, payment_minor: "3000" })).toMatchObject({
      status: 409,
      data: { error: { code: "point_order_conflict" } },
    });
  });
});

test.each(["uppercase first", "lowercase first"] as const)(
  "order retries compare UUID identity with %s",
  async (sequence) => {
    const customer = await f.pointsCustomer(`points-id-${sequence.split(" ")[0]}@example.test`);
    const fixed = await f.savePackage({ payment_currency: "CNY", payment_minor: "990" });
    const id = crypto.randomUUID();
    const lower = { id, package_id: fixed.id };
    const upper = { id: id.toUpperCase(), package_id: fixed.id.toUpperCase() };
    const requests = sequence === "uppercase first" ? [upper, lower, upper] : [lower, upper, lower];
    for (const [index, request] of requests.entries()) {
      expect(await order(customer, request)).toMatchObject({
        status: index === 0 ? 201 : 200,
        data: { id, payment_minor: "990" },
      });
    }
  },
);

test("only custom-amount packages take the amount from the order request", async () => {
  const customer = await f.pointsCustomer("points-custom-shape@example.test");
  const fixed = await f.savePackage({ payment_currency: "CNY", payment_minor: "990" });
  const pkg = customPackage("CNY", "100", "100000");
  await onSale(pkg, async () => {
    expect(await order(customer, { package_id: fixed.id, payment_minor: "990" })).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
    expect(await order(customer, { package_id: pkg.id })).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
    expect(await order(customer, { package_id: fixed.id })).toMatchObject({
      status: 201,
      data: { payment_minor: "990" },
    });
    expect(await order(customer, { package_id: pkg.id, payment_minor: "990" })).toMatchObject({
      status: 201,
      data: { payment_minor: "990" },
    });
  });
});

test.each(["FIXED", "CUSTOM"] as const)(
  "replaying a %s order preserves its original request shape after the package changes mode",
  async (mode) => {
    const customer = await f.pointsCustomer(`points-replay-${mode.toLowerCase()}@example.test`);
    const fixed = {
      ...(await f.savePackage({ payment_currency: "USD", payment_minor: "990" })),
      enabled: true,
    };
    const custom = { ...customPackage("USD", "100", "1000"), id: fixed.id };
    const original = mode === "FIXED" ? fixed : custom;
    const replacement = mode === "FIXED" ? custom : fixed;
    const id = crypto.randomUUID();
    const request = {
      id,
      package_id: original.id,
      ...(mode === "CUSTOM" ? { payment_minor: "990" } : {}),
    };
    const changed = {
      id,
      package_id: original.id,
      ...(mode === "FIXED" ? { payment_minor: "990" } : {}),
    };
    try {
      expect((await savePackage(original)).status).toBe(200);
      expect((await order(customer, request)).status).toBe(201);
      expect((await savePackage(replacement)).status).toBe(200);
      expect(await order(customer, request)).toMatchObject({
        status: 200,
        data: { id, payment_minor: "990" },
      });
      expect(await order(customer, changed)).toMatchObject({
        status: 409,
        data: { error: { code: "point_order_conflict" } },
      });
    } finally {
      expect((await savePackage({ ...replacement, enabled: false })).status).toBe(200);
    }
  },
);

test.each(["too small", "overflow after currency precision changes"] as const)(
  "offers with a quote that is %s stay unavailable at both customer entry points",
  async (condition) => {
    const overflow = condition !== "too small";
    const code = overflow ? "BIG" : "LOW";
    const customer = await f.pointsCustomer(`points-anchor-${code.toLowerCase()}@example.test`);
    const currency = { name: code, symbol: null, minor_digits: 2 };
    expect(
      (await f.h.adminApi("POST", "/admin/v1/currencies", f.admin, { ...currency, code })).status,
    ).toBe(201);
    expect(
      (
        await f.h.adminApi("POST", "/admin/v1/finance/point-anchors", f.admin, {
          id: crypto.randomUUID(),
          base_currency: code,
          points_numerator: overflow ? "1000000000" : "1",
          points_denominator: overflow ? "1" : "100000000000000000000",
        })
      ).status,
    ).toBe(201);
    if (overflow) {
      expect(
        (
          await f.h.adminApi("PUT", `/admin/v1/currencies/${code}`, f.admin, {
            ...currency,
            minor_digits: 0,
          })
        ).status,
      ).toBe(200);
    }
    const upper = overflow ? "1000000000000" : "100000";
    const fixed = await f.savePackage({
      payment_currency: code,
      payment_minor: overflow ? upper : "1",
    });
    const custom = { ...customPackage("USD", "1", upper), payment_currency: code };
    expect((await savePackage(custom)).status).toBe(200);
    const offers = await f.h.clientApi<{ items: { id: string }[] }>(
      "GET",
      "/api/v1/point-packages",
      customer.accessToken,
    );
    expect(offers.status).toBe(200);
    expect(offers.data.items.map(({ id }) => id)).not.toContain(fixed.id);
    expect(offers.data.items.map(({ id }) => id)).not.toContain(custom.id);
    for (const selection of [
      { package_id: fixed.id },
      { package_id: custom.id, payment_minor: upper },
    ]) {
      expect(await order(customer, selection)).toMatchObject({
        status: 409,
        data: { error: { code: "points_anchor_unavailable" } },
      });
    }
  },
);

test.each([0n, 1n])(
  "paid plus bonus points must fit a fresh wallet (excess %s atom)",
  async (excess) => {
    const customer = await f.pointsCustomer(`package-combined-cap-${excess}@example.test`);
    const max = 10n ** 38n - 1n;
    const pkg = await f.savePackage({
      payment_currency: "CNY",
      payment_minor: "1",
      bonus_points_atoms: String(max - BigInt(points(1n)) + excess),
    });
    const offers = await f.h.clientApi<{ items: { id: string }[] }>(
      "GET",
      "/api/v1/point-packages",
      customer.accessToken,
    );
    expect(offers.status).toBe(200);
    expect(offers.data.items.some((offer) => offer.id === pkg.id)).toBe(excess === 0n);
    if (excess === 0n) {
      await f.paidOrder(customer, pkg);
      expect(await f.walletAtoms(customer)).toBe(String(max));
    } else {
      expect(await order(customer, { package_id: pkg.id })).toMatchObject({
        status: 409,
        data: { error: { code: "points_anchor_unavailable" } },
      });
    }
  },
);

test("each payment currency has at most one custom-amount package on sale", async () => {
  const first = customPackage("CNY", "100", "100000");
  await onSale(first, async () => {
    const second = customPackage("CNY", "500", "200000", false);
    expect((await savePackage(second)).status).toBe(200);
    expect(await savePackage({ ...second, enabled: true })).toMatchObject({
      status: 409,
      data: { error: { code: "custom_package_conflict" } },
    });
    await onSale(customPackage("USD", "100", "100000"), async () => {});
    expect((await savePackage({ ...first, enabled: false })).status).toBe(200);
    expect((await savePackage({ ...second, enabled: true })).status).toBe(200);
    expect((await savePackage({ ...second, enabled: false })).status).toBe(200);
  });
});

test("custom-amount packages reject an inverted range and bonus points", async () => {
  const valid = customPackage("CNY", "1000", "1000", false);
  expect(await savePackage({ ...valid, min_payment_minor: "1001" })).toMatchObject({
    status: 400,
    data: { error: { code: "validation_error" } },
  });
  expect(
    await savePackage({ ...valid, bonus_points_atoms: points(10n), bonus_valid_days: 30 }),
  ).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
  expect((await savePackage(valid)).status).toBe(200);
});
