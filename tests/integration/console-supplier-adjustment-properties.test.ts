import { beforeAll, afterAll, expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";
import { waitFor } from "./adversarial-billing-fixture.ts";

let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let adminAccess: string;
beforeAll(async () => {
  h = await createConsoleTestHarness({ enableWorker: false });
  adminAccess = (await h.bootstrapAdmin()).accessToken;
});
afterAll(async () => {
  await h?.close();
});

test.each(["DISABLED", "RECONCILE_REQUIRED"] as const)(
  "historical adjustment receipts cannot revert the current %s supplier projection",
  async (state) => {
    const created = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/upstream-accounts",
      adminAccess,
      { name: "receipt-" + state },
    );
    expect(created.status).toBe(201);
    const path = "/admin/v1/upstream-accounts/" + created.data.id;
    const op = {
      currency: "USD",
      external_ref: "historical",
      delta_atoms: "19",
      reason: "Vendor credit",
    };
    const adjust = () =>
      h.adminApi<{ replayed: boolean; account_state: string }>(
        "POST",
        path + "/adjustments",
        adminAccess,
        op,
      );
    expect(await adjust()).toMatchObject({
      status: 200,
      data: { replayed: false, account_state: "ACTIVE" },
    });
    expect(
      (await h.adminApi("PATCH", path, adminAccess, { state, expected_state: "ACTIVE" })).status,
    ).toBe(200);
    expect(await adjust()).toMatchObject({
      status: 200,
      data: { replayed: true, account_state: "ACTIVE" },
    });
    const current = await h.adminApi<{
      items: { id: string; console_state: string; gateway_state: string }[];
    }>("GET", "/admin/v1/upstream-accounts", adminAccess);
    expect(current.data.items.find((a) => a.id === created.data.id)).toMatchObject({
      state,
      console_state: state,
      gateway_state: state,
    });
  },
);

test("a delayed successful adjustment cannot overwrite a concurrent supplier state change", async () => {
  const created = await h.adminApi<{ id: string }>(
    "POST",
    "/admin/v1/upstream-accounts",
    adminAccess,
    { name: "concurrent-receipt" },
  );
  expect(created.status).toBe(201);
  const path = "/admin/v1/upstream-accounts/" + created.data.id;
  const committed = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  h.setGatewayInterceptor(async (url, init, forward) => {
    const response = await forward();
    if (
      url.endsWith("/" + created.data.id + "/adjustments") &&
      init?.method === "POST" &&
      response.ok
    ) {
      committed.resolve();
      await resume.promise;
    }
    return response;
  });
  const adjustment = h.adminApi("POST", path + "/adjustments", adminAccess, {
    currency: "USD",
    external_ref: "concurrent",
    delta_atoms: "19",
    reason: "Vendor credit",
  });
  try {
    await Promise.race([
      committed.promise,
      adjustment.then(() => {
        throw new Error("Adjustment finished before the delayed response");
      }),
    ]);
    let completed = false;
    const change = h
      .adminApi("PATCH", path, adminAccess, { state: "DISABLED", expected_state: "ACTIVE" })
      .then((result) => {
        completed = true;
        return result;
      });
    try {
      await waitFor(async () => {
        const [row] = await h.conDb`SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory'
          AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND NOT granted) AS waiting`;
        return completed || row?.waiting === true;
      });
    } finally {
      resume.resolve();
    }
    expect((await change).status).toBe(200);
    expect(await adjustment).toMatchObject({ status: 200, data: { account_state: "ACTIVE" } });
    const current = await h.adminApi<{ items: { id: string; console_state: string }[] }>(
      "GET",
      "/admin/v1/upstream-accounts",
      adminAccess,
    );
    expect(current.data.items.find((a) => a.id === created.data.id)).toMatchObject({
      state: "DISABLED",
      console_state: "DISABLED",
    });
  } finally {
    resume.resolve();
    h.setGatewayInterceptor(null);
    await adjustment;
  }
});
