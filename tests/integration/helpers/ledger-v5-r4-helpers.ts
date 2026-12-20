import { expect } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  fastUuid,
  type CommitTerminalInput,
  type InferenceAttemptWrite,
} from "@gateway/ledger";
import { recoverUnconfirmedDeliveries } from "../../../packages/ledger/src/conversation-delivery.ts";
import { closeWalletLease } from "../../../packages/ledger/src/lease-closure.ts";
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
  warmLeasedFast,
  type LedgerFixture,
} from "./ledger-v5-helpers.ts";
import { acquireRpcArgs, createWalletLeaseRow, fastCommitArgs } from "./ledger-v5-r2-helpers.ts";

export async function waitUntilIdleLeasesDrained(db: SQL, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let counts = await activeLeaseCounts(db);
  while ((counts.wallet > 0 || counts.supplier > 0) && Date.now() < deadline) {
    await Bun.sleep(50);
    counts = await activeLeaseCounts(db);
  }
  return counts;
}

export async function runR4LockOrderChecks(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await applyRolesSql(db);
  const credit = await fundAccount(f, acctId, "r4-1", "2000000", "2000000");
  await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "USD",
    external_ref: "r4-1-usd-cash",
    amount_atoms: "2000000",
    kind: "CASH",
  });
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const keyId = await createApiKeyRow(db, acctId, "r4-1-key", null);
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
    Array.from({ length: 3 }, () =>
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
  const leasedHolds = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const reqId = fastUuid();
      const attId = crypto.randomUUID();
      const [out] = await callAcquireRpc(db, acquireRpcArgs(f, base, "100", reqId, attId));
      expect(out!.admitted).toEqual([reqId]);
      return { reqId, attId };
    }),
  );

  const holdReceipt = await acquireReq(f.ledger, f, acctId, expiresAt);
  const holdResolve = await acquireReq(f.ledger, f, acctId, expiresAt);
  const holdOverrun = await acquireReq(f.ledger, f, acctId, expiresAt);
  const holdConv = await acquireReq(f.ledger, f, acctId, expiresAt, {
    currency: "USD",
    usage_authorization: {
      hosted_tools: {},
      cache_evidence: "required",
      conversation_v1: {
        transport: "json",
        adapter_version_id: "r4-adapter",
        upstream_model: "gpt-4o",
      },
    },
  });
  expect(holdReceipt.res.ok && holdResolve.res.ok && holdOverrun.res.ok && holdConv.res.ok).toBe(
    true,
  );
  expect(await f.ledger.markUnknown(holdReceipt.requestId)).toBe(true);
  expect(await f.ledger.markUnknown(holdResolve.requestId)).toBe(true);
  expect(await f.ledger.markUnknown(holdOverrun.requestId)).toBe(true);
  expect(
    await f.ledger.resolveSupplierAttempt({
      request_id: holdOverrun.requestId,
      attempt_id: holdOverrun.attemptId,
      action: "SETTLE",
      supplier_cost_atoms: "150",
      evidence_ref: `overrun-ev-${holdOverrun.requestId}`,
      actor: "auditor",
      reason: "seed overrun",
    }),
  ).toMatchObject({ ok: true, state: "SETTLED" });
  expect(
    await f.ledger.markUnknown(
      holdConv.requestId,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { attempt_id: holdConv.attemptId },
    ),
  ).toBe(true);
  const convSeq = await f.ledger.pendingDeliverySequence(holdConv.requestId, holdConv.attemptId);

  const deadlocks: unknown[] = [];
  const checkErr = (err: unknown) => {
    if ((err as { errno?: string })?.errno === "40P01") deadlocks.push(err);
    else throw err;
  };
  const nowIso = new Date().toISOString();
  const renewIso = new Date(Date.now() + 10_000).toISOString();
  const n = pgArray([null]);

  await Promise.all([
    ...Array.from({ length: 6 }, () =>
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
    ),
    ...Array.from({ length: 4 }, () =>
      asRole(db, "stg_data", (tx) =>
        callFastCommitRpc(tx, fastCommitArgs(f, base, "20", "10")),
      ).catch(checkErr),
    ),
    ...leasedHolds.slice(0, 3).map((h) =>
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
    ),
    ...leasedHolds.slice(3, 6).map((h) => f.ledger.releaseHold(h.reqId).catch(checkErr)),
    ...extraWls.map((id) => closeWalletLease(db, id, false).catch(checkErr)),
    f.ledger
      .submitReconciliationReceipt({
        request_id: holdReceipt.requestId,
        attempt_id: holdReceipt.attemptId,
        account_id: f.accountA.id,
        channel_id: f.channelA.id,
        currency: "USD",
        provider_request_id: `prov-r4-1-${holdReceipt.requestId}`,
        match_reason: "r4-1-test",
        evidence_ref: `ev-r4-1-${holdReceipt.requestId}`,
        actor: "auditor",
        verdict: "NOT_EXECUTED",
      })
      .catch(checkErr),
    f.ledger
      .confirmDelivery(holdConv.requestId, holdConv.attemptId, convSeq, "completed")
      .catch(checkErr),
    f.ledger
      .resolveSupplierAttempt({
        request_id: holdResolve.requestId,
        attempt_id: holdResolve.attemptId,
        action: "RELEASE",
        evidence_ref: `rel-r4-1-${holdResolve.requestId}`,
        actor: "auditor",
        reason: "r4-1 release",
      })
      .catch(checkErr),
    f.ledger
      .adjustSupplierBalance({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: `supplier-overrun:${holdOverrun.requestId}:${holdOverrun.attemptId}`,
        delta_atoms: "-10",
        reason: "r4-1 overrun increase",
        actor: "auditor",
      })
      .catch(checkErr),
    recoverUnconfirmedDeliveries(db, 10).catch(checkErr),
  ]);
  expect(deadlocks).toEqual([]);
  await db`DELETE FROM public.inference_risk_limits`;
  const openRows = await db<{ request_id: string }[]>`
    SELECT request_id::text FROM public.billing_holds WHERE state IN ('HELD', 'UNKNOWN')
  `;
  for (const r of openRows) await f.ledger.releaseHold(r.request_id);
  expect(await closeWalletLease(db, wlId, false)).toBe(true);
  await db`UPDATE public.supplier_leases SET expires_at = now() - interval '1 second' WHERE id = ${slId}::uuid`;
  await f.ledger.sweepExpiredLeases(10);
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR4DuplicateRequestIdChecks(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r4-2", "2000000", "2000000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();

  const strictEngine = createLedgerEngine(db, {
    batchWindowMs: 25,
    maxBatchSize: 16,
    reservationMode: "strict",
    leaseIdleReleaseMs: 150,
    leaseTtlMs: 60_000,
  });
  try {
    await warmLeasedFast(strictEngine, f, acctId, expiresAt);
    const reqStrictIdem = fastUuid();
    const [si0, si1] = await Promise.all([
      acquireReq(strictEngine, f, acctId, expiresAt, {
        request_id: reqStrictIdem,
        idempotency_key: "r4-2-idem-key",
      }),
      acquireReq(strictEngine, f, acctId, expiresAt, {
        request_id: reqStrictIdem.toUpperCase(),
        idempotency_key: "r4-2-idem-key",
      }),
    ]);
    expect(si0.res.ok && si1.res.ok).toBe(true);
    if (si0.res.ok && si1.res.ok) {
      expect([si0.res.replayed, si1.res.replayed].sort()).toEqual([false, true]);
    }
    expect(await strictEngine.releaseHold(reqStrictIdem)).toBe(true);

    const reqStrictNull = fastUuid();
    const [sn0, sn1] = await Promise.all([
      acquireReq(strictEngine, f, acctId, expiresAt, { request_id: reqStrictNull }),
      acquireReq(strictEngine, f, acctId, expiresAt, { request_id: reqStrictNull }),
    ]);
    const strictResults = [sn0.res, sn1.res];
    expect(strictResults.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(strictResults.filter((r) => !r.ok && r.code === "idempotency_conflict")).toHaveLength(1);
    expect(await strictEngine.releaseHold(reqStrictNull)).toBe(true);

    expect(await waitUntilIdleLeasesDrained(db)).toEqual({ wallet: 0, supplier: 0 });
  } finally {
    await strictEngine.drain();
  }

  const warmFast = fastEngine(db, {
    batchWindowMs: 10,
    maxBatchSize: 16,
    leaseIdleReleaseMs: 150,
    riskLimitsCacheMs: 5000,
  });
  try {
    await warmLeasedFast(warmFast, f, acctId, expiresAt);
    const reqWarm = fastUuid();
    const [w0, w1] = await Promise.all([
      acquireReq(warmFast, f, acctId, expiresAt, { request_id: reqWarm }),
      acquireReq(warmFast, f, acctId, expiresAt, { request_id: reqWarm }),
    ]);
    const warmResults = [w0.res, w1.res];
    expect(warmResults.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(warmResults.filter((r) => !r.ok && r.code === "idempotency_conflict")).toHaveLength(1);
    const [holdRowsWarm] = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${reqWarm}::uuid
    `;
    expect(holdRowsWarm!.n).toBe(0);
    const winningWarm = w0.res.ok ? w0 : w1;
    expect(await settleReq(warmFast, f, winningWarm, acctId, "10", "5")).toMatchObject({
      ok: true,
      replayed: false,
    });
    expect(await waitUntilIdleLeasesDrained(db)).toEqual({ wallet: 0, supplier: 0 });
  } finally {
    await warmFast.drain();
  }

  const coldFast = fastEngine(db, {
    batchWindowMs: 10,
    maxBatchSize: 16,
    leaseIdleReleaseMs: 150,
    riskLimitsCacheMs: 0,
  });
  try {
    await warmLeasedFast(coldFast, f, acctId, expiresAt);
    const reqCold = fastUuid();
    const [c0, c1] = await Promise.all([
      acquireReq(coldFast, f, acctId, expiresAt, { request_id: reqCold }),
      acquireReq(coldFast, f, acctId, expiresAt, { request_id: reqCold }),
    ]);
    const coldResults = [c0.res, c1.res];
    expect(coldResults.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(coldResults.filter((r) => !r.ok && r.code === "idempotency_conflict")).toHaveLength(1);
    const [holdRowsCold] = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${reqCold}::uuid
    `;
    expect(holdRowsCold!.n).toBe(0);
    expect(await coldFast.releaseHold(reqCold)).toBe(true);
    expect(await waitUntilIdleLeasesDrained(db)).toEqual({ wallet: 0, supplier: 0 });
  } finally {
    await coldFast.drain();
  }

  expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR4ReleaseHoldFirstCallCheck(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r4-3", "2000000", "2000000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const engine = fastEngine(db, {
    batchWindowMs: 2,
    maxBatchSize: 16,
    leaseIdleReleaseMs: 150,
    compactSettlementEvidence: false,
  });
  try {
    await warmLeasedFast(engine, f, acctId, expiresAt);
    const req = await acquireReq(engine, f, acctId, expiresAt);
    expect(req.res.ok).toBe(true);
    const [holdBefore] = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${req.requestId}::uuid
    `;
    expect(holdBefore!.n).toBe(0);

    await db`
      UPDATE public.wallets SET manual_frozen = true, freeze_reason = 'MANUAL'
      WHERE billing_account_id = ${acctId}::uuid
    `;

    const diagnostics: InferenceAttemptWrite = {
      attempt_id: req.attemptId,
      request_id: req.requestId,
      write_version: 1,
      details: {
        order: 1,
        channel: "ch-a",
        dispatch: "not_sent",
        gateway_error: { code: "r4_first_call", stage: "release" },
      },
    };
    const released = await engine.releaseHold(req.requestId, "ALL", undefined, diagnostics);
    expect(released).toBe(true);

    const diagRows = await db<{ attempt_id: string; details: InferenceAttemptWrite["details"] }[]>`
      SELECT attempt_id::text, details FROM public.inference_attempt_diagnostics
      WHERE request_id = ${req.requestId}::uuid
    `;
    expect([...diagRows]).toEqual([
      {
        attempt_id: req.attemptId,
        details: diagnostics.details,
      },
    ]);

    expect(await waitUntilIdleLeasesDrained(db)).toEqual({ wallet: 0, supplier: 0 });
  } finally {
    await engine.drain();
  }
  expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR5ConcurrentFastAcquireRaceCheck(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r5-1", "2000000", "2000000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const engine = fastEngine(db, {
    batchWindowMs: 20,
    maxBatchSize: 16,
    leaseIdleReleaseMs: 150,
    riskLimitsCacheMs: 5000,
  });
  try {
    await warmLeasedFast(engine, f, acctId, expiresAt);
    const reqId = fastUuid();
    const [call1, call2] = await Promise.all([
      acquireReq(engine, f, acctId, expiresAt, {
        request_id: reqId,
        idempotency_key: "r5-1-idem",
        fingerprint: "fp-r5-1",
      }),
      acquireReq(engine, f, acctId, expiresAt, {
        request_id: reqId,
        idempotency_key: null,
        fingerprint: "fp-r5-1",
      }),
    ]);
    expect(call1.res).toMatchObject({ ok: true, replayed: false });
    expect(call2.res).toMatchObject({ ok: false, code: "idempotency_conflict" });
    const [holdRow] = await db<{ idempotency_key: string | null }[]>`
      SELECT idempotency_key FROM public.billing_holds WHERE request_id = ${reqId}::uuid
    `;
    expect(holdRow).toEqual({ idempotency_key: "r5-1-idem" });
    expect(await engine.releaseHold(reqId)).toBe(true);
    expect(await waitUntilIdleLeasesDrained(db)).toEqual({ wallet: 0, supplier: 0 });
  } finally {
    await engine.drain();
  }
  expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR5MixedCaseMaterializeCheck(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r5-2", "2000000", "2000000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  let materializeRpcCalls = 0;
  const upperReqId = fastUuid().toUpperCase();
  const lowerReqId = upperReqId.toLowerCase();
  const countingDb = new Proxy(db, {
    apply(target, _thisArg, argArray: unknown[]) {
      const first = argArray[0];
      if (
        Array.isArray(first) &&
        typeof first[0] === "string" &&
        first[0].includes("public.acquire_leased_holds(")
      ) {
        const reqs = Array.isArray(argArray[4])
          ? argArray[4].map((v) => String(v).toLowerCase())
          : [];
        if (reqs.includes(lowerReqId)) materializeRpcCalls++;
      }
      return Reflect.apply(target, target, argArray);
    },
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const engine = fastEngine(countingDb, {
    batchWindowMs: 2,
    maxBatchSize: 16,
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
    riskLimitsCacheMs: 5000,
  });
  try {
    await warmLeasedFast(engine, f, acctId, expiresAt);
    const [wlBefore] = await db<{ id: string }[]>`
      SELECT id::text FROM public.wallet_leases WHERE state = 'ACTIVE'
    `;
    const [slBefore] = await db<{ id: string }[]>`
      SELECT id::text FROM public.supplier_leases WHERE state = 'ACTIVE'
    `;
    expect(wlBefore && slBefore).toBeTruthy();

    const req = await acquireReq(engine, f, acctId, expiresAt, { request_id: upperReqId });
    expect(req.res).toMatchObject({ ok: true, replayed: false });
    const [beforeHold] = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${lowerReqId}::uuid
    `;
    expect(beforeHold!.n).toBe(0);

    await Promise.all([
      engine.rememberProviderRequestId(upperReqId, req.attemptId, "prov-r5-2"),
      engine.rememberProviderRequestId(lowerReqId, req.attemptId, "prov-r5-2"),
    ]);
    expect(materializeRpcCalls).toBe(1);

    const [matHold] = await db<
      { wallet_lease_id: string | null; supplier_lease_id: string | null }[]
    >`
      SELECT wallet_lease_id::text, supplier_lease_id::text FROM public.billing_holds
      WHERE request_id = ${lowerReqId}::uuid
    `;
    expect(matHold).toEqual({ wallet_lease_id: wlBefore!.id, supplier_lease_id: slBefore!.id });

    const [wlAfter] = await db<{ state: string }[]>`
      SELECT state FROM public.wallet_leases WHERE id = ${wlBefore!.id}::uuid
    `;
    const [slAfter] = await db<{ state: string }[]>`
      SELECT state FROM public.supplier_leases WHERE id = ${slBefore!.id}::uuid
    `;
    expect(wlAfter).toEqual({ state: "ACTIVE" });
    expect(slAfter).toEqual({ state: "ACTIVE" });

    expect(await settleReq(engine, f, req, acctId, "5", "5")).toMatchObject({
      ok: true,
      replayed: false,
    });
  } finally {
    await engine.drain();
  }
  expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR5ConcurrentTransactionalDuplicateCheck(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r5-3", "2000000", "2000000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const nodeA = createLedgerEngine(db, {
    enableLeases: false,
    batchWindowMs: 15,
    maxBatchSize: 16,
  });
  const nodeB = createLedgerEngine(db, {
    enableLeases: false,
    batchWindowMs: 15,
    maxBatchSize: 16,
  });
  const toRelease: string[] = [];
  try {
    for (let round = 0; round < 5; round++) {
      const dupReqId = fastUuid();
      const [dupA, sibA, dupB, sibB] = await Promise.all([
        acquireReq(nodeA, f, acctId, expiresAt, { request_id: dupReqId }),
        acquireReq(nodeA, f, acctId, expiresAt),
        acquireReq(nodeB, f, acctId, expiresAt, { request_id: dupReqId.toUpperCase() }),
        acquireReq(nodeB, f, acctId, expiresAt),
      ]);
      const dupResults = [dupA.res, dupB.res];
      expect(dupResults.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
      expect(dupResults.filter((r) => !r.ok && r.code === "idempotency_conflict")).toHaveLength(1);
      expect(sibA.res).toMatchObject({ ok: true, replayed: false });
      expect(sibB.res).toMatchObject({ ok: true, replayed: false });
      toRelease.push(dupReqId, sibA.requestId, sibB.requestId);
    }
    for (const id of toRelease) expect(await nodeA.releaseHold(id)).toBe(true);
  } finally {
    await Promise.all([nodeA.drain(), nodeB.drain()]);
  }
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR5UntrackedDuplicatePreservesLeasesCheck(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r5-4", "100000", "100000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();

  const strictPeer = createLedgerEngine(db, { enableLeases: false });
  const holdlessNode = fastEngine(db, {
    batchWindowMs: 2,
    maxBatchSize: 16,
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
  });
  const checkedNode = fastEngine(db, {
    batchWindowMs: 2,
    maxBatchSize: 16,
    leasedFastMinHeadroomMultiplier: 1000,
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
  });
  try {
    const existingHold = await acquireReq(strictPeer, f, acctId, expiresAt);
    expect(existingHold.res).toMatchObject({ ok: true, replayed: false });

    await warmLeasedFast(holdlessNode, f, acctId, expiresAt);
    const fastHold = await acquireReq(holdlessNode, f, acctId, expiresAt);
    expect(fastHold.res).toMatchObject({ ok: true, replayed: false });
    expect(await settleReq(holdlessNode, f, fastHold, acctId, "5", "5")).toMatchObject({
      ok: true,
      replayed: false,
    });
    const [holdlessCount] = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${fastHold.requestId}::uuid
    `;
    expect(holdlessCount!.n).toBe(0);
    await holdlessNode.drain();

    await warmLeasedFast(checkedNode, f, acctId, expiresAt);
    const [wlBefore] = await db<{ id: string }[]>`
      SELECT id::text FROM public.wallet_leases WHERE state = 'ACTIVE'
    `;
    const [slBefore] = await db<{ id: string }[]>`
      SELECT id::text FROM public.supplier_leases WHERE state = 'ACTIVE'
    `;
    expect(wlBefore && slBefore).toBeTruthy();

    const dupHold = await acquireReq(checkedNode, f, acctId, expiresAt, {
      request_id: existingHold.requestId,
      idempotency_key: null,
    });
    expect(dupHold.res).toMatchObject({ ok: false, code: "idempotency_conflict" });

    const dupCharge = await acquireReq(checkedNode, f, acctId, expiresAt, {
      request_id: fastHold.requestId,
      idempotency_key: null,
    });
    expect(dupCharge.res).toMatchObject({ ok: false, code: "idempotency_conflict" });

    const fresh = await acquireReq(checkedNode, f, acctId, expiresAt);
    expect(fresh.res).toMatchObject({ ok: true, replayed: false });
    const [freshHold] = await db<
      { wallet_lease_id: string | null; supplier_lease_id: string | null }[]
    >`
      SELECT wallet_lease_id::text, supplier_lease_id::text FROM public.billing_holds
      WHERE request_id = ${fresh.requestId}::uuid
    `;
    expect(freshHold).toEqual({ wallet_lease_id: wlBefore!.id, supplier_lease_id: slBefore!.id });

    expect(await checkedNode.releaseHold(fresh.requestId)).toBe(true);
    expect(await strictPeer.releaseHold(existingHold.requestId)).toBe(true);
  } finally {
    await Promise.all([strictPeer.drain(), holdlessNode.drain(), checkedNode.drain()]);
  }
  expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

export async function runR6MixedCaseCommitCheck(
  db: SQL,
  f: LedgerFixture,
  acctId: string,
): Promise<void> {
  await fundAccount(f, acctId, "r6-1", "2000000", "2000000");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const seenFastBatches: string[][] = [];
  const seenMatBatches: string[][] = [];
  const inspectingDb = new Proxy(db, {
    apply(target, _thisArg, argArray: unknown[]) {
      const first = argArray[0];
      if (Array.isArray(first) && typeof first[0] === "string") {
        const isFast = first[0].includes("public.commit_leased_fast_batch(");
        const isMat = first[0].includes("public.commit_leased_batch(");
        if (isFast || isMat) {
          const ids = [...String(argArray[3] ?? "").matchAll(/[0-9a-f-]{36}/gi)].map((m) =>
            m[0].toLowerCase(),
          );
          if (isFast) seenFastBatches.push(ids);
          else seenMatBatches.push(ids);
        }
      }
      return Reflect.apply(target, target, argArray);
    },
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const withCaseTimeout = <T>(promise: Promise<T>, label: string, ms = 4000): Promise<T> =>
    Promise.race([
      promise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
      ),
    ]);
  const makeAsync = (req: { attemptId: string }, requestId: string): CommitTerminalInput => ({
    request_id: requestId,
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
      upstream_task_id: `task-r6-${requestId.toLowerCase()}`,
      provider_plugin_id: null,
      result_json: {},
    },
  });
  const engine = fastEngine(inspectingDb, { batchWindowMs: 25, maxBatchSize: 16 });
  const reqIds: string[] = [];
  const send = (req: { requestId: string; attemptId: string }, upper: boolean, task: boolean) => {
    const id = upper ? req.requestId.toUpperCase() : req.requestId.toLowerCase();
    return task
      ? engine.commitTerminal(makeAsync(req, id))
      : settleReq(engine, f, { ...req, requestId: id }, acctId, "10", "5");
  };
  const cases: [string, boolean, boolean, boolean, boolean, boolean][] = [
    ["unmat [UPPER, lower] normal+normal", true, false, false, false, false],
    ["unmat [lower, UPPER] normal+normal", false, false, true, false, false],
    ["unmat [UPPER, lower] normal+async_task", true, false, false, true, false],
    ["unmat [lower, UPPER] normal+async_task", false, false, true, true, false],
    ["unmat [UPPER, lower] async_task+normal", true, true, false, false, false],
    ["unmat [lower, UPPER] async_task+normal", false, true, true, false, false],
    ["mat [UPPER, lower] normal+normal", true, false, false, false, true],
    ["mat [lower, UPPER] normal+normal", false, false, true, false, true],
  ];
  try {
    await warmLeasedFast(engine, f, acctId, expiresAt);
    seenFastBatches.length = 0;
    seenMatBatches.length = 0;
    const readLeases = async () => {
      const [row] = await db<{ wl: string | null; sl: string | null }[]>`
        SELECT
          (SELECT id::text FROM public.wallet_leases WHERE state = 'ACTIVE' LIMIT 1) AS wl,
          (SELECT id::text FROM public.supplier_leases WHERE state = 'ACTIVE' LIMIT 1) AS sl
      `;
      return row!;
    };
    let matBefore: { wl: string | null; sl: string | null } | undefined;
    for (const [label, u0, t0, u1, t1, mat] of cases) {
      if (mat && !matBefore) matBefore = await readLeases();
      const req = await acquireReq(engine, f, acctId, expiresAt);
      expect(req.res.ok).toBe(true);
      reqIds.push(req.requestId);
      if (mat) {
        await engine.rememberProviderRequestId(req.requestId, req.attemptId, `prov-r6-${label}`);
      } else {
        const [h] = await db<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${req.requestId}::uuid
        `;
        expect(h!.n).toBe(0);
      }
      const [r0, r1] = await withCaseTimeout(
        Promise.all([send(req, u0, t0), send(req, u1, t1)]),
        `R6 ${label}`,
      );
      expect(r0.ok && r1.ok, label).toBe(true);
      if (r0.ok && r1.ok) {
        expect([r0.replayed, r1.replayed].sort(), label).toEqual([false, true]);
        expect(r0.charge_id, label).toBe(r1.charge_id);
      }
    }
    expect(matBefore?.wl && matBefore?.sl).toBeTruthy();
    expect(await readLeases()).toEqual(matBefore!);
    expect(seenFastBatches.length).toBeGreaterThanOrEqual(4);
    expect(seenMatBatches.length).toBeGreaterThanOrEqual(2);
    for (const batch of [...seenFastBatches, ...seenMatBatches]) {
      expect(new Set(batch).size).toBe(batch.length);
    }
    const charges = await db<{ request_id: string; n: number }[]>`
      SELECT request_id::text, count(*)::int AS n FROM public.billing_charges
      WHERE request_id = ANY(${reqIds}::uuid[])
      GROUP BY request_id
    `;
    expect(charges).toHaveLength(reqIds.length);
    expect(charges.every((r) => r.n === 1)).toBe(true);
  } finally {
    await withCaseTimeout(engine.drain(), "R6 drain", 6000);
  }
  expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
  expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}
