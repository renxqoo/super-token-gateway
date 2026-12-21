import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { DomainError } from "@gateway/kernel";
import {
  createLedgerEngine,
  createLedgerQueries,
  fastUuid,
  getApiKeySpend,
  type ChargeSettlementBasis,
} from "@gateway/ledger";
import { pullOutboxBatch } from "../../apps/console-api/src/outbox-consumer.ts";
import type { ConsoleDrizzle } from "../../apps/console-api/src/db/schema.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import {
  acquireReq,
  activeLeaseCounts,
  applyRolesSql,
  callAcquireRpc,
  callFastCommitRpc,
  CONSERVATION_CLEAN,
  createApiKeyRow,
  createManualLeases,
  fastEngine,
  fundAccount,
  settleReq,
  triggerPgStatementTimeout,
  warmLeasedFast,
  withRoleConnection,
  wrapDbForAcquireFault,
} from "./helpers/ledger-v5-helpers.ts";
import {
  acquireRpcArgs,
  acquireTwoWithExistingIdempotencyKey,
  createMalformedOutboxGateway,
  fastCommitArgs,
  insertRiskLimit,
  readArchivedChargeBasis,
  runC1RiskPolicyMix,
  runDeterministicKeyLockCheck,
  runH5LoggingScenarios,
  runLeasedInterleavingCase,
  seedPruneEvidenceFixtures,
} from "./helpers/ledger-v5-r2-helpers.ts";

test("C1 symptom: concurrent commit_leased_fast_batch and acquire_leased_holds cannot overcommit lease or deadlock with risk policy lock", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    const credit = await fundAccount(f, acctId, "c1", "500000", "500000");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const nodeId = `node-${crypto.randomUUID()}`;
    const { wlId, slId } = await createManualLeases(
      db,
      nodeId,
      credit.wallet_id,
      credit.lot_id,
      f.accountA.id,
      "1000",
      "1000",
      expiresAt,
    );
    const base1 = { nodeId, acctId, walletId: credit.wallet_id, wlId, slId, expiresAt };
    const holdReqId = fastUuid();
    const [acqRes, fastRes] = await Promise.all([
      callAcquireRpc(db, acquireRpcArgs(f, base1, "700", holdReqId)),
      callFastCommitRpc(db, fastCommitArgs(f, base1, "600", "600")),
    ]);
    const holdAdmitted = (acqRes[0]?.admitted ?? []).includes(holdReqId);
    const fastCommitted = Boolean(fastRes[0]?.res?.fast);
    expect(holdAdmitted && fastCommitted).toBe(false);
    expect(holdAdmitted || fastCommitted).toBe(true);

    const [leaseCheck] = await db<{ remaining: string; open_sum: string }[]>`
      SELECT l.remaining_atoms::text AS remaining,
        coalesce((SELECT sum(h.held_atoms) FROM public.billing_holds h WHERE h.wallet_lease_id = l.id AND h.state IN ('HELD','UNKNOWN')), 0)::text AS open_sum
      FROM public.wallet_leases l WHERE l.id = ${wlId}::uuid
    `;
    expect(BigInt(leaseCheck!.open_sum) <= BigInt(leaseCheck!.remaining)).toBe(true);

    const { wlId: wl2, slId: sl2 } = await createManualLeases(
      db,
      nodeId,
      credit.wallet_id,
      credit.lot_id,
      f.accountA.id,
      "200000",
      "200000",
      expiresAt,
    );
    const base2 = { nodeId, acctId, walletId: credit.wallet_id, wlId: wl2, slId: sl2, expiresAt };
    expect(await runC1RiskPolicyMix(db, f, base2)).toHaveLength(18);
    await db`DELETE FROM public.inference_risk_limits`;
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  });
});

