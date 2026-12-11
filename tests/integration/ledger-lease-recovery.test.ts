import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createWorkerRunner } from "@gateway/worker";
import { createLedgerEngine, createLedgerQueries } from "@gateway/ledger";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test("same-account confirmed-FAILED switchSupplierAttempt preserves active leases for fast settle and release, and cross-account targeted cell switch conserves funds", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const channelA2 = await f.catalog.upsertChannel({
      account_id: f.accountA.id,
      name: "chan-a-2",
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: "https://a2.invalid/v1",
      secret_ciphertext: "enc-a2",
      rpm: 10000,
      concurrency: 1000,
    });
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "fast-switch-fund",
      amount_atoms: "100000",
      kind: "CASH",
    });

    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const warmup = Array.from({ length: 16 }, () => ({
      reqId: crypto.randomUUID(),
      attId: crypto.randomUUID(),
    }));
    const warmHolds = await Promise.all(
      warmup.map((item) =>
        f.ledger.acquireHold({
          request_id: item.reqId,
          attempt_id: item.attId,
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "",
          customer_atoms: "100",
          supplier_account_id: f.accountA.id,
          supplier_cost_version_id: f.costPrice.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "50",
          expires_at: expiresAt,
        }),
      ),
    );
    expect(warmHolds.every((h) => h.ok)).toBe(true);
    await Promise.all(
      warmup.map((item) =>
        f.ledger.commitTerminal({
          request_id: item.reqId,
          billing_account_id: f.billingAccount.id,
          selected_attempt_id: item.attId,
          channel_id: f.channelA.id,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          usage: { input_tokens: "10", output_tokens: "10" },
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
        }),
      ),
    );

    const reqCommit = crypto.randomUUID();
    const attCommit1 = crypto.randomUUID();
    const attCommit2 = crypto.randomUUID();
    const reqRelease = crypto.randomUUID();
    const attRelease1 = crypto.randomUUID();
    const attRelease2 = crypto.randomUUID();
    const reqCross = crypto.randomUUID();
    const attCross1 = crypto.randomUUID();
    const attCross2 = crypto.randomUUID();

    for (const [reqId, attId] of [
      [reqCommit, attCommit1],
      [reqRelease, attRelease1],
      [reqCross, attCross1],
    ] as const) {
      const h = await f.ledger.acquireHold({
        request_id: reqId,
        attempt_id: attId,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_cost_version_id: f.costPrice.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "50",
        expires_at: expiresAt,
      });
      expect(h.ok).toBe(true);
    }

    const beforeRows = await db<
      { request_id: string; wallet_lease_id: string | null; supplier_lease_id: string | null }[]
    >`SELECT request_id, wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id IN (${reqCommit}, ${reqRelease}, ${reqCross})`;
    const beforeByReq = new Map(beforeRows.map((r) => [r.request_id, r]));
    expect(beforeByReq.get(reqCommit)?.wallet_lease_id).not.toBeNull();
    expect(beforeByReq.get(reqCommit)?.supplier_lease_id).not.toBeNull();
    expect(beforeByReq.get(reqRelease)?.wallet_lease_id).not.toBeNull();
    expect(beforeByReq.get(reqRelease)?.supplier_lease_id).not.toBeNull();

    const swCommit = await f.ledger.switchSupplierAttempt({
      request_id: reqCommit,
      failed_attempt_id: attCommit1,
      failed_outcome: "FAILED",
      next_attempt_id: attCommit2,
      next_account_id: f.accountA.id,
      next_channel_id: channelA2.id,
      next_currency: "USD",
      next_supplier_atoms: "50",
      next_supplier_cost_version_id: f.costPrice.id,
    });
    expect(swCommit).toMatchObject({ ok: true, held_atoms: "100" });

    const swRelease = await f.ledger.switchSupplierAttempt({
      request_id: reqRelease,
      failed_attempt_id: attRelease1,
      failed_outcome: "FAILED",
      next_attempt_id: attRelease2,
      next_account_id: f.accountA.id,
      next_channel_id: channelA2.id,
      next_currency: "USD",
      next_supplier_atoms: "50",
      next_supplier_cost_version_id: f.costPrice.id,
    });
    expect(swRelease).toMatchObject({ ok: true, held_atoms: "100" });

    const afterFastRows = await db<
      { request_id: string; wallet_lease_id: string | null; supplier_lease_id: string | null }[]
    >`SELECT request_id, wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id IN (${reqCommit}, ${reqRelease})`;
    for (const row of afterFastRows) {
      expect(row.wallet_lease_id).toBe(beforeByReq.get(row.request_id)!.wallet_lease_id);
      expect(row.supplier_lease_id).toBe(beforeByReq.get(row.request_id)!.supplier_lease_id);
    }

    const swCross = await f.ledger.switchSupplierAttempt({
      request_id: reqCross,
      failed_attempt_id: attCross1,
      failed_outcome: "FAILED",
      next_attempt_id: attCross2,
      next_account_id: f.accountB.id,
      next_channel_id: f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: "50",
      next_supplier_cost_version_id: f.costPrice.id,
    });
    expect(swCross).toMatchObject({ ok: true, held_atoms: "100" });
    const [crossHold] = await db<
      { wallet_lease_id: string | null; supplier_lease_id: string | null }[]
    >`SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id = ${reqCross}`;
    expect(crossHold?.wallet_lease_id).toBe(beforeByReq.get(reqCross)!.wallet_lease_id);
    expect(crossHold?.supplier_lease_id).toBeNull();
    expect(await f.ledger.auditConservation()).toMatchObject({
      ok: true,
      reservation_mismatches: 0,
      open_holds: 3,
    });

    const commitFast = await f.ledger.commitTerminal({
      request_id: reqCommit,
      billing_account_id: f.billingAccount.id,
      selected_attempt_id: attCommit2,
      channel_id: channelA2.id,
      billing_price_id: f.flatBillingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: "30", output_tokens: "20" },
      billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
      supplier_currency: "USD",
    });
    expect(commitFast).toMatchObject({ ok: true, customer_atoms: "50", supplier_cost_atoms: "25" });

    await f.ledger.releaseHold(reqRelease);

    const commitCross = await f.ledger.commitTerminal({
      request_id: reqCross,
      billing_account_id: f.billingAccount.id,
      selected_attempt_id: attCross2,
      channel_id: f.channelB.id,
      billing_price_id: f.flatBillingPrice.id,
      cost_version_id: f.costPrice.id,
      usage: { input_tokens: "40", output_tokens: "20" },
      billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
      supplier_currency: "USD",
    });
    expect(commitCross).toMatchObject({
      ok: true,
      customer_atoms: "60",
      supplier_cost_atoms: "30",
    });

    await f.ledger.drain();
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      available_atoms: "99570",
      reserved_atoms: "0",
      spent_atoms: "430",
    });
    expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toEqual({
      balance_atoms: "999815",
      reserved_atoms: "0",
      spent_atoms: "185",
    });
    expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toEqual({
      balance_atoms: "999970",
      reserved_atoms: "0",
      spent_atoms: "30",
    });
    expect(await f.ledger.auditConservation()).toEqual({
      ok: true,
      unbalanced_journals: 0,
      broken_lots: 0,
      wallet_mismatches: 0,
      reservation_mismatches: 0,
      customer_ledger_mismatches: 0,
      supplier_ledger_mismatches: 0,
      open_holds: 0,
      unknown_holds: 0,
    });
  }));

