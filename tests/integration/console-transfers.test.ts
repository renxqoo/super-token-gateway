import { expect, test } from "bun:test";
import type { AdminTransfer } from "@gateway/contracts";
import { createPointsFixture, points } from "./helpers/points-fixture.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

test("admin transfers verify owners and preserve exact amounts, audit identity and replay across the two databases", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const admin = await h.bootstrapAdmin();
    const a = await h.registerUser("transfer-a@example.org");
    const b = await h.registerUser("transfer-b@example.org");
    const extra = await h.seedLegacyBillingAccount(a.defaultOrgId, "Other wallet");
    const accounts = await h.adminApi<{ items: { id: string }[] }>(
      "GET",
      "/admin/v1/billing-accounts?owner_user_id=" + a.user.id,
      admin.accessToken,
    );
    expect(accounts.data.items.map((row) => row.id).sort()).toEqual(
      [a.defaultBillingAccountId, extra].sort(),
    );
    const path = "/admin/v1/finance/transfers";
    const amount_decimal = "1.000000000000000001";
    const order = {
      source_user_id: a.user.id,
      source_account_id: a.defaultBillingAccountId,
      target_user_id: b.user.id,
      target_account_id: b.defaultBillingAccountId,
      currency: "USD",
      amount_decimal,
      external_ref: crypto.randomUUID(),
      reason: "Move balance",
    };
    const source = "/admin/v1/finance/billing-accounts/" + a.defaultBillingAccountId;
    expect(
      (
        await h.adminApi("POST", source + "/topups", admin.accessToken, {
          amount_decimal,
          external_ref: crypto.randomUUID(),
        })
      ).status,
    ).toBe(200);
    expect(
      (await h.adminApi("GET", source + "/transfer-balance", admin.accessToken)).data,
    ).toMatchObject({ transferable_atoms: "1000000000000000001" });
    expect((await h.adminApi("POST", path, a.accessToken, order)).status).toBe(401);
    const post = (body: typeof order) => h.adminApi("POST", path, admin.accessToken, body);
    expect((await post({ ...order, target_account_id: extra })).data).toMatchObject({
      error: { code: "validation_error" },
    });
    expect(
      (
        await post({
          ...order,
          target_account_id: a.defaultBillingAccountId,
        })
      ).data,
    ).toMatchObject({ error: { code: "validation_error" } });
    expect((await post({ ...order, currency: "CNY" })).data).toMatchObject({
      error: { code: "currency_mismatch" },
    });
    const result = await post(order);
    expect(result.data).toMatchObject({ replayed: false });
    expect((await post(order)).data).toMatchObject({ replayed: true, id: result.data.id });
    const list = await h.adminApi<{ items: AdminTransfer[] }>(
      "GET",
      path + "?reference=" + order.external_ref,
      admin.accessToken,
    );
    expect(list.data.items).toHaveLength(1);
    expect(list.data.items[0]).toMatchObject({
      id: result.data.id,
      actor_email: admin.user.email,
      source_email: a.user.email,
      target_email: b.user.email,
      source_after_atoms: "0",
      target_after_atoms: "1000000000000000001",
      reason: order.reason,
    });
    const entries = await h.adminApi<{ items: { atoms: string }[] }>(
      "GET",
      "/admin/v1/finance/ledger-entries?journal_id=" + result.data.id,
      admin.accessToken,
    );
    expect(entries.data.items.map((line) => line.atoms).sort()).toEqual([
      "-1000000000000000001",
      "1000000000000000001",
    ]);
    for (const [account, net] of [
      [a.defaultBillingAccountId, "-1.000000000000000001"],
      [b.defaultBillingAccountId, "1.000000000000000001"],
    ]) {
      const statement = await h.adminApi<{ items: unknown[]; totals_by_currency: unknown[] }>(
        "GET",
        "/admin/v1/finance/statements/customers?billing_account_id=" + account,
        admin.accessToken,
      );
      expect(statement.data.items[0]).toMatchObject({
        reconciled: true,
        period_transfer_net_decimal: net,
        period_adjustment_net_atoms: "0",
      });
      expect(statement.data.totals_by_currency[0]).toMatchObject({
        reconciled: true,
        period_transfer_net_decimal: net,
      });
    }
    const audit = await h.adminApi<{ items: { action: string }[] }>(
      "GET",
      "/admin/v1/audit-logs",
      admin.accessToken,
    );
    expect(audit.data.items.some((row) => row.action === "admin.finance.transfer")).toBe(true);
    const reverse = await post({
      ...order,
      source_user_id: b.user.id,
      source_account_id: b.defaultBillingAccountId,
      target_user_id: a.user.id,
      target_account_id: a.defaultBillingAccountId,
      external_ref: crypto.randomUUID(),
    });
    expect(reverse.data).toMatchObject({ replayed: false });
    const self = await post({
      ...order,
      target_user_id: a.user.id.toUpperCase(),
      target_account_id: extra,
      external_ref: crypto.randomUUID(),
    });
    expect(self).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
    expect(
      (await h.adminApi("GET", source + "/transfer-balance", admin.accessToken)).data,
    ).toMatchObject({ transferable_atoms: "1000000000000000001" });
  } finally {
    await h.close();
  }
});

