import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { createLedgerEngine, fastUuid, type CommitTerminalInput } from "@gateway/ledger";
import { resolveSettlementLanes, walletLane } from "../../packages/ledger/src/funds.ts";
import { closeWalletLease } from "../../packages/ledger/src/lease-closure.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import {
  acquireReq,
  activeLeaseCounts,
  applyRolesSql,
  asRole,
  callAcquireRpc,
  callFastCommitRpc,
  CONSERVATION_CLEAN,
  createApiKeyRow,
  createManualLeases,
  fastEngine,
  fundAccount,
  pgArray,
  settleReq,
  triggerPgStatementTimeout,
  warmLeasedFast,
} from "./helpers/ledger-v5-helpers.ts";
import {
  acquireRpcArgs,
  createSupplierLeaseRow,
  createWalletLeaseRow,
  fastCommitArgs,
  supEntry,
} from "./helpers/ledger-v5-r2-helpers.ts";
import {
  runR4DuplicateRequestIdChecks,
  runR4LockOrderChecks,
  runR4ReleaseHoldFirstCallCheck,
  runR5ConcurrentFastAcquireRaceCheck,
  runR5ConcurrentTransactionalDuplicateCheck,
  runR5MixedCaseMaterializeCheck,
  runR5UntrackedDuplicatePreservesLeasesCheck,
  runR6MixedCaseCommitCheck,
} from "./helpers/ledger-v5-r4-helpers.ts";