test.each([
  ["200", "100", "200", "100"],
  ["137", "83", "219", "57"],
  ["219", "57", "137", "83"],
] as const)(
  "sweepTimedOutHolds detaches %s/%s while the %s/%s hold can settle",
  verifyLeaseDetachment,
);

function verifyLeaseDetachment(
  expiredCustomer: string,
  expiredSupplier: string,
  liveCustomer: string,
  liveSupplier: string,
) {
  return withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "sweep-detach-fund",
      amount_atoms: "100000",
      kind: "CASH",
    });

    const nodeLedger = createLedgerEngine(db, {
      enableLeases: true,
      leaseTtlMs: 30_000,
      leaseIdleReleaseMs: 30_000,
    });
    const workerLedger = createLedgerEngine(db, { enableLeases: false });

    try {
      const reqExpired = crypto.randomUUID();
      const attExpired = crypto.randomUUID();
      const reqLive = crypto.randomUUID();
      const attLive = crypto.randomUUID();
      const baseHold = {
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat" as const,
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "200",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "100",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      };
      const warmup = Array.from({ length: 8 }, () => ({
        request_id: crypto.randomUUID(),
        attempt_id: crypto.randomUUID(),
      }));
      await Promise.all(warmup.map((w) => nodeLedger.acquireHold({ ...baseHold, ...w })));
      await Promise.all(warmup.map((w) => nodeLedger.releaseHold(w.request_id)));

      const [h1, h2] = await Promise.all([
        nodeLedger.acquireHold({
          ...baseHold,
          request_id: reqExpired,
          attempt_id: attExpired,
          customer_atoms: expiredCustomer,
          supplier_atoms: expiredSupplier,
        }),
        nodeLedger.acquireHold({
          ...baseHold,
          request_id: reqLive,
          attempt_id: attLive,
          customer_atoms: liveCustomer,
          supplier_atoms: liveSupplier,
        }),
      ]);
      expect(h1.ok).toBe(true);
      expect(h2.ok).toBe(true);

      const [before] = await db`
        SELECT wallet_lease_id, supplier_lease_id, state
        FROM public.billing_holds WHERE request_id = ${reqExpired}
      `;
      expect(before?.state).toBe("HELD");
      expect(before?.wallet_lease_id).not.toBeNull();
      expect(before?.supplier_lease_id).not.toBeNull();

      const leaseBalances = async () => {
        const [row] = await db<{ wallet: string; supplier: string }[]>`
          SELECT w.remaining_atoms::text AS wallet, s.remaining_atoms::text AS supplier
          FROM public.wallet_leases w CROSS JOIN public.supplier_leases s
          WHERE w.id = ${before!.wallet_lease_id} AND s.id = ${before!.supplier_lease_id}
        `;
        return row!;
      };
      const reserved = await leaseBalances();

      await db`
        UPDATE public.billing_holds
        SET expires_at = now() - interval '1 second'
        WHERE request_id = ${reqExpired}
      `;

      const swept = await workerLedger.sweepTimedOutHolds(100);
      expect(swept).toBe(1);

      const [after] = await db`
        SELECT state, wallet_lease_id, supplier_lease_id, lot_allocations
        FROM public.billing_holds WHERE request_id = ${reqExpired}
      `;
      expect(after?.state).toBe("UNKNOWN");
      expect(after?.wallet_lease_id).toBeNull();
      expect(after?.supplier_lease_id).toBeNull();
      const allocs = (after?.lot_allocations ?? []) as { amount_atoms: string }[];
      const allocSum = allocs.reduce((s, a) => s + BigInt(a.amount_atoms), 0n);
      expect(allocSum).toBe(BigInt(expiredCustomer));
      const detached = await leaseBalances();
      expect(BigInt(reserved.wallet) - BigInt(detached.wallet)).toBe(BigInt(expiredCustomer));
      expect(BigInt(reserved.supplier) - BigInt(detached.supplier)).toBe(BigInt(expiredSupplier));
      expect(await workerLedger.sweepTimedOutHolds(1)).toBe(0);

      const liveCommit = await nodeLedger.commitTerminal({
        request_id: reqLive,
        billing_account_id: f.billingAccount.id,
        selected_attempt_id: attLive,
        channel_id: f.channelA.id,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: "30", output_tokens: "20" },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
      });
      expect(liveCommit).toMatchObject({
        ok: true,
        customer_atoms: "50",
        supplier_cost_atoms: "25",
      });

      expect(await workerLedger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 1,
      });

      const resolved = await workerLedger.resolveRequest({
        request_id: reqExpired,
        action: "RELEASE",
        reason: "verified_unused",
        actor: "ops",
      });
      expect(resolved.state).toBe("RELEASED");

      expect(await nodeLedger.markUnknown(reqExpired)).toBe(false);
      await nodeLedger.releaseIdleLeases();
      expect(await workerLedger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "99950",
        reserved_atoms: "0",
        spent_atoms: "50",
      });
      expect(await workerLedger.getSupplierBalance(f.accountA.id, "USD")).toEqual({
        balance_atoms: "999975",
        reserved_atoms: "0",
        spent_atoms: "25",
      });
      expect(await workerLedger.auditConservation()).toEqual({
        ok: true,
        unbalanced_journals: 0,
        broken_lots: 0,
        wallet_mismatches: 0,
        reservation_mismatches: 0,
        customer_ledger_mismatches: 0,
        supplier_ledger_mismatches: 0,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      await nodeLedger.drain();
      await workerLedger.drain();
    }
  });
}