test("a paid points transfer limits the original refund immediately and recognizes revenue only on recipient inference", async () => {
  const f = await createPointsFixture();
  try {
    const source = await f.pointsCustomer("payer@transfer.test");
    const recipient = await f.pointsCustomer("recipient@transfer.test");
    const order = await f.paidOrder(
      source,
      await f.savePackage({
        payment_currency: "CNY",
        payment_minor: "2000",
        bonus_points_atoms: points(100n),
        bonus_valid_days: 30,
      }),
    );
    const summary = async () =>
      (await f.h.adminApi<{ items: unknown[] }>("GET", "/admin/v1/finance/points-summary", f.admin))
        .data.items[0];
    const moved = await f.h.adminApi("POST", "/admin/v1/finance/transfers", f.admin, {
      source_account_id: source.accountId,
      source_user_id: source.user.id,
      target_account_id: recipient.accountId,
      target_user_id: recipient.user.id,
      external_ref: crypto.randomUUID(),
      amount_decimal: "1500",
      currency: "POINTS",
      reason: "Assign paid service points",
    });
    expect(moved.status).toBe(200);
    expect(await f.orderDetails(order.id)).toMatchObject({ data: { refundable_minor: "500" } });
    expect(
      await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
        id: crypto.randomUUID(),
        refund_minor: "501",
      }),
    ).toMatchObject({ status: 409, data: { error: { code: "refund_amount_exceeded" } } });
    expect(await summary()).toMatchObject({ recognized_minor: "0", deferred_minor: "2000" });
    await f.settlePointsInference(recipient);
    expect(await f.walletAtoms(recipient)).toBe(points(1000n));
    expect(await summary()).toMatchObject({
      recognized_minor: "500",
      deferred_minor: "1500",
      bonus: { remaining_atoms: points(100n) },
    });
  } finally {
    await f.h.close();
  }
});

test.each(["account", "organization", "owner"])(
  "symptom: a disabled %s still shows spendable transfer funds in the admin preview",
  async (disabled) => {
    const h = await createConsoleTestHarness({ enableWorker: false });
    try {
      const admin = await h.bootstrapAdmin();
      const user = await h.registerUser("transfer-preview@example.org");
      const account = user.defaultBillingAccountId;
      const path = "/admin/v1/finance/billing-accounts/" + account;
      const preview = () => h.adminApi("GET", path + "/transfer-balance", admin.accessToken);
      const funding = await h.adminApi("POST", path + "/topups", admin.accessToken, {
        amount_decimal: "1",
        external_ref: crypto.randomUUID(),
      });
      expect(funding.status).toBe(200);
      expect(await preview()).toMatchObject({
        status: 200,
        data: { transferable_atoms: "1000000000000000000", blocked: null },
      });
      if (disabled === "account")
        await h.conDb`UPDATE public.billing_accounts SET enabled=false WHERE id=${account}`;
      if (disabled === "organization")
        await h.conDb`UPDATE public.organizations SET status='SUSPENDED' WHERE id=${user.defaultOrgId}`;
      if (disabled === "owner")
        await h.conDb`UPDATE public.users SET status='SUSPENDED' WHERE id=${user.user.id}`;
      expect(await preview()).toMatchObject({
        status: 409,
        data: { error: { code: "account_disabled" } },
      });
    } finally {
      await h.close();
    }
  },
);

test("symptom: a same-owner transfer returns a generic internal error at the Gateway boundary", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const actor = await h.bootstrapAdmin();
    const user = await h.registerUser("transfer-self@example.org");
    const other = await h.registerUser("transfer-counterparty@example.org");
    const path = "/admin/v1/finance/billing-accounts/" + user.defaultBillingAccountId;
    expect(
      (
        await h.adminApi("POST", path + "/topups", actor.accessToken, {
          amount_decimal: "1",
          external_ref: crypto.randomUUID(),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.adminApi(
          "GET",
          "/admin/v1/finance/billing-accounts/" +
            other.defaultBillingAccountId +
            "/transfer-balance",
          actor.accessToken,
        )
      ).status,
    ).toBe(200);
    const [a] =
      await h.conDb`SELECT gateway_billing_account_id AS id FROM billing_accounts WHERE id=${user.defaultBillingAccountId}`;
    const [b] =
      await h.conDb`SELECT gateway_billing_account_id AS id FROM billing_accounts WHERE id=${other.defaultBillingAccountId}`;
    const order = {
      actor_id: actor.user.id,
      external_ref: crypto.randomUUID(),
      currency: "USD",
      amount_atoms: "1",
      reason: "Consolidate cash",
      source_user_id: user.user.id,
      target_user_id: other.user.id,
      source_account_id: a!.id,
      target_account_id: b!.id,
    };
    const post = (target: string) =>
      h.gatewayInternalApi("POST", "/internal/v1/wallet-transfers", {
        ...order,
        target_user_id: target,
      });
    expect(await post(user.user.id)).toMatchObject({
      status: 400,
      data: { error: { code: "validation_error" } },
    });
    expect(await post(other.user.id)).toMatchObject({
      status: 200,
      data: { replayed: false, amount_atoms: "1" },
    });
  } finally {
    await h.close();
  }
});
