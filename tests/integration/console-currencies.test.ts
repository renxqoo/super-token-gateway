import { afterAll, beforeAll, expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

const path = "/admin/v1/currencies";
let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let admin: string;

beforeAll(async () => {
  h = await createConsoleTestHarness({ enableWorker: false });
  admin = (await h.bootstrapAdmin()).accessToken;
});

afterAll(async () => {
  await h?.close();
});

test("lists seeded currencies and audits the complete directory lifecycle", async () => {
  const initial = await h.adminApi("GET", path, admin);
  expect(initial).toMatchObject({
    status: 200,
    data: {
      items: [
        { code: "CNY", name: "人民币", symbol: "¥", minor_digits: 2 },
        { code: "USD", name: "美元", symbol: "$", minor_digits: 2 },
      ],
    },
  });

  const created = await h.adminApi("POST", path, admin, {
    code: "EUR",
    name: "  Euro  ",
    symbol: "€",
    minor_digits: 2,
  });
  expect(created).toMatchObject({
    status: 201,
    data: { code: "EUR", name: "Euro", symbol: "€", minor_digits: 2 },
  });
  expect(await h.adminApi("GET", path, admin)).toMatchObject({
    status: 200,
    data: { items: [{ code: "CNY" }, { code: "EUR", name: "Euro" }, { code: "USD" }] },
  });

  const resourcePath = `${path}/EUR`;
  expect(
    await h.adminApi("PUT", resourcePath, admin, { name: "欧元", minor_digits: 3 }),
  ).toMatchObject({
    status: 200,
    data: { code: "EUR", name: "欧元", symbol: null, minor_digits: 3 },
  });
  expect(await h.adminApi("DELETE", resourcePath, admin)).toMatchObject({
    status: 204,
    data: null,
  });
  expect(await h.adminApi("GET", path, admin)).toMatchObject({ status: 200, data: initial.data });
  expect(await h.adminApi("DELETE", resourcePath, admin)).toMatchObject({
    status: 404,
    data: { error: { code: "currency_not_found" } },
  });
  expect(
    await h.adminApi("PUT", resourcePath, admin, { name: "Euro", minor_digits: 2 }),
  ).toMatchObject({
    status: 404,
    data: { error: { code: "currency_not_found" } },
  });

  const audit = await h.adminApi<{ items: { targetId: string; action: string }[] }>(
    "GET",
    "/admin/v1/audit-logs",
    admin,
  );
  expect(audit.status).toBe(200);
  const entries = audit.data.items
    .filter(({ targetId }) => targetId === "EUR")
    .sort((left, right) => left.action.localeCompare(right.action));
  expect(entries).toMatchObject([
    { action: "admin.currency.create", metadata: { name: "Euro", symbol: "€", minor_digits: 2 } },
    { action: "admin.currency.delete", metadata: { name: "欧元", symbol: null, minor_digits: 3 } },
    { action: "admin.currency.update", metadata: { name: "欧元", symbol: null, minor_digits: 3 } },
  ]);
});

test("enforces platform admin access for every currency operation", async () => {
  const customer = (await h.registerUser("currency-customer@example.com")).accessToken;
  for (const token of [undefined, customer]) {
    const replies = await Promise.all([
      h.adminApi("GET", path, token),
      h.adminApi("POST", path, token, { code: "AUD", name: "Australian dollar", minor_digits: 2 }),
      h.adminApi("PUT", `${path}/USD`, token, { name: "Changed", minor_digits: 2 }),
      h.adminApi("DELETE", `${path}/USD`, token),
    ]);
    expect(replies.map(({ status }) => status)).toEqual([401, 401, 401, 401]);
  }
});

test("rejects invalid data and conflicting concurrent creations", async () => {
  const invalidCreates = [
    { code: "POINTS", name: "Reserved unit", minor_digits: 2 },
    { code: "chf", name: "Swiss franc", minor_digits: 2 },
    { code: "CHF", name: " ", minor_digits: 2 },
    { code: "CHF", name: "Swiss franc", symbol: "x".repeat(17), minor_digits: 2 },
    { code: "CHF", name: "Swiss franc" },
    { code: "CHF", name: "Swiss franc", minor_digits: 5 },
    { code: "CHF", name: "Swiss franc", minor_digits: -1 },
    { code: "CHF", name: "Swiss franc", minor_digits: 1.5 },
  ];
  for (const body of invalidCreates) {
    expect(await h.adminApi("POST", path, admin, body)).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
  }

  const names = ["Swiss franc", "Schweizer Franken"];
  const attempts = await Promise.all(
    names.map((name) => h.adminApi("POST", path, admin, { code: "CHF", name, minor_digits: 2 })),
  );
  expect(attempts.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(attempts.find(({ status }) => status === 409)).toMatchObject({
    data: { error: { code: "currency_exists" } },
  });
  const winningName = names[attempts.findIndex(({ status }) => status === 201)]!;
  expect(
    await h.adminApi("PUT", `${path}/CHF`, admin, {
      code: "CAD",
      name: "Renamed",
      minor_digits: 2,
    }),
  ).toMatchObject({
    status: 400,
    data: { error: { code: "validation_error" } },
  });
  const listed = await h.adminApi<{
    items: { code: string; name: string; symbol: string | null; minor_digits: number }[];
  }>("GET", path, admin);
  expect(listed.status).toBe(200);
  expect(listed.data.items.filter(({ code }) => code === "CHF" || code === "CAD")).toEqual([
    { code: "CHF", name: winningName, symbol: null, minor_digits: 2 },
  ]);
});

test("refuses to open a points account while self-service sign-up uses fiat", async () => {
  const user = await h.registerUser("fiat-self-service@example.com");
  const accountsPath = `/api/v1/orgs/${user.defaultOrgId}/billing-accounts`;
  expect(
    await h.clientApi("POST", accountsPath, user.accessToken, { currency: "POINTS" }),
  ).toMatchObject({ status: 409, data: { error: { code: "points_unavailable" } } });
  expect(
    await h.clientApi("POST", accountsPath, user.accessToken, { currency: "CNY" }),
  ).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
  expect(await h.clientApi("GET", accountsPath, user.accessToken)).toMatchObject({
    status: 200,
    data: { items: [{ id: user.defaultBillingAccountId, currency: "USD" }] },
  });
});

test("deleting a directory entry preserves FX history and accepts existing currency codes", async () => {
  expect(
    await h.adminApi("POST", path, admin, {
      code: "NZD",
      name: "New Zealand dollar",
      minor_digits: 2,
    }),
  ).toMatchObject({ status: 201 });
  const fxPath = "/admin/v1/fx-rates";
  const fxQuery = `${fxPath}?base_currency=NZD&quote_currency=USD`;
  const rate = {
    base_currency: "NZD",
    quote_currency: "USD",
    rate_numerator: "3",
    rate_denominator: "5",
    effective_from: "2026-01-01T00:00:00.000Z",
    effective_to: "2026-02-01T00:00:00.000Z",
  };
  expect(await h.adminApi("POST", fxPath, admin, rate)).toMatchObject({ status: 200 });
  const history = await h.adminApi("GET", fxQuery, admin);
  expect(history).toMatchObject({ status: 200, data: { items: [rate] } });
  expect(await h.adminApi("DELETE", `${path}/NZD`, admin)).toMatchObject({ status: 204 });
  expect(await h.adminApi("GET", fxQuery, admin)).toMatchObject({
    status: 200,
    data: history.data,
  });
  expect(
    await h.adminApi("POST", fxPath, admin, {
      ...rate,
      effective_from: "2026-02-01T00:00:00.000Z",
      effective_to: "2026-03-01T00:00:00.000Z",
    }),
  ).toMatchObject({ status: 200 });
});