test.each([199, 200, 201, 501])(
  "symptom: one Worker sweep leaves part of an expired backlog of %i behind",
  (backlog) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "worker-drain-fund",
        amount_atoms: "1000000",
        kind: "CASH",
      });

      const manualLimits = [1, 18, 100];
      const total = backlog + manualLimits.reduce((sum, limit) => sum + limit, 0);
      const base = {
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat" as const,
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "50",
        expires_at: new Date(Date.now() - 1000).toISOString(),
      };
      const acquired = await Promise.all(
        Array.from({ length: total }, () =>
          f.ledger.acquireHold({
            ...base,
            request_id: crypto.randomUUID(),
            attempt_id: crypto.randomUUID(),
          }),
        ),
      );
      expect(acquired.every((r) => r.ok)).toBe(true);

      let remaining = total;
      for (const limit of manualLimits) {
        expect(await f.ledger.sweepTimedOutHolds(limit)).toBe(limit);
        remaining -= limit;
        const [counts] = await db`SELECT
        count(*) FILTER (WHERE state = 'HELD')::int AS held,
        count(*) FILTER (WHERE state = 'UNKNOWN')::int AS unknown
        FROM public.billing_holds`;
        expect(counts).toEqual({ held: remaining, unknown: total - remaining });
      }
      const liveRequests = [crypto.randomUUID(), crypto.randomUUID()];
      for (const requestId of liveRequests) {
        expect(
          await f.ledger.acquireHold({
            ...base,
            request_id: requestId,
            attempt_id: crypto.randomUUID(),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
      }

      const worker = createWorkerRunner({
        db,
        sweepIntervalMs: 1200,
        maintenanceIntervalMs: 60_000,
        monitorIntervalMs: 60_000,
        partitionIntervalMs: 60_000,
      });
      await worker.start();
      try {
        const deadline = performance.now() + 3000;
        while (worker.status().last_successful_sweep === null && performance.now() < deadline) {
          await Bun.sleep(25);
        }
        expect(worker.status().last_successful_sweep).not.toBeNull();
        const audit = await f.ledger.auditConservation();
        expect(audit.ok).toBe(true);
        expect(audit.open_holds).toBe(liveRequests.length);
        expect(audit.unknown_holds).toBe(total);
        expect(worker.metrics()).toContain(`stg_worker_swept_holds_total ${backlog}\n`);
      } finally {
        await worker.stop();
      }
      expect(await f.ledger.sweepTimedOutHolds(1)).toBe(0);
      for (const [index, requestId] of liveRequests.entries()) {
        const activated = await db`UPDATE public.billing_holds SET expires_at = now()
        WHERE request_id = ${requestId} AND state = 'HELD' RETURNING request_id`;
        expect(activated).toHaveLength(1);
        expect(await f.ledger.sweepTimedOutHolds(index + 1)).toBe(1);
        expect(await f.ledger.sweepTimedOutHolds(index + 1)).toBe(0);
        expect(await f.ledger.releaseHold(requestId)).toBe(true);
      }
      await f.ledger.drain();
    }),
);

