import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createAsyncTasksRepository,
  createLedgerEngine,
  type AcquireHoldInput,
} from "@gateway/ledger";
import { internalCall, makeConfig } from "./gateway-fixture.ts";
import { insertAsyncTaskFixture, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;

const max = 10n ** 38n - 1n;

async function acquire(
  f: Fixture,
  amount: string,
  overrides: Partial<
    Pick<AcquireHoldInput, "api_key_id" | "operation" | "model" | "supplier_atoms">
  > = {},
  ledger = f.ledger,
) {
  const request_id = crypto.randomUUID();
  const attempt_id = crypto.randomUUID();
  expect(
    await ledger.acquireHold({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      request_id,
      attempt_id,
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "wallet-balance-limit",
      customer_atoms: amount,
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "10",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      ...overrides,
    }),
  ).toMatchObject({ ok: true, held_atoms: amount, credit_atoms: "0" });
  return { request_id, attempt_id };
}

async function settle(
  f: Fixture,
  paid: Awaited<ReturnType<typeof acquire>>,
  amount: string,
  ledger = f.ledger,
) {
  const charge = await ledger.commitTerminal({
    request_id: paid.request_id,
    billing_account_id: f.billingAccount.id,
    selected_attempt_id: paid.attempt_id,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: amount, output_tokens: "0" },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
  });
  expect(charge).toMatchObject({ ok: true, customer_atoms: amount, funded_atoms: amount });
  if (!charge.ok || !charge.charge_id) throw new Error("Expected a committed charge");
  return charge.charge_id;
}

test.each([
  "cash credit",
  "grant credit",
  "wallet adjustment",
  "refund",
  "charge adjustment",
] as const)("symptom: %s leaves no space to release existing wallet reservations", (operation) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = { billing_account_id: f.billingAccount.id, currency: "PTS" };
    await f.ledger.creditWallet({
      ...account,
      external_ref: "initial",
      amount_atoms: String(max - 20n),
      kind: "CASH",
    });

    let chargeId: string | undefined;
    if (operation === "refund" || operation === "charge adjustment") {
      const paid = await acquire(f, "31");
      chargeId = await settle(f, paid, "31");
      await f.ledger.creditWallet({
        ...account,
        external_ref: "after-spend",
        amount_atoms: "50",
        kind: "CASH",
      });
    }

    const held = await acquire(f, "60");
    const boundary = chargeId ? 1n : 20n;
    const apply = (amount: bigint) => {
      const external_ref = "wallet-cap-operation";
      const reason = "wallet storage boundary";
      const amount_atoms = String(amount);
      switch (operation) {
        case "refund":
          return f.ledger.refundCharge({
            charge_id: chargeId!,
            external_ref,
            reason,
            amount_atoms,
          });
        case "charge adjustment":
          return f.ledger.adjustCharge({
            charge_id: chargeId!,
            external_ref,
            reason,
            delta_atoms: String(-amount),
          });
        case "wallet adjustment":
          return f.ledger.adjustWallet({
            ...account,
            external_ref,
            reason,
            delta_atoms: amount_atoms,
          });
        default:
          return f.ledger.creditWallet({
            ...account,
            external_ref,
            amount_atoms,
            kind: operation === "cash credit" ? "CASH" : "GRANT",
          });
      }
    };
    const before = await f.ledger.getWalletWithLots(account.billing_account_id, account.currency);
    expect(before).toMatchObject({
      available_atoms: String(max - 60n - boundary),
      reserved_atoms: "60",
    });
    await expect(apply(boundary + 1n)).rejects.toMatchObject({
      code: "wallet_balance_limit_exceeded",
    });
    expect(await f.ledger.getWalletWithLots(account.billing_account_id, account.currency)).toEqual(
      before,
    );
    expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
      reserved_atoms: "10",
    });

    expect(await apply(boundary)).toMatchObject({ replayed: false });
    expect(await apply(boundary)).toMatchObject({ replayed: true });
    expect(await f.ledger.releaseHold(held.request_id)).toBe(true);
    expect(await f.ledger.getWallet(account.billing_account_id, account.currency)).toMatchObject({
      available_atoms: String(max),
      reserved_atoms: "0",
    });
    expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
      reserved_atoms: "0",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
  }),
);