function withTimeout<T>(promise: Promise<T>, label: string, ms = 8000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

function wrapDbForSqlFault(
  db: SQL,
  onQuery: (sqlText: string, args: unknown[]) => Promise<never> | null,
): SQL {
  const fragmentInfo = new WeakMap<object, { text: string; vals: string[] }>();
  return new Proxy(db, {
    apply(target, _thisArg, argArray: unknown[]) {
      const first = argArray[0];
      if (Array.isArray(first) && typeof first[0] === "string") {
        let text = first.join("?");
        const vals: string[] = [];
        for (let i = 1; i < argArray.length; i++) {
          const val = argArray[i];
          if (typeof val === "object" && val !== null) {
            const nested = fragmentInfo.get(val);
            if (nested) {
              text += " " + nested.text;
              vals.push(...nested.vals);
              continue;
            }
          }
          if (typeof val === "string" || Array.isArray(val)) vals.push(String(val));
        }
        const isRootSelect =
          first[0].trimStart().startsWith("SELECT") || first[0].trimStart().startsWith("WITH");
        if (isRootSelect) {
          const fault = onQuery(text, vals);
          if (fault) return fault;
        }
        const result = Reflect.apply(target, target, argArray) as unknown;
        if (typeof result === "object" && result !== null) {
          fragmentInfo.set(result, { text, vals });
        }
        return result;
      }
      return Reflect.apply(target, target, argArray);
    },
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function makeAsyncTaskCommit(
  f: Awaited<ReturnType<typeof seedFixture>>,
  req: { requestId: string; attemptId: string },
  acctId: string,
): CommitTerminalInput {
  return {
    request_id: req.requestId,
    billing_account_id: acctId,
    selected_attempt_id: req.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    billing_basis: "PROVIDER_USAGE",
    supplier_basis: "PROVIDER_USAGE",
    usage: { input_tokens: "10", output_tokens: "5" },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
    async_task: {
      id: crypto.randomUUID(),
      upstream_task_id: `task-${req.requestId}`,
      provider_plugin_id: null,
      result_json: {},
    },
  };
}

test("R3 #1 symptom: intra-batch duplicate request_id on unmaterialized leased_fast hold never deadlocks across normal and async_task mixes", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "r3-1");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const fastLedger = fastEngine(db, { batchWindowMs: 25, maxBatchSize: 16 });
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);

      const reqA = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(reqA.res.ok).toBe(true);
      const [hA] = await db<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${reqA.requestId}::uuid`;
      expect(hA!.n).toBe(0);
      const [a0, a1] = await withTimeout(
        Promise.all([
          settleReq(fastLedger, f, reqA, acctId, "10", "5"),
          settleReq(fastLedger, f, reqA, acctId, "10", "5"),
        ]),
        "R3 #1 [normal, normal]",
      );
      expect(a0.ok && a1.ok).toBe(true);
      if (a0.ok && a1.ok) {
        expect([a0.replayed, a1.replayed].sort()).toEqual([false, true]);
        expect(a0.charge_id).toBe(a1.charge_id);
      }

      const reqB = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(reqB.res.ok).toBe(true);
      const [b0, b1] = await withTimeout(
        Promise.all([
          settleReq(fastLedger, f, reqB, acctId, "10", "5"),
          fastLedger.commitTerminal(makeAsyncTaskCommit(f, reqB, acctId)),
        ]),
        "R3 #1 [normal, async_task]",
      );
      expect(b0.ok && b1.ok).toBe(true);
      if (b0.ok && b1.ok) {
        expect([b0.replayed, b1.replayed].sort()).toEqual([false, true]);
        expect(b0.charge_id).toBe(b1.charge_id);
      }

      const reqC = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(reqC.res.ok).toBe(true);
      const [c0, c1] = await withTimeout(
        Promise.all([
          fastLedger.commitTerminal(makeAsyncTaskCommit(f, reqC, acctId)),
          settleReq(fastLedger, f, reqC, acctId, "10", "5"),
        ]),
        "R3 #1 [async_task, normal]",
      );
      expect(c0.ok && c1.ok).toBe(true);
      if (c0.ok && c1.ok) {
        expect([c0.replayed, c1.replayed].sort()).toEqual([false, true]);
        expect(c0.charge_id).toBe(c1.charge_id);
      }

      const reqD = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(reqD.res.ok).toBe(true);
      const [d0, d1] = await withTimeout(
        Promise.all([
          settleReq(fastLedger, f, reqD, acctId, "10", "5", { provider_request_id: "prov-r3-1d" }),
          settleReq(fastLedger, f, reqD, acctId, "10", "5"),
        ]),
        "R3 #1 [direct, normal]",
      );
      expect(d0.ok && d1.ok).toBe(true);
      if (d0.ok && d1.ok) {
        expect([d0.replayed, d1.replayed].sort()).toEqual([false, true]);
        expect(d0.charge_id).toBe(d1.charge_id);
      }

      const charges = await db<{ request_id: string; n: number }[]>`
        SELECT request_id::text, count(*)::int AS n FROM public.billing_charges
        WHERE request_id = ANY(${[reqA.requestId, reqB.requestId, reqC.requestId, reqD.requestId]}::uuid[])
        GROUP BY request_id
      `;
      expect(charges).toHaveLength(4);
      expect(charges.every((r) => r.n === 1)).toBe(true);
    } finally {
      await withTimeout(fastLedger.drain(), "R3 #1 drain");
    }
    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R3 #2 symptom: non-retryable fast commit failure and throwing PG checks in ensureMaterialized never return false ok or leak inFlightHolds", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "r3-2");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    const failFastRpcFor = new Set<string>();
    const failChargeCheckFor = new Set<string>();
    const failHoldCheckFor = new Set<string>();
    const timeoutAcquireFor = new Set<string>();
    const wrappedDb = wrapDbForSqlFault(db, (sqlText, args) => {
      const joined = args
        .map((v) => (typeof v === "string" || Array.isArray(v) ? String(v) : ""))
        .join(" ");
      if (sqlText.includes("commit_leased_fast_batch")) {
        for (const id of failFastRpcFor) {
          if (joined.includes(id)) {
            failFastRpcFor.delete(id);
            return Promise.reject(Object.assign(new Error("r3-2-fast-fatal"), { errno: "08006" }));
          }
        }
      }
      if (sqlText.includes("FROM public.billing_charges") && sqlText.includes("AS found")) {
        for (const id of failChargeCheckFor) {
          if (joined.includes(id)) {
            failChargeCheckFor.delete(id);
            return Promise.reject(
              Object.assign(new Error("r3-2-charge-08006"), { errno: "08006" }),
            );
          }
        }
      }
      if (sqlText.includes("FROM public.billing_holds") && sqlText.includes("AS found")) {
        for (const id of failHoldCheckFor) {
          if (joined.includes(id)) {
            failHoldCheckFor.delete(id);
            return Promise.reject(Object.assign(new Error("r3-2-hold-08006"), { errno: "08006" }));
          }
        }
      }
      if (sqlText.includes("public.acquire_leased_holds(")) {
        for (const id of timeoutAcquireFor) {
          if (joined.includes(id)) {
            timeoutAcquireFor.delete(id);
            return triggerPgStatementTimeout(db);
          }
        }
      }
      return null;
    });

    const fastLedger = fastEngine(wrappedDb, {
      batchWindowMs: 2,
      maxBatchSize: 16,
      leaseIdleReleaseMs: 150,
    });
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);

      const req1 = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(req1.res.ok).toBe(true);
      failFastRpcFor.add(req1.requestId);
      await expect(settleReq(fastLedger, f, req1, acctId, "5", "5")).rejects.toThrow(
        "r3-2-fast-fatal",
      );
      await expect(
        fastLedger.rememberProviderRequestId(req1.requestId, req1.attemptId, "prov-1"),
      ).rejects.toThrow(/Fast hold was released and cannot be materialized/);
      expect(await fastLedger.markUnknown(req1.requestId)).toBe(false);

      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const req2 = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(req2.res.ok).toBe(true);
      failChargeCheckFor.add(req2.requestId);
      await expect(
        fastLedger.rememberProviderRequestId(req2.requestId, req2.attemptId, "prov-2"),
      ).rejects.toThrow("r3-2-charge-08006");
      await expect(
        fastLedger.rememberProviderRequestId(req2.requestId, req2.attemptId, "prov-2"),
      ).rejects.toThrow(/Fast hold was released and cannot be materialized/);

      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const req3 = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(req3.res.ok).toBe(true);
      timeoutAcquireFor.add(req3.requestId);
      failHoldCheckFor.add(req3.requestId);
      await expect(
        fastLedger.rememberProviderRequestId(req3.requestId, req3.attemptId, "prov-3"),
      ).rejects.toThrow("r3-2-hold-08006");
      await expect(
        fastLedger.rememberProviderRequestId(req3.requestId, req3.attemptId, "prov-3"),
      ).rejects.toThrow(/Fast hold was released and cannot be materialized/);

      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const req4 = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(req4.res.ok).toBe(true);
      const [activeWl] = await db<{ id: string; wallet_id: string }[]>`
        SELECT id::text, wallet_id::text FROM public.wallet_leases WHERE state = 'ACTIVE' LIMIT 1
      `;
      const [activeSl] = await db<{ id: string }[]>`
        SELECT id::text FROM public.supplier_leases WHERE state = 'ACTIVE' LIMIT 1
      `;
      const [rpcOut] = await callFastCommitRpc(
        db,
        fastCommitArgs(
          f,
          {
            acctId,
            walletId: activeWl!.wallet_id,
            wlId: activeWl!.id,
            slId: activeSl!.id,
            expiresAt,
          },
          "20",
          "10",
          req4.requestId,
          req4.attemptId,
        ),
      );
      expect(rpcOut?.res?.fast).toBe(true);
      await expect(
        fastLedger.rememberProviderRequestId(req4.requestId, req4.attemptId, "prov-4"),
      ).rejects.toThrow(/Request already settled/);
      await expect(
        fastLedger.rememberProviderRequestId(req4.requestId, req4.attemptId, "prov-4"),
      ).rejects.toThrow(/Request already settled/);
      expect(await fastLedger.releaseHold(req4.requestId)).toBe(false);

      const deadline = Date.now() + 5000;
      let counts = await activeLeaseCounts(db);
      while ((counts.wallet > 0 || counts.supplier > 0) && Date.now() < deadline) {
        await Bun.sleep(50);
        counts = await activeLeaseCounts(db);
      }
      expect(counts).toEqual({ wallet: 0, supplier: 0 });
    } finally {
      await fastLedger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R3 #3 symptom: prune_ledger_hot_tables preserves conversation_v1 holds and open_settled_delivery_review rejects CONVERSATION_INCOMPLETE", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    const credit = await fundAccount(f, acctId, "r3-3");
    const oldTs = new Date(Date.now() - 86_400_000 * 60).toISOString();

    const hDeliveryWrite = fastUuid();
    const hMeteringSeq = fastUuid();
    const hDeadline = fastUuid();
    const hDecision = fastUuid();
    const hOperation = fastUuid();
    const hPrunable = fastUuid();

    await db`
      INSERT INTO public.billing_holds (
        request_id, billing_account_id, wallet_id, operation, model, fingerprint,
        held_atoms, credit_atoms, lot_allocations, supplier_holds, state,
        expires_at, created_at, closed_at, delivery_write, metering_sequence, customer_deadline_at
      ) VALUES
        (${hDeliveryWrite}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-dw',
          0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz,
          '{"write_result":"completed"}'::jsonb, 0, NULL),
        (${hMeteringSeq}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-ms',
          0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz,
          NULL, 2, NULL),
        (${hDeadline}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-dl',
          0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz,
          NULL, 0, ${oldTs}::timestamptz),
        (${hDecision}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-dec',
          0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz,
          NULL, 0, NULL),
        (${hOperation}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-op',
          0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz,
          NULL, 0, NULL),
        (${hPrunable}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-ok',
          0, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz,
          NULL, 0, NULL)
    `;
    await db`
      INSERT INTO public.billing_metering_decisions (request_id, sequence, attempt_id, decision)
      VALUES (${hDecision}::uuid, 1, ${crypto.randomUUID()}::uuid, '{"state":"SETTLED"}'::jsonb)
    `;
    await db`
      INSERT INTO public.billing_metering_operations (
        request_id, operation_id, actor, action, evidence_ref, expected_sequence, payload, result
      ) VALUES (
        ${hOperation}::uuid, ${crypto.randomUUID()}::uuid, 'auditor', 'SETTLE', 'ev-r3-3', 1, '{}'::jsonb, 'SETTLED'
      )
    `;

    const [pruned] = await db<{ res: { pruned_holds: number } }[]>`
      SELECT public.prune_ledger_hot_tables(now(), now(), now(), 100) AS res
    `;
    expect(pruned!.res.pruned_holds).toBe(1);
    const remaining = (
      await db<{ request_id: string }[]>`SELECT request_id::text FROM public.billing_holds`
    )
      .map((r) => r.request_id)
      .toSorted();
    expect(remaining).toEqual(
      [hDeliveryWrite, hMeteringSeq, hDeadline, hDecision, hOperation].toSorted(),
    );

    await expect(
      db`SELECT public.open_settled_delivery_review(${hDeliveryWrite}::uuid, '{"reason":"CONVERSATION_INCOMPLETE"}'::jsonb)`,
    ).rejects.toMatchObject({ errno: "22023" });
  });
});

test("R3 #4 symptom: concurrent 3-way mix of inference_risk_limits SRE, leased fast/acquire, commit_leased_batch, releaseHold, and closeWalletLease never deadlocks with 40P01", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await applyRolesSql(db);
    const acctId = f.billingAccount.id;
    const credit = await fundAccount(f, acctId, "r3-4", "2000000", "2000000");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const keyId = await createApiKeyRow(db, acctId, "r3-4-key", null);
    const nodeId = `node-${crypto.randomUUID()}`;
    const { wlId, slId } = await createManualLeases(
      db,
      nodeId,
      credit.wallet_id,
      credit.lot_id,
      f.accountA.id,
      "200000",
      "200000",
      expiresAt,
    );
    const extraWls = await Promise.all(
      Array.from({ length: 4 }, () =>
        createWalletLeaseRow(db, nodeId, credit.wallet_id, credit.lot_id, "5000", expiresAt),
      ),
    );
    const base = {
      nodeId,
      acctId,
      walletId: credit.wallet_id,
      apiKeyId: keyId,
      wlId,
      slId,
      expiresAt,
    };

    const seedHolds = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const reqId = fastUuid();
        const attId = crypto.randomUUID();
        const [out] = await callAcquireRpc(db, acquireRpcArgs(f, base, "100", reqId, attId));
        expect(out!.admitted).toEqual([reqId]);
        return { reqId, attId };
      }),
    );

    const deadlocks: unknown[] = [];
    const checkErr = (err: unknown) => {
      if ((err as { errno?: string })?.errno === "40P01") deadlocks.push(err);
      else throw err;
    };

    const workers: Promise<unknown>[] = [];
    for (let i = 0; i < 6; i++) {
      workers.push(
        db
          .begin(async (tx) => {
            await tx`
              INSERT INTO public.inference_risk_limits (
                scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms, cost_since
              ) VALUES ('BILLING_ACCOUNT', ${acctId}, 'USD', 'ENFORCE', 99999999, 99999999, now())
              ON CONFLICT (scope, scope_id, currency)
              DO UPDATE SET max_exposure_atoms = public.inference_risk_limits.max_exposure_atoms + 1
            `;
          })
          .catch(checkErr),
      );
      workers.push(
        asRole(
          db,
          "stg_data",
          (tx) =>
            tx`
            WITH locked_keys AS MATERIALIZED (
              SELECT id FROM public.api_keys WHERE id = ${keyId}::uuid FOR SHARE
            )
            SELECT (SELECT count(*) FROM locked_keys), public.acquire_leased_holds(
              ${nodeId}, ${pgArray([wlId])}::uuid[], ${pgArray([slId])}::uuid[],
              ${pgArray([fastUuid()])}::uuid[], ${pgArray([acctId])}::uuid[], ${pgArray([credit.wallet_id])}::uuid[],
              ${pgArray([keyId])}::uuid[], ${pgArray([null])}::uuid[], ${pgArray([null])}::numeric[], ${pgArray([null])}::numeric[],
              ${pgArray(["chat"])}::text[], ${pgArray(["gpt-4o"])}::text[], ${pgArray(["fp-r3-4"])}::text[],
              ${pgArray(["25"])}::numeric[], ${pgArray([JSON.stringify([supEntry(f.accountA.id, f.channelA.id, crypto.randomUUID(), "HELD", "25")])])}::text[],
              ${pgArray([wlId])}::uuid[], ${pgArray([slId])}::uuid[], ${pgArray([expiresAt])}::timestamptz[], ${pgArray([null])}::text[]
            ) AS admitted
          `,
        ).catch(checkErr),
      );
      workers.push(
        asRole(db, "stg_data", (tx) =>
          callFastCommitRpc(tx, fastCommitArgs(f, base, "20", "10")),
        ).catch(checkErr),
      );
    }
    for (let i = 0; i < 4; i++) {
      const h = seedHolds[i]!;
      const nowIso = new Date().toISOString();
      const renewIso = new Date(Date.now() + 10_000).toISOString();
      const n = pgArray([null]);
      workers.push(
        asRole(
          db,
          "stg_data",
          (tx) => tx`
            SELECT public.commit_leased_batch(
              ${pgArray([crypto.randomUUID()])}::uuid[], ${pgArray([crypto.randomUUID()])}::uuid[], ${pgArray([h.reqId])}::uuid[],
              ${pgArray([acctId])}::uuid[], ${pgArray([credit.wallet_id])}::uuid[], ${pgArray([keyId])}::uuid[],
              ${n}::uuid[], ${n}::numeric[], ${n}::numeric[],
              ${pgArray([wlId])}::uuid[], ${pgArray([slId])}::uuid[], ${pgArray([h.attId])}::uuid[], ${pgArray([f.channelA.id])}::uuid[],
              ${pgArray(["gpt-4o"])}::text[], ${pgArray(["chat"])}::text[], ${pgArray(["PTS"])}::text[],
              ${pgArray([f.flatBillingPrice.id])}::uuid[], ${pgArray([f.costPrice.id])}::uuid[],
              ${pgArray(['{"input_tokens":"1","output_tokens":"1"}'])}::text[], ${pgArray(["0".repeat(64)])}::text[],
              ${pgArray(["20"])}::numeric[], ${pgArray(["10"])}::numeric[],
              ${pgArray(["USD"])}::text[], ${pgArray(["[]"])}::text[], ${pgArray(["CHARGE_CUSTOMER"])}::text[],
              ${expiresAt}::timestamptz, ${renewIso}::timestamptz, ${nowIso}::timestamptz, false, ${pgArray(["false"])}::boolean[]
            )
          `,
        ).catch(checkErr),
      );
      workers.push(f.ledger.releaseHold(seedHolds[4 + i]!.reqId).catch(checkErr));
      workers.push(closeWalletLease(db, extraWls[i]!, false).catch(checkErr));
    }

    await withTimeout(Promise.all(workers), "R3 #4 3-way concurrency mix", 15_000);
    expect(deadlocks).toEqual([]);
    await db`DELETE FROM public.inference_risk_limits`;
    const openRows = await db<{ request_id: string }[]>`
      SELECT request_id::text FROM public.billing_holds WHERE state = 'HELD'
    `;
    for (const r of openRows) await f.ledger.releaseHold(r.request_id);
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R3 #5 symptom: acquire_leased_holds and hold-acquisition isolate mixed-lease wallet overflow and mixed-case api_key_id from healthy shared supplier leases", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctA = f.billingAccount.id;
    const strictLanes = resolveSettlementLanes("strict");
    const targetLane = walletLane(acctA, strictLanes);
    let acctB = crypto.randomUUID();
    for (let i = 0; i < 256 && walletLane(acctB, strictLanes) !== targetLane; i++) {
      acctB = crypto.randomUUID();
    }
    expect(walletLane(acctB, strictLanes)).toBe(targetLane);
    await f.catalog.upsertBillingAccount({
      id: acctB,
      name: "r3-5-same-lane-b",
      currency: "PTS",
      rpm: 1000,
      tpm: 100000,
      concurrency: 100,
    });

    const creditA = await fundAccount(f, acctA, "r3-5-a", "500000", "500000");
    const creditB = await f.ledger.creditWallet({
      billing_account_id: acctB,
      currency: "PTS",
      external_ref: "r3-5-b-cash",
      amount_atoms: "500000",
      kind: "CASH",
    });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const nodeId = `node-${crypto.randomUUID()}`;

    const wlA = await createWalletLeaseRow(
      db,
      nodeId,
      creditA.wallet_id,
      creditA.lot_id,
      "500",
      expiresAt,
    );
    const wlB = await createWalletLeaseRow(
      db,
      nodeId,
      creditB.wallet_id,
      creditB.lot_id,
      "50",
      expiresAt,
    );
    const slShared = await createSupplierLeaseRow(db, nodeId, f.accountA.id, "150", expiresAt);

    const healthyReq = fastUuid();
    const overflowReq = fastUuid();
    const negReq = fastUuid();
    const n4 = pgArray([null, null, null, null]);
    const sh100 = () =>
      JSON.stringify([supEntry(f.accountA.id, f.channelA.id, crypto.randomUUID(), "HELD", "100")]);
    const [mixedOut] = await db<{ admitted: string[] }[]>`
      SELECT public.acquire_leased_holds(
        ${nodeId},
        ${pgArray([wlA, wlB])}::uuid[],
        ${pgArray([slShared])}::uuid[],
        ${pgArray([healthyReq, overflowReq, healthyReq, negReq])}::uuid[],
        ${pgArray([acctA, acctB, acctA, acctA])}::uuid[],
        ${pgArray([creditA.wallet_id, creditB.wallet_id, creditA.wallet_id, creditA.wallet_id])}::uuid[],
        ${n4}::uuid[], ${n4}::uuid[], ${n4}::numeric[], ${n4}::numeric[],
        ${pgArray(["chat", "chat", "chat", "chat"])}::text[],
        ${pgArray(["gpt-4o", "gpt-4o", "gpt-4o", "gpt-4o"])}::text[],
        ${pgArray(["fp-0", "fp-1", "fp-2", "fp-3"])}::text[],
        ${pgArray(["100", "100", "100", "-1"])}::numeric[],
        ${pgArray([sh100(), sh100(), sh100(), sh100()])}::text[],
        ${pgArray([wlA, wlB, wlA, wlA])}::uuid[],
        ${pgArray([slShared, slShared, slShared, slShared])}::uuid[],
        ${pgArray([expiresAt, expiresAt, expiresAt, expiresAt])}::timestamptz[],
        ${n4}::text[]
      ) AS admitted
    `;
    expect(mixedOut!.admitted).toEqual([healthyReq]);

    const [dupOut] = await callAcquireRpc(db, {
      nodeId,
      wlId: wlA,
      slId: slShared,
      requestId: healthyReq,
      billingAccountId: acctA,
      walletId: creditA.wallet_id,
      accountId: f.accountA.id,
      channelId: f.channelA.id,
      atoms: "50",
      supplierAtoms: "20",
      expiresAt,
    });
    expect(dupOut!.admitted).toEqual([]);
    expect(await f.ledger.releaseHold(healthyReq)).toBe(true);
    expect(await closeWalletLease(db, wlA, false)).toBe(true);
    expect(await closeWalletLease(db, wlB, false)).toBe(true);
    await db`UPDATE public.supplier_leases SET expires_at = now() - interval '1 second' WHERE id = ${slShared}::uuid`;
    await f.ledger.sweepExpiredLeases(10);

    const keyA = await createApiKeyRow(db, acctA, "r3-5-mixed-case", null);
    const engine = createLedgerEngine(db, {
      batchWindowMs: 25,
      maxBatchSize: 16,
      reservationMode: "strict",
      leaseIdleReleaseMs: 60_000,
      leaseTtlMs: 60_000,
    });
    try {
      await warmLeasedFast(engine, f, acctA, expiresAt);
      await warmLeasedFast(engine, f, acctB, expiresAt);
      const [slBefore] = await db<{ id: string }[]>`
        SELECT id::text FROM public.supplier_leases WHERE state = 'ACTIVE'
      `;
      expect(slBefore).toBeDefined();
      expect(await activeLeaseCounts(db)).toEqual({ wallet: 2, supplier: 1 });

      await db`UPDATE public.wallets SET manual_frozen = true, freeze_reason = 'MANUAL' WHERE billing_account_id = ${acctB}::uuid`;
      const [resA1, resA2, resB] = await Promise.all([
        acquireReq(engine, f, acctA, expiresAt, { api_key_id: keyA.toLowerCase() }),
        acquireReq(engine, f, acctA, expiresAt, { api_key_id: keyA.toUpperCase() }),
        acquireReq(engine, f, acctB, expiresAt),
      ]);
      expect(resA1.res.ok && resA2.res.ok).toBe(true);
      expect(resB.res.ok).toBe(false);
      if (!resB.res.ok) expect(resB.res.code).toBe("wallet_frozen");

      const holdSlRows = await db<{ request_id: string; supplier_lease_id: string | null }[]>`
        SELECT request_id::text, supplier_lease_id::text FROM public.billing_holds
        WHERE request_id IN (${resA1.requestId}::uuid, ${resA2.requestId}::uuid)
      `;
      expect(holdSlRows).toHaveLength(2);
      expect(holdSlRows.every((r) => r.supplier_lease_id === slBefore!.id)).toBe(true);

      const resA3 = await acquireReq(engine, f, acctA, expiresAt);
      expect(resA3.res.ok).toBe(true);
      const [a3Hold] = await db<{ supplier_lease_id: string | null }[]>`
        SELECT supplier_lease_id::text FROM public.billing_holds WHERE request_id = ${resA3.requestId}::uuid
      `;
      expect(a3Hold!.supplier_lease_id).toBe(slBefore!.id);

      await db`UPDATE public.wallets SET manual_frozen = false, freeze_reason = NULL WHERE billing_account_id = ${acctB}::uuid`;
      expect(await engine.releaseHold(resA1.requestId)).toBe(true);
      expect(await engine.releaseHold(resA2.requestId)).toBe(true);
      expect(await engine.releaseHold(resA3.requestId)).toBe(true);
    } finally {
      await engine.drain();
    }
    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R4 #1 symptom: concurrent 3-way mix of inference_risk_limits SRE, leased fast/batch commits, releaseHold, closeWalletLease, reconciliation, delivery, and supplier adjustment never deadlocks with 40P01", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR4LockOrderChecks(db, f, f.billingAccount.id);
  });
});

test("R4 #2 symptom: concurrent duplicate request_id in strict batch and leased_fast admits exactly once without overwriting leasedHolds or leaking leases", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR4DuplicateRequestIdChecks(db, f, f.billingAccount.id);
  });
});

test("R4 #3 symptom: first releaseHold on unmaterialized leased_fast hold when materializeHold fails persists diagnostics and returns true", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR4ReleaseHoldFirstCallCheck(db, f, f.billingAccount.id);
  });
});

test("R5 #1 symptom: concurrent acquireHold racing runFastHoldBatch and leased_fast admitUnmaterialized never overwrites leasedHolds or leaks inFlightHolds", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR5ConcurrentFastAcquireRaceCheck(db, f, f.billingAccount.id);
  });
});

test("R5 #2 symptom: uppercase/mixed-case UUID on unmaterialized leased_fast hold materializes cleanly without retiring healthy leases and deduplicates concurrent ensureMaterialized", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR5MixedCaseMaterializeCheck(db, f, f.billingAccount.id);
  });
});

test("R5 #3 symptom: concurrent transactional acquireHold batches carrying the same request_id return clean idempotency_conflict without aborting sibling items with 23505", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR5ConcurrentTransactionalDuplicateCheck(db, f, f.billingAccount.id);
  });
});

test("R5 #4 symptom: untracked duplicate request_id with null idempotency_key rejected by acquire_leased_holds never retires healthy active leases", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR5UntrackedDuplicatePreservesLeasesCheck(db, f, f.billingAccount.id);
  });
});

test("R6 symptom: mixed-case intra-batch commitTerminal deduplicates unmaterialized and materialized holds without deadlock or lease retirement", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await runR6MixedCaseCommitCheck(db, f, f.billingAccount.id);
  });
});