test.each([1, 3, 6])(
  "symptom: a stale lease owner settles a supplier attempt replaced %i times by another ledger engine",
  (switches) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const switchingLedger = createLedgerEngine(db, { batchWindowMs: 2, maxBatchSize: 64 });
      const replayLedger = createLedgerEngine(db, { batchWindowMs: 2, maxBatchSize: 64 });
      try {
        await f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          external_ref: "stale-lease-attempt-funding",
          amount_atoms: "100000",
          kind: "CASH",
        });
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        function acquire(requestId: string, attemptId: string) {
          return f.ledger.acquireHold({
            request_id: requestId,
            attempt_id: attemptId,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "",
            customer_atoms: "100",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "50",
            expires_at: expiresAt,
          });
        }
        const warmup = Array.from({ length: 16 }, () => crypto.randomUUID());
        const warmed = await Promise.all(warmup.map((id) => acquire(id, crypto.randomUUID())));
        expect(warmed.every((h) => h.ok)).toBe(true);
        await Promise.all(warmup.map((id) => f.ledger.releaseHold(id)));

        const requestId = crypto.randomUUID();
        const original = crypto.randomUUID();
        expect(await acquire(requestId, original)).toMatchObject({ ok: true });
        const leaseIds = () => db`
      SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
        const [before] = await leaseIds();
        expect(typeof before?.wallet_lease_id).toBe("string");
        expect(typeof before?.supplier_lease_id).toBe("string");
        const attempts = [original];
        for (let step = 0; step < switches; step++) {
          const next = crypto.randomUUID();
          expect(
            await switchingLedger.switchSupplierAttempt({
              request_id: requestId,
              failed_attempt_id: attempts.at(-1)!,
              failed_outcome: "FAILED",
              next_attempt_id: next,
              next_account_id: f.accountA.id,
              next_channel_id: f.channelA.id,
              next_currency: "USD",
              next_supplier_atoms: "50",
            }),
          ).toMatchObject({ ok: true });
          attempts.push(next);
          expect(await leaseIds()).toEqual([before]);
        }
        await switchingLedger.drain();

        const terminal = {
          request_id: requestId,
          selected_attempt_id: original,
          channel_id: f.channelA.id,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          usage: { input_tokens: String(10 + switches), output_tokens: "10" },
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE" as const,
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
        };
        const rejected = await Promise.all(
          attempts.slice(0, -1).map((id, index) =>
            (index % 2 === 0 ? f.ledger : replayLedger).commitTerminal({
              ...terminal,
              selected_attempt_id: id,
            }),
          ),
        );
        for (const result of rejected)
          expect(result).toMatchObject({ ok: false, code: "invalid_state" });
        expect(await leaseIds()).toEqual([before]);
        expect((await f.ledger.getWallet(f.billingAccount.id, "PTS"))?.spent_atoms).toBe("0");
        expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("0");

        const replacement = attempts.at(-1)!;
        const current = { ...terminal, selected_attempt_id: replacement };
        const settled = await Promise.all([
          f.ledger.commitTerminal(current),
          replayLedger.commitTerminal(current),
          replayLedger.commitTerminal(current),
        ]);
        const successful = settled.map((result) => {
          if (!result.ok) throw new Error(`Valid attempt settlement failed: ${result.code}`);
          return result;
        });
        expect(successful.map(({ replayed }) => replayed).sort()).toEqual([false, true, true]);
        for (const result of successful)
          expect(result).toMatchObject({
            ok: true,
            charge_id: successful[0]!.charge_id,
            customer_atoms: String(20 + switches),
            supplier_cost_atoms: String(Math.ceil((20 + switches) / 2)),
          });
        const billing = await createLedgerQueries(db).getRequestBilling(requestId);
        expect(
          billing.hold?.supplierHolds.map(({ attempt_id, state }) => [attempt_id, state]),
        ).toEqual(attempts.map((id) => [id, id === replacement ? "SETTLED" : "RELEASED"]));
        expect(billing.charge).toMatchObject({
          selectedAttemptId: replacement,
          usage: terminal.usage,
        });
        const [persisted] = await db`SELECT
        (SELECT count(*)::int FROM public.billing_charges WHERE request_id=${requestId}) AS charges,
        (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${requestId} AND kind='billing.settled') AS events`;
        expect(persisted).toEqual({ charges: 1, events: 1 });
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        await Promise.all([f.ledger.drain(), switchingLedger.drain(), replayLedger.drain()]);
      }
    }),
);

test.each(["release", "sweep"] as const)(
  "the timeout sweep and manual release return expired funds once with %s first",
  verifyReleaseOrder,
);

function verifyReleaseOrder(first: "release" | "sweep") {
  return withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const requestId = crypto.randomUUID();
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "sweep-race-fund",
      amount_atoms: "500",
      kind: "CASH",
    });
    const hold = await f.ledger.acquireHold({
      request_id: requestId,
      attempt_id: crypto.randomUUID(),
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "100",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "50",
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    expect(hold.ok).toBe(true);
    await db.unsafe(`
      CREATE FUNCTION pause_hold_transition() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(7369); RETURN NEW; END $$;
      CREATE TRIGGER pause_hold_transition AFTER UPDATE OF state ON public.billing_holds
        FOR EACH ROW WHEN (OLD.state = 'HELD' AND NEW.state IN ('RELEASED', 'UNKNOWN'))
        EXECUTE FUNCTION pause_hold_transition()
    `);
    async function waiterOf(pid: number) {
      const deadline = performance.now() + 2000;
      while (performance.now() < deadline) {
        const [waiting] = await db<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database()
          AND ${pid}::int = ANY(pg_blocking_pids(pid))
        `;
        if (waiting) return waiting.pid;
        await Bun.sleep(5);
      }
      throw new Error(`No hold transition waited for backend ${pid}`);
    }
    let release: Promise<boolean> | undefined;
    let sweep: Promise<number> | undefined;
    try {
      await db.begin(async (gate) => {
        const [owner] = await gate`SELECT pg_advisory_xact_lock(7369), pg_backend_pid() AS pid`;
        if (first === "release") {
          release = f.ledger.releaseHold(requestId);
          await waiterOf(owner!.pid);
          sweep = f.ledger.sweepTimedOutHolds();
          expect(await Promise.race([sweep, Bun.sleep(2000).then(() => null)])).toBe(0);
        } else {
          sweep = f.ledger.sweepTimedOutHolds();
          const sweeper = await waiterOf(owner!.pid);
          release = f.ledger.releaseHold(requestId);
          await waiterOf(sweeper);
        }
      });
      expect(await release).toBe(true);
      expect(await sweep).toBe(first === "release" ? 0 : 1);
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.sweepTimedOutHolds()).toBe(0);
      expect(await createLedgerQueries(db).getRequestBilling(requestId)).toMatchObject({
        hold: { state: "RELEASED" },
        charge: null,
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "500",
        reserved_atoms: "0",
        spent_atoms: "0",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        balance_atoms: "1000000",
        reserved_atoms: "0",
        spent_atoms: "0",
      });
    } finally {
      await Promise.allSettled([release, sweep]);
      await f.ledger.drain();
    }
  });
}