test("symptom: concurrent finance requests spend the same wallet capacity and strand held funds", () =>
  withLedgerDb(async (db, dbUrl) => {
    const f = await seedFixture(db);
    const billing = { billing_account_id: f.billingAccount.id, currency: "PTS" };
    const runtime = createGatewayRuntime({
      config: makeConfig({ databaseUrl: dbUrl }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      await f.ledger.creditWallet({
        ...billing,
        external_ref: "http-initial",
        amount_atoms: String(max - 20n),
        kind: "CASH",
      });
      const held = await acquire(f, "60");
      const path = `/internal/v1/wallets/${f.billingAccount.id}`;
      const { pending, waiters } = await db.begin(async (tx) => {
        await tx`
          SELECT id FROM public.wallets WHERE billing_account_id = ${billing.billing_account_id}
            AND currency = ${billing.currency} FOR NO KEY UPDATE
        `;
        const pending = Promise.all([
          internalCall(runtime.internalApp, "POST", path + "/credits", {
            currency: "PTS",
            external_ref: "concurrent-credit",
            amount_atoms: "20",
            kind: "CASH",
          }),
          internalCall(runtime.internalApp, "POST", path + "/adjustments", {
            currency: "PTS",
            external_ref: "concurrent-adjustment",
            delta_atoms: "20",
            reason: "balance limit race",
          }),
        ]);
        let waiters = 0;
        const deadline = performance.now() + 2_000;
        while (waiters < 2 && performance.now() < deadline) {
          const [waiting] = await db<{ count: number }[]>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM public.wallets%' AND query LIKE '%FOR NO KEY UPDATE%'
          `;
          waiters = waiting!.count;
          if (waiters < 2) await Bun.sleep(5);
        }
        return { pending, waiters };
      });
      const [credit, adjustment] = await pending;
      expect(waiters).toBe(2);
      expect([credit, adjustment].filter(({ status }) => status === 200)).toHaveLength(1);
      expect([credit, adjustment].filter(({ status }) => status === 409)).toEqual([
        expect.objectContaining({
          data: { error: expect.objectContaining({ code: "wallet_balance_limit_exceeded" }) },
        }),
      ]);
      expect(await f.ledger.releaseHold(held.request_id)).toBe(true);
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: String(max),
        reserved_atoms: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await runtime.close();
    }
  }));

test("symptom: an automatic video refund at wallet capacity strands an in-flight reservation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const billing = { billing_account_id: f.billingAccount.id, currency: "PTS" };
    const key = await f.catalog.upsertApiKey({
      billing_account_id: billing.billing_account_id,
      name: "capacity test",
      verifier: "refund-capacity-verifier",
      prefix: "capacity",
    });
    await f.ledger.creditWallet({
      ...billing,
      external_ref: "auto-initial",
      amount_atoms: String(max),
      kind: "CASH",
    });
    const paid = await acquire(f, "31", {
      api_key_id: key.id,
      model: "video-test",
      operation: "videos",
    });
    const chargeId = await settle(f, paid, "31");
    const held = await acquire(f, "60");
    await f.ledger.creditWallet({
      ...billing,
      external_ref: "refill",
      amount_atoms: "31",
      kind: "CASH",
    });
    const task = await insertAsyncTaskFixture(db, {
      id: `vid_${crypto.randomUUID()}`,
      request_id: paid.request_id,
      charge_id: chargeId,
      billing_account_id: billing.billing_account_id,
      api_key_id: key.id,
      channel_id: f.channelA.id,
      model: "video-test",
      operation: "videos",
      upstream_task_id: "upstream-capacity-test",
    });

    const resolved = await createAsyncTasksRepository(db).resolveRefundableFailure({
      id: task.id,
      max_per_24h: 1,
      result_json: { status: "failed" },
      reason: "provider confirmed failure",
    });
    expect(resolved).toMatchObject({
      status: "FAILED",
      refund_eligibility: "MANUAL_REVIEW",
      refund_id: null,
    });
    const [charge] =
      await db`SELECT refunded_atoms::text FROM public.billing_charges WHERE id = ${chargeId}`;
    expect(charge).toEqual({ refunded_atoms: "0" });
    expect(await f.ledger.getWallet(billing.billing_account_id, "PTS")).toMatchObject({
      available_atoms: String(max - 60n),
      reserved_atoms: "60",
      spent_atoms: "31",
    });
    expect(await f.ledger.releaseHold(held.request_id)).toBe(true);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
  }));

test("property: settled lease spend creates funding headroom before the lease drains", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const billing = { billing_account_id: f.billingAccount.id, currency: "PTS" };
    const deposit = (amount: bigint, external_ref: string) =>
      f.ledger.creditWallet({
        ...billing,
        external_ref,
        amount_atoms: String(amount),
        kind: "CASH",
      });
    await deposit(max, "lease-original");
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      amount_atoms: "500000000",
      external_ref: "lease-supplier",
    });
    const node = createLedgerEngine(db, {
      leaseIdleReleaseMs: 60_000,
      leaseTtlMs: 60_000,
      batchWindowMs: 1,
    });
    try {
      const warmed = await Promise.all(
        Array.from({ length: 16 }, () => acquire(f, "200", {}, node)),
      );
      for (const hold of warmed) expect(await node.releaseHold(hold.request_id)).toBe(true);
      const paid = await acquire(f, "200", { supplier_atoms: "100" }, node);
      const [backing] =
        await db`SELECT wallet_lease_id::text AS id FROM public.billing_holds WHERE request_id = ${paid.request_id}`;
      expect(backing?.id).toBeString();
      await settle(f, paid, "100", node);
      const [lease] =
        await db`SELECT state, spent_atoms::text FROM public.wallet_leases WHERE id = ${backing!.id}`;
      expect(lease).toEqual({ state: "ACTIVE", spent_atoms: "100" });

      expect(await deposit(100n, "replace-settled-spend")).toMatchObject({ replayed: false });
      await expect(deposit(1n, "beyond-settled-spend")).rejects.toMatchObject({
        code: "wallet_balance_limit_exceeded",
      });
      await node.releaseIdleLeases();
      expect(await f.ledger.getWallet(billing.billing_account_id, "PTS")).toMatchObject({
        available_atoms: String(max),
        reserved_atoms: "0",
        spent_atoms: "100",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await node.drain();
    }
  }));