test("C2 symptom: refundCharge and adjustCharge succeed on holdless leased_fast charges and pruned strict charges", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "c2");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const fastLedger = fastEngine(db);
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const fastReq = await acquireReq(fastLedger, f, acctId, expiresAt);
      const fastCommit = await settleReq(fastLedger, f, fastReq, acctId, "40", "30");
      expect(fastCommit.ok).toBe(true);
      if (!fastCommit.ok) throw new Error(fastCommit.message);

      const [holdForFast] = await db<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${fastReq.requestId}::uuid`;
      expect(holdForFast!.n).toBe(0);
      expect(
        (
          await fastLedger.refundCharge({
            charge_id: fastCommit.charge_id,
            external_ref: "c2-fast-refund",
            amount_atoms: "20",
            reason: "partial fast refund",
          })
        ).refunded_atoms,
      ).toBe("20");
      expect(
        (
          await fastLedger.adjustCharge({
            charge_id: fastCommit.charge_id,
            external_ref: "c2-fast-adj-pos",
            delta_atoms: "15",
            reason: "positive fast adjust",
          })
        ).delta_atoms,
      ).toBe("15");
      expect(
        (
          await fastLedger.adjustCharge({
            charge_id: fastCommit.charge_id,
            external_ref: "c2-fast-adj-neg",
            delta_atoms: "-10",
            reason: "negative fast adjust",
          })
        ).delta_atoms,
      ).toBe("-10");

      const strictReq = await acquireReq(f.ledger, f, acctId, expiresAt, {
        idempotency_key: "c2-strict-key",
      });
      const strictCommit = await settleReq(f.ledger, f, strictReq, acctId, "40", "30");
      expect(strictCommit.ok).toBe(true);
      if (!strictCommit.ok) throw new Error(strictCommit.message);

      await db`UPDATE public.billing_holds SET idempotency_key = NULL, closed_at = now() - interval '60 days', created_at = now() - interval '60 days' WHERE request_id = ${strictReq.requestId}::uuid`;
      const [pruned] = await db<
        { res: { pruned_holds: number } }[]
      >`SELECT public.prune_ledger_hot_tables(now(), now(), now(), 100) AS res`;
      expect(pruned!.res.pruned_holds).toBeGreaterThanOrEqual(1);
      expect(
        (
          await f.ledger.refundCharge({
            charge_id: strictCommit.charge_id,
            external_ref: "c2-pruned-refund",
            amount_atoms: "25",
            reason: "refund after prune",
          })
        ).refunded_atoms,
      ).toBe("25");
      expect(
        (
          await f.ledger.adjustCharge({
            charge_id: strictCommit.charge_id,
            external_ref: "c2-pruned-adj",
            delta_atoms: "12",
            reason: "adjust after prune",
          })
        ).delta_atoms,
      ).toBe("12");
    } finally {
      await fastLedger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("C3 symptom: concurrent releaseHold vs commitTerminal and already-settled fallback never double-mutate leases or leave orphan HELD holds", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "c3");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const fastLedger = fastEngine(db, { batchWindowMs: 1, maxBatchSize: 16 });
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      for (let round = 0; round < 10; round++) {
        const req = await acquireReq(fastLedger, f, acctId, expiresAt);
        expect(req.res.ok).toBe(true);
        const [released, committed] = await Promise.all([
          fastLedger.releaseHold(req.requestId),
          settleReq(fastLedger, f, req, acctId, "2", "1"),
        ]);
        expect(released && committed.ok).toBe(false);
        const [chCount] = await db<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.billing_charges WHERE request_id = ${req.requestId}::uuid
        `;
        if (committed.ok) {
          expect(chCount!.n).toBe(1);
          expect(await fastLedger.releaseHold(req.requestId)).toBe(false);
        } else {
          expect(chCount!.n).toBe(0);
          expect(released).toBe(true);
        }
      }

      const preSettled = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(preSettled.res.ok).toBe(true);
      const [activeWl] = await db<{ id: string; wallet_id: string }[]>`
        SELECT id::text, wallet_id::text FROM public.wallet_leases WHERE state = 'ACTIVE' LIMIT 1
      `;
      const [activeSl] = await db<{ id: string; node_id: string }[]>`
        SELECT id::text, node_id FROM public.supplier_leases WHERE state = 'ACTIVE' LIMIT 1
      `;
      const base = {
        nodeId: activeSl!.node_id,
        acctId,
        walletId: activeWl!.wallet_id,
        wlId: activeWl!.id,
        slId: activeSl!.id,
        expiresAt,
      };
      const [rpcOut] = await callFastCommitRpc(
        db,
        fastCommitArgs(f, base, "40", "15", preSettled.requestId, preSettled.attemptId),
      );
      expect(rpcOut?.res?.fast).toBe(true);
      const [reAcq] = await callAcquireRpc(
        db,
        acquireRpcArgs(f, base, "40", preSettled.requestId, preSettled.attemptId),
      );
      expect(reAcq!.admitted).toEqual([]);

      const replayed = await settleReq(fastLedger, f, preSettled, acctId, "4", "3", {
        provider_request_id: "force-materialize-replay",
      });
      expect(replayed.ok).toBe(true);
      if (replayed.ok) expect(replayed.replayed).toBe(true);
      const [orphanHolds] = await db<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${preSettled.requestId}::uuid
      `;
      expect(orphanHolds!.n).toBe(0);
    } finally {
      await fastLedger.drain();
    }
    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("H1 symptom: prune_ledger_hot_tables rejects future cutoffs and preserves enterprise, overrun, resolved, and open-hold evidence", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    const credit = await fundAccount(f, acctId, "h1");
    const future = new Date(Date.now() + 600_000).toISOString();
    const past = new Date(Date.now() - 120_000).toISOString();
    for (const cutoffs of [
      [future, past, past],
      [past, future, past],
      [past, past, future],
    ] as const) {
      let errno = "";
      try {
        await db`SELECT * FROM public.prune_ledger_hot_tables(${cutoffs[0]}::timestamptz, ${cutoffs[1]}::timestamptz, ${cutoffs[2]}::timestamptz, 10)`;
      } catch (err) {
        errno = (err as { errno?: string }).errno ?? "";
      }
      expect(errno).toBe("22023");
    }

    const oldTs = new Date(Date.now() - 86_400_000 * 60).toISOString();
    const ids = await seedPruneEvidenceFixtures(db, acctId, credit.wallet_id, oldTs);
    const [res] = await db<{ res: { pruned_holds: number; pruned_request_logs: number } }[]>`
      SELECT public.prune_ledger_hot_tables(now(), now(), now(), 100) AS res
    `;
    expect(res!.res.pruned_holds).toBe(1);
    expect(res!.res.pruned_request_logs).toBe(1);

    const remainingHolds = (
      await db<{ request_id: string }[]>`SELECT request_id::text FROM public.billing_holds`
    ).map((r) => r.request_id);
    expect(remainingHolds).toEqual(
      expect.arrayContaining([
        ids.reviewedId,
        ids.resolvedSecondaryId,
        ids.enterpriseHoldId,
        ids.custOverrunId,
        ids.openHoldId,
      ]),
    );
    expect(remainingHolds).not.toContain(ids.prunableHoldId);

    const remainingLogs = (
      await db<{ request_id: string }[]>`SELECT request_id::text FROM public.inference_request_logs`
    ).map((r) => r.request_id);
    expect(remainingLogs).toContain(ids.openHoldId);
    expect(remainingLogs).not.toContain(ids.closedLogId);
  });
});

test("H2, H3, H4, H7 symptom: compact observed basis, unlimited key spend, fast delivery review tombstone, and single-item risk exposure reconcile", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "h2347");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const apiKeyId = await createApiKeyRow(db, acctId, "unlimited-fast", null);
    const queries = createLedgerQueries(db);
    const fastLedger = fastEngine(db, { compactSettlementEvidence: true });
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const req = await acquireReq(fastLedger, f, acctId, expiresAt, { api_key_id: apiKeyId });
      expect(req.res.ok).toBe(true);
      const committed = await settleReq(fastLedger, f, req, acctId, "3", "2", {
        api_key_id: apiKeyId,
        diagnostics: {
          request_id: req.requestId,
          attempt_id: req.attemptId,
          write_version: 1,
          details: {
            order: 1,
            channel: f.channelA.name,
            upstream_status: 200,
            billing_usage: { status: "complete", source: "observed" },
          },
        },
      });
      expect(committed.ok).toBe(true);
      if (!committed.ok) throw new Error(committed.message);

      const [basisRows] = await db<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.billing_charge_settlement_bases WHERE charge_id = ${committed.charge_id}::uuid
      `;
      expect(basisRows!.n).toBe(0);
      const [chargeFlag] = await db<{ observed_basis: boolean }[]>`
        SELECT observed_basis FROM public.billing_charges WHERE id = ${committed.charge_id}::uuid
      `;
      expect(chargeFlag!.observed_basis).toBe(true);

      const expectedObserved: ChargeSettlementBasis = {
        customer: "observed",
        supplier: "observed",
        estimated_dimensions: [],
      };
      expect(
        (await queries.getRequestBilling(req.requestId, true))?.charge?.settlementBasis,
      ).toEqual(expectedObserved);
      expect(
        (await queries.listCharges({ request_id: req.requestId, includeSettlementBasis: true }))
          .items[0]?.settlementBasis,
      ).toEqual(expectedObserved);
      expect(await readArchivedChargeBasis(db, committed.charge_id)).toEqual(expectedObserved);

      const [exposure] = await db<{ billing_account_id: string | null; atoms: string }[]>`
        SELECT billing_account_id::text, atoms::text FROM public.inference_risk_exposure
        WHERE request_id = ${req.requestId}::uuid AND basis = 'SUPPLIER_COST'
      `;
      expect(exposure).toEqual({
        billing_account_id: acctId,
        atoms: committed.supplier_cost_atoms,
      });

      await insertRiskLimit(db, "BILLING_ACCOUNT", acctId, 1_000_000, "1 hour");
      const [auditRow] = await db<{ booked_atoms: string }[]>`
        SELECT booked_atoms::text FROM public.inference_risk_audit
        WHERE scope = 'BILLING_ACCOUNT' AND scope_id = ${acctId} AND currency = 'USD'
      `;
      expect(BigInt(auditRow!.booked_atoms) >= BigInt(committed.supplier_cost_atoms)).toBe(true);
      await db`DELETE FROM public.inference_risk_limits`;

      expect((await getApiKeySpend(db, apiKeyId))?.spent_atoms).toBe(committed.customer_atoms);
      const strictReq = await acquireReq(f.ledger, f, acctId, expiresAt, {
        api_key_id: apiKeyId,
        idempotency_key: "h3-strict-unlimited",
      });
      const strictCommit = await settleReq(f.ledger, f, strictReq, acctId, "2", "1", {
        api_key_id: apiKeyId,
      });
      expect(strictCommit.ok).toBe(true);
      if (!strictCommit.ok) throw new Error(strictCommit.message);
      await db`
        UPDATE public.billing_holds SET idempotency_key = NULL, closed_at = now() - interval '60 days', created_at = now() - interval '60 days'
        WHERE request_id = ${strictReq.requestId}::uuid
      `;
      await db`SELECT * FROM public.prune_ledger_hot_tables(now(), now(), now(), 100)`;
      expect((await getApiKeySpend(db, apiKeyId))?.spent_atoms).toBe(
        (BigInt(committed.customer_atoms) + BigInt(strictCommit.customer_atoms)).toString(),
      );

      expect(
        await fastLedger.markUnknown(req.requestId, undefined, undefined, undefined, undefined, {
          reason: "UNCONFIRMED",
        }),
      ).toBe(true);
      expect(
        (await fastLedger.queryReconciliationCases({ filter: "review", limit: 20 })).data.some(
          (item) => item.request_id === req.requestId,
        ),
      ).toBe(true);
      expect(
        (
          await fastLedger.resolveRequest({
            request_id: req.requestId,
            action: "REFUND_REMAINDER",
            reason: "Unconfirmed fast delivery refund",
            actor: "finance-review",
          })
        ).state,
      ).toBe("SETTLED");
    } finally {
      await fastLedger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("H5 symptom: REQUEST_LOG_MODE tracks SSE errors through drain, propagates sync write failures, and records aborted deliveries", async () => {
  const res = await runH5LoggingScenarios();
  expect(res.sseStatus).toBe(200);
  expect(res.drainedEarly).toBe(false);
  expect(res.drainedAfterResolve && res.sseWriteSettled).toBe(true);
  expect(String(res.syncErr)).toContain("sync-log-failure");
  expect(res.abortedStatus).toBe(499);
  expect(res.cancelledRows).toHaveLength(1);
  expect(res.cancelledRows[0]!.error_code).toBe("client_aborted");
});

test("H6 symptom: PGR01 during ensureMaterialized releases unmaterialized inFlightHolds without calling releaseHold", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "h6");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const fastLedger = fastEngine(db, { maxBatchSize: 16, riskLimitsCacheMs: 60_000 });
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const req = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(req.res.ok).toBe(true);
      await insertRiskLimit(db, "PLATFORM", "*", 50);
      expect((await settleReq(fastLedger, f, req, acctId, "3", "2")).ok).toBe(false);
    } finally {
      await fastLedger.drain();
    }
    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("M2 symptom: malformed billing.settled_batch rejects inside pullOutboxBatch and prevents outbox ACK", async () => {
  const { gateway, ackCount } = createMalformedOutboxGateway();
  let caught: unknown;
  try {
    await pullOutboxBatch({} as SQL, {} as ConsoleDrizzle, gateway, "test-consumer", 10);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(GatewayError);
  expect((caught as GatewayError).code).toBe("invalid_outbox_batch");
  expect(ackCount()).toBe(0);
});

test("R2 #1 symptom: deterministic acquire_leased_holds vs commit_leased_fast_batch interleavings prevent wallet and supplier lease overcommit", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    const credit = await fundAccount(f, acctId, "r2-1", "500000", "500000");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const nodeId = `node-${crypto.randomUUID()}`;
    const ctx = { acctId, walletId: credit.wallet_id, lotId: credit.lot_id, nodeId, expiresAt };

    const interA = await runLeasedInterleavingCase(db, f, ctx, {
      first: "acquire",
      wlAtoms: "1000",
      slAtoms: "1000",
      holdCust: "700",
      fastCust: "600",
      fastSup: "600",
    });
    expect({ admitted: interA.admitted, fastOk: interA.fastOk }).toEqual({
      admitted: [interA.holdReqId],
      fastOk: false,
    });
    expect(await f.ledger.releaseHold(interA.holdReqId)).toBe(true);

    const interB = await runLeasedInterleavingCase(db, f, ctx, {
      first: "fast",
      wlAtoms: "1000",
      slAtoms: "1000",
      holdCust: "700",
      fastCust: "600",
      fastSup: "600",
    });
    expect({ admitted: interB.admitted, fastOk: interB.fastOk }).toEqual({
      admitted: [],
      fastOk: true,
    });

    const interC = await runLeasedInterleavingCase(db, f, ctx, {
      first: "fast",
      wlAtoms: "5000",
      slAtoms: "1000",
      holdCust: "200",
      holdSup: "700",
      fastCust: "600",
      fastSup: "600",
    });
    expect({ admitted: interC.admitted, fastOk: interC.fastOk }).toEqual({
      admitted: [],
      fastOk: true,
    });

    const { admitted: idemAdmitted, healthyReq } = await acquireTwoWithExistingIdempotencyKey(
      db,
      f,
      ctx,
    );
    expect(idemAdmitted).toEqual([healthyReq]);
    expect(await f.ledger.releaseHold(healthyReq)).toBe(true);
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R2 #2 symptom: prune_ledger_hot_tables preserves uncounted legacy holds and prunes key_spend_counted holds without breaking refund or unlimited getApiKeySpend", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "r2-2");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const keyId = await createApiKeyRow(db, acctId, "r2-limited", "10000", "LIFETIME");

    const legacyReq = await acquireReq(f.ledger, f, acctId, expiresAt, { api_key_id: keyId });
    expect(legacyReq.res.ok).toBe(true);
    const legacyCommitted = await settleReq(f.ledger, f, legacyReq, acctId, "10", "10", {
      api_key_id: keyId,
    });
    expect(legacyCommitted.ok).toBe(true);
    if (!legacyCommitted.ok) throw new Error(legacyCommitted.message);
    await db`UPDATE public.billing_charges SET key_spend_counted = false WHERE id = ${legacyCommitted.charge_id}::uuid`;

    const req = await acquireReq(f.ledger, f, acctId, expiresAt, { api_key_id: keyId });
    expect(req.res.ok).toBe(true);
    const committed = await settleReq(f.ledger, f, req, acctId, "30", "20", { api_key_id: keyId });
    expect(committed.ok).toBe(true);
    if (!committed.ok) throw new Error(committed.message);

    await db`
      UPDATE public.billing_holds
      SET closed_at = now() - interval '60 days'
      WHERE request_id IN (${legacyReq.requestId}::uuid, ${req.requestId}::uuid)
    `;
    const [pruned] = await db<{ res: { pruned_holds: number } }[]>`
      SELECT public.prune_ledger_hot_tables(now(), now(), now(), 100) AS res
    `;
    expect(pruned!.res.pruned_holds).toBe(1);
    const [stillThere] = await db<{ key_reserved_atoms: string }[]>`
      SELECT key_reserved_atoms::text FROM public.billing_holds WHERE request_id = ${legacyReq.requestId}::uuid
    `;
    expect(BigInt(stillThere!.key_reserved_atoms)).toBeGreaterThan(0n);
    expect(
      await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${req.requestId}::uuid`,
    ).toEqual([{ n: 0 }]);

    await f.ledger.refundCharge({
      charge_id: committed.charge_id,
      external_ref: "r2-2-refund",
      amount_atoms: "20",
      reason: "partial refund on limited key",
    });
    expect((await getApiKeySpend(db, keyId))?.spent_atoms).toBe("50");

    await db`UPDATE public.api_keys SET spend_limit_atoms = NULL WHERE id = ${keyId}::uuid`;
    expect((await getApiKeySpend(db, keyId))?.spent_atoms).toBe("50");
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R2 #3 symptom: 57014 during leased materialization falls back transactionally and multi-item batch isolates per-candidate failures", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "r2-3");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const timeoutTargets = new Set<string>();
    const fatalTargets = new Set<string>();
    const wrappedDb = wrapDbForAcquireFault(db, (reqIds) => {
      for (const id of reqIds) {
        if (timeoutTargets.delete(id)) return triggerPgStatementTimeout(db);
        if (fatalTargets.delete(id)) return Promise.reject(new Error("fatal-cand1-materialize"));
      }
      return null;
    });
    const fastLedger = fastEngine(wrappedDb, {
      batchWindowMs: 25,
      maxBatchSize: 16,
      riskLimitsCacheMs: 60_000,
    });
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const timeoutReq = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(timeoutReq.res.ok).toBe(true);
      timeoutTargets.add(timeoutReq.requestId);
      await insertRiskLimit(db, "PLATFORM", "*", 10_000_000);
      expect(await settleReq(fastLedger, f, timeoutReq, acctId, "20", "10")).toMatchObject({
        ok: true,
        replayed: false,
        outcome: "SETTLED",
        customer_atoms: "30",
      });

      await db`DELETE FROM public.inference_risk_limits`;
      await fastLedger.refreshRiskLimits();
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);

      const cand0 = await acquireReq(fastLedger, f, acctId, expiresAt);
      const cand1 = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(cand0.res.ok && cand1.res.ok).toBe(true);
      fatalTargets.add(cand1.requestId);
      await insertRiskLimit(db, "PLATFORM", "*", 10_000_000);
      const [res0, res1] = await Promise.allSettled([
        settleReq(fastLedger, f, cand0, acctId, "15", "10"),
        settleReq(fastLedger, f, cand1, acctId, "15", "10"),
      ]);
      expect(res0.status).toBe("fulfilled");
      if (res0.status === "fulfilled") {
        expect(res0.value).toMatchObject({ ok: true, replayed: false, outcome: "SETTLED" });
      }
      expect(res1.status).toBe("rejected");
      if (res1.status === "rejected") {
        expect(String(res1.reason)).toContain("fatal-cand1-materialize");
      }
      expect(await fastLedger.markUnknown(cand1.requestId)).toBe(false);

      await db`DELETE FROM public.inference_risk_limits`;
      await fastLedger.refreshRiskLimits();
      const cand2 = await acquireReq(fastLedger, f, acctId, expiresAt);
      expect(await settleReq(fastLedger, f, cand2, acctId, "10", "5")).toMatchObject({
        ok: true,
        replayed: false,
        outcome: "SETTLED",
      });
    } finally {
      await fastLedger.drain();
    }
    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R2 #4 symptom: stg_control OPEN_REVIEW and stg_worker overdue sweep support holdless leased_fast charges", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await applyRolesSql(db);
    const acctId = f.billingAccount.id;
    await fundAccount(f, acctId, "r2-4");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const fastLedger = fastEngine(db);
    try {
      await warmLeasedFast(fastLedger, f, acctId, expiresAt);
      const [r1, r2, r3] = await Promise.all([
        acquireReq(fastLedger, f, acctId, expiresAt),
        acquireReq(fastLedger, f, acctId, expiresAt),
        acquireReq(fastLedger, f, acctId, expiresAt),
      ]);
      const [c1, c2, c3] = await Promise.all([
        settleReq(fastLedger, f, r1, acctId, "25", "15"),
        settleReq(fastLedger, f, r2, acctId, "20", "10"),
        settleReq(fastLedger, f, r3, acctId, "15", "10"),
      ]);
      expect(c1.ok && c2.ok && c3.ok).toBe(true);
      const [holdCnt] = await db<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.billing_holds
        WHERE request_id IN (${r1.requestId}::uuid, ${r2.requestId}::uuid, ${r3.requestId}::uuid)
      `;
      expect(holdCnt!.n).toBe(0);

      await withRoleConnection(db, "stg_control", async (ctrlConn) => {
        const ctrl = createLedgerEngine(ctrlConn, { enableLeases: false });
        const open1 = {
          request_id: r1.requestId,
          action: "OPEN_REVIEW" as const,
          reason: "client saw empty response",
          actor: "ops-control",
        };
        expect(await ctrl.resolveRequest(open1)).toEqual({ replayed: false, state: "SETTLED" });
        expect(await ctrl.resolveRequest(open1)).toEqual({ replayed: true, state: "SETTLED" });
        await expect(
          ctrl.resolveRequest({ ...open1, reason: "conflicting reason" }),
        ).rejects.toThrow(DomainError);
        expect(
          await ctrl.resolveRequest({
            request_id: r1.requestId,
            action: "REFUND_REMAINDER",
            reason: "refund holdless unconfirmed charge",
            actor: "finance-control",
          }),
        ).toEqual({ replayed: false, state: "SETTLED" });
        expect(
          await ctrl.resolveRequest({ ...open1, request_id: r2.requestId, reason: "check" }),
        ).toEqual({ replayed: false, state: "SETTLED" });
        expect(
          await ctrl.resolveRequest({
            request_id: r2.requestId,
            action: "CONFIRM_CHARGE",
            reason: "delivery verified",
            actor: "finance-control",
          }),
        ).toEqual({ replayed: false, state: "SETTLED" });
      });

      const overdueTs = new Date(Date.now() - 20 * 60_000).toISOString();
      await db`UPDATE public.billing_charges SET created_at = ${overdueTs}::timestamptz WHERE request_id = ${r3.requestId}::uuid`;
      await db`
        INSERT INTO public.inference_request_logs (request_id, operation, started_at, duration_ms, status, attempts)
        VALUES (${r3.requestId}::uuid, 'chat', ${overdueTs}::timestamptz, 0, NULL, '[]'::jsonb)
      `;
      await withRoleConnection(db, "stg_worker", async (workerConn) => {
        const worker = createLedgerEngine(workerConn, { enableLeases: false });
        await worker.processReconciliation(10);
      });
      const [tombstone] = await db<{ state: string; delivery_review: { reason?: string } }[]>`
        SELECT state, delivery_review FROM public.billing_holds WHERE request_id = ${r3.requestId}::uuid
      `;
      expect(tombstone).toEqual({ state: "SETTLED", delivery_review: { reason: "UNCONFIRMED" } });
    } finally {
      await fastLedger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R2 #5 symptom: concurrent commit_leased_fast_batch and refundCharge on cleared spend-limit key never deadlock with 40P01", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    const credit = await fundAccount(f, acctId, "r2-5");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const keyId = await createApiKeyRow(db, acctId, "r2-deadlock", "10000", "LIFETIME");

    const countedReq = await acquireReq(f.ledger, f, acctId, expiresAt, { api_key_id: keyId });
    const countedCommit = await settleReq(f.ledger, f, countedReq, acctId, "60", "40", {
      api_key_id: keyId,
    });
    expect(countedCommit.ok).toBe(true);
    if (!countedCommit.ok) throw new Error(countedCommit.message);

    await db`UPDATE public.api_keys SET spend_limit_atoms = NULL WHERE id = ${keyId}::uuid`;
    const { wlId, slId } = await createManualLeases(
      db,
      `node-${crypto.randomUUID()}`,
      credit.wallet_id,
      credit.lot_id,
      f.accountA.id,
      "10000",
      "10000",
      expiresAt,
    );
    const base = { acctId, walletId: credit.wallet_id, apiKeyId: keyId, wlId, slId, expiresAt };
    expect(await runDeterministicKeyLockCheck(db, f, base, countedCommit.charge_id)).toEqual({
      fastOk: true,
      refundedAtoms: "10",
    });

    const stress = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        Promise.all([
          callFastCommitRpc(db, fastCommitArgs(f, base, "15", "5")),
          f.ledger.refundCharge({
            charge_id: countedCommit.charge_id,
            external_ref: `r2-5-stress-${idx}`,
            amount_atoms: "5",
            reason: "concurrent refund",
          }),
        ]),
      ),
    );
    expect(stress.every(([fo, ro]) => fo[0]?.res?.fast && ro.refunded_atoms === "5")).toBe(true);
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});
