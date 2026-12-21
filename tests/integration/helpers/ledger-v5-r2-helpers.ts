import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { SQL } from "bun";
import { exportLedgerArchive, fastUuid, type InferenceRequestLog } from "@gateway/ledger";
import {
  createPublicRequestLogging,
  publicRequestLog,
} from "../../../apps/gateway/src/inference-request-log.ts";
import type { IncomingOutboxEvent } from "../../../apps/console-api/src/outbox-consumer.ts";
import type { GatewayClient } from "../../../apps/console-api/src/gateway-client.ts";
import { Lifecycle } from "@gateway/runtime";
import {
  callAcquireRpc,
  callFastCommitRpc,
  createManualLeases,
  makeRequestLogRow,
  pgArray,
  waitForLockWaiter,
  type LedgerFixture,
} from "./ledger-v5-helpers.ts";

export async function createWalletLeaseRow(
  db: SQL,
  nodeId: string,
  walletId: string,
  lotId: string,
  amount: string,
  expiresAt: string,
): Promise<string> {
  const id = crypto.randomUUID();
  const allocs = [{ lot_id: lotId, amount_atoms: amount, expires_at_ms: null }];
  await db.begin(async (tx) => {
    await tx`UPDATE public.wallet_lots SET available_atoms = available_atoms - ${amount}::numeric, reserved_atoms = reserved_atoms + ${amount}::numeric WHERE id = ${lotId}::uuid`;
    await tx`UPDATE public.wallets SET available_atoms = available_atoms - ${amount}::numeric, reserved_atoms = reserved_atoms + ${amount}::numeric WHERE id = ${walletId}::uuid`;
    await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, lot_allocations, remaining_atoms, state, expires_at) VALUES (${id}::uuid, ${nodeId}, ${walletId}::uuid, 'PTS', ${allocs}::jsonb, ${amount}::numeric, 'ACTIVE', ${expiresAt}::timestamptz)`;
  });
  return id;
}

export async function createSupplierLeaseRow(
  db: SQL,
  nodeId: string,
  accountId: string,
  amount: string,
  expiresAt: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.begin(async (tx) => {
    await tx`UPDATE public.supplier_root_balances SET balance_atoms = balance_atoms - ${amount}::numeric, revision = revision + 1 WHERE account_id = ${accountId}::uuid AND currency = 'USD'`;
    await tx`INSERT INTO public.supplier_cells (account_id, currency, cell, balance_atoms, reserved_atoms, spent_atoms, revision) VALUES (${accountId}::uuid, 'USD', 0, ${amount}::numeric, ${amount}::numeric, 0, 1) ON CONFLICT (account_id, currency, cell) DO UPDATE SET balance_atoms = public.supplier_cells.balance_atoms + ${amount}::numeric, reserved_atoms = public.supplier_cells.reserved_atoms + ${amount}::numeric, revision = public.supplier_cells.revision + 1`;
    await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, state, expires_at) VALUES (${id}::uuid, ${nodeId}, ${accountId}::uuid, 'USD', 0, ${amount}::numeric, 'ACTIVE', ${expiresAt}::timestamptz)`;
  });
  return id;
}

export function supEntry(
  accountId: string,
  channelId: string,
  attemptId: string,
  state = "HELD",
  heldAtoms = "100",
  extra: Record<string, unknown> = {},
) {
  return {
    attempt_id: attemptId,
    account_id: accountId,
    channel_id: channelId,
    currency: "USD",
    cell: 0,
    held_atoms: heldAtoms,
    state,
    ...extra,
  };
}

export function supHold(accountId: string, channelId: string, attemptId: string): string {
  return JSON.stringify([supEntry(accountId, channelId, attemptId)]);
}

export async function seedPruneEvidenceFixtures(
  db: SQL,
  acctId: string,
  walletId: string,
  oldTs: string,
) {
  const reviewedId = fastUuid();
  const resolvedSecondaryId = fastUuid();
  const enterpriseHoldId = fastUuid();
  const custOverrunId = fastUuid();
  const prunableHoldId = fastUuid();
  const openHoldId = fastUuid();
  const closedLogId = fastUuid();
  const memberId = crypto.randomUUID();

  await db`
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, enterprise_member_id, operation, model,
      fingerprint, held_atoms, credit_atoms, lot_allocations, supplier_holds, state,
      expires_at, created_at, closed_at, customer_overrun_atoms
    ) VALUES
      (${reviewedId}::uuid, ${acctId}::uuid, ${walletId}::uuid, NULL, 'chat', 'gpt-4o',
        'fp-rev', 100, 0, '[]'::jsonb, '[{"state":"SETTLED","overrun":{"state":"REVIEWED"}}]'::jsonb, 'SETTLED',
        ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz, NULL),
      (${resolvedSecondaryId}::uuid, ${acctId}::uuid, ${walletId}::uuid, NULL, 'chat', 'gpt-4o',
        'fp-sec', 100, 0, '[]'::jsonb, '[{"state":"RELEASED","resolution":{"action":"RELEASE"}}]'::jsonb, 'SETTLED',
        ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz, NULL),
      (${enterpriseHoldId}::uuid, ${acctId}::uuid, ${walletId}::uuid, ${memberId}::uuid, 'chat', 'gpt-4o',
        'fp-ent', 100, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED',
        ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz, NULL),
      (${custOverrunId}::uuid, ${acctId}::uuid, ${walletId}::uuid, NULL, 'chat', 'gpt-4o',
        'fp-over', 100, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED',
        ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz, 25),
      (${prunableHoldId}::uuid, ${acctId}::uuid, ${walletId}::uuid, NULL, 'chat', 'gpt-4o',
        'fp-ok', 100, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED',
        ${oldTs}::timestamptz, ${oldTs}::timestamptz, ${oldTs}::timestamptz, NULL),
      (${openHoldId}::uuid, ${acctId}::uuid, ${walletId}::uuid, NULL, 'chat', 'gpt-4o',
        'fp-open', 0, 0, '[]'::jsonb, '[]'::jsonb, 'UNKNOWN',
        ${oldTs}::timestamptz, ${oldTs}::timestamptz, NULL, NULL)
  `;
  await db`
    INSERT INTO public.inference_request_logs (request_id, billing_request_id, operation, started_at, duration_ms, status, attempts)
    VALUES
      (${openHoldId}::uuid, ${openHoldId}::uuid, 'chat', ${oldTs}::timestamptz, 10, 500, '[]'::jsonb),
      (${closedLogId}::uuid, ${prunableHoldId}::uuid, 'chat', ${oldTs}::timestamptz, 10, 200, '[]'::jsonb)
  `;
  return {
    reviewedId,
    resolvedSecondaryId,
    enterpriseHoldId,
    custOverrunId,
    prunableHoldId,
    openHoldId,
    closedLogId,
  };
}

export function createNoopLogStore(record: (row: InferenceRequestLog) => Promise<void>) {
  return {
    start: async () => {},
    record,
    cancelBeforeDelivery: async () => {},
  };
}

export async function readArchivedChargeBasis(db: SQL, chargeId: string): Promise<unknown> {
  const archiveDir = await mkdtemp(join(tmpdir(), "stg-h2-archive-"));
  try {
    const manifestPath = await exportLedgerArchive(
      db,
      new Date().toISOString().slice(0, 7),
      archiveDir,
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      files: { kind: string; file: string }[];
    };
    const chargesFile = manifest.files.find((entry) => entry.kind === "charges")!;
    const lines = gunzipSync(await readFile(join(archiveDir, chargesFile.file)))
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: string; settlementBasis: unknown });
    return lines.find((row) => row.id === chargeId)?.settlementBasis;
  } finally {
    await rm(archiveDir, { recursive: true, force: true });
  }
}

export async function runLeasedInterleavingCase(
  db: SQL,
  f: LedgerFixture,
  ctx: {
    acctId: string;
    walletId: string;
    lotId: string;
    nodeId: string;
    expiresAt: string;
  },
  spec: {
    first: "acquire" | "fast";
    wlAtoms: string;
    slAtoms: string;
    holdCust: string;
    holdSup?: string;
    fastCust: string;
    fastSup: string;
  },
) {
  const { wlId, slId } = await createManualLeases(
    db,
    ctx.nodeId,
    ctx.walletId,
    ctx.lotId,
    f.accountA.id,
    spec.wlAtoms,
    spec.slAtoms,
    ctx.expiresAt,
  );
  const holdReqId = fastUuid();
  const acqParams = {
    nodeId: ctx.nodeId,
    wlId,
    slId,
    requestId: holdReqId,
    billingAccountId: ctx.acctId,
    walletId: ctx.walletId,
    accountId: f.accountA.id,
    channelId: f.channelA.id,
    atoms: spec.holdCust,
    ...(spec.holdSup ? { supplierAtoms: spec.holdSup } : {}),
    expiresAt: ctx.expiresAt,
  };
  const fastParams = {
    requestId: fastUuid(),
    billingAccountId: ctx.acctId,
    walletId: ctx.walletId,
    wlId,
    slId,
    attemptId: crypto.randomUUID(),
    channelId: f.channelA.id,
    billingPriceId: f.flatBillingPrice.id,
    costVersionId: f.costPrice.id,
    customerAtoms: spec.fastCust,
    supplierAtoms: spec.fastSup,
    expiresAt: ctx.expiresAt,
  };
  const tx1Ready = Promise.withResolvers<void>();
  const releaseTx1 = Promise.withResolvers<void>();
  if (spec.first === "acquire") {
    const tx1 = db.begin(async (tx) => {
      const res = await callAcquireRpc(tx, acqParams);
      tx1Ready.resolve();
      await releaseTx1.promise;
      return res;
    });
    try {
      await tx1Ready.promise;
      const tx2 = Promise.resolve().then(() => callFastCommitRpc(db, fastParams));
      await waitForLockWaiter(db, "commit_leased_fast_batch");
      releaseTx1.resolve();
      const [acqRows, fastRows] = await Promise.all([tx1, tx2]);
      return {
        holdReqId,
        admitted: acqRows[0]?.admitted ?? [],
        fastOk: Boolean(fastRows[0]?.res?.fast),
      };
    } finally {
      releaseTx1.resolve();
    }
  }
  const tx1 = db.begin(async (tx) => {
    const res = await callFastCommitRpc(tx, fastParams);
    tx1Ready.resolve();
    await releaseTx1.promise;
    return res;
  });
  try {
    await tx1Ready.promise;
    const tx2 = Promise.resolve().then(() => callAcquireRpc(db, acqParams));
    await waitForLockWaiter(db, "acquire_leased_holds");
    releaseTx1.resolve();
    const [fastRows, acqRows] = await Promise.all([tx1, tx2]);
    return {
      holdReqId,
      admitted: acqRows[0]?.admitted ?? [],
      fastOk: Boolean(fastRows[0]?.res?.fast),
    };
  } finally {
    releaseTx1.resolve();
  }
}

export function fastCommitArgs(
  f: LedgerFixture,
  base: {
    acctId: string;
    walletId: string;
    wlId: string;
    slId: string;
    expiresAt: string;
    apiKeyId?: string | null;
  },
  customerAtoms: string,
  supplierAtoms: string,
  requestId: string = fastUuid(),
  attemptId: string = crypto.randomUUID(),
) {
  return {
    requestId,
    billingAccountId: base.acctId,
    walletId: base.walletId,
    ...(base.apiKeyId !== undefined ? { apiKeyId: base.apiKeyId } : {}),
    wlId: base.wlId,
    slId: base.slId,
    attemptId,
    channelId: f.channelA.id,
    billingPriceId: f.flatBillingPrice.id,
    costVersionId: f.costPrice.id,
    customerAtoms,
    supplierAtoms,
    expiresAt: base.expiresAt,
  };
}

export function acquireRpcArgs(
  f: LedgerFixture,
  base: {
    nodeId: string;
    acctId: string;
    walletId: string;
    wlId: string;
    slId: string;
    expiresAt: string;
  },
  atoms: string,
  requestId = fastUuid(),
  attemptId?: string,
) {
  return {
    nodeId: base.nodeId,
    wlId: base.wlId,
    slId: base.slId,
    requestId,
    billingAccountId: base.acctId,
    walletId: base.walletId,
    accountId: f.accountA.id,
    channelId: f.channelA.id,
    atoms,
    expiresAt: base.expiresAt,
    ...(attemptId ? { attemptId } : {}),
  };
}

export function insertRiskLimit(
  db: SQL,
  scope: "PLATFORM" | "BILLING_ACCOUNT",
  scopeId: string,
  maxAtoms: number,
  costSinceInterval = "0 seconds",
) {
  return db`
    INSERT INTO public.inference_risk_limits (
      scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms, cost_since
    ) VALUES (
      ${scope}, ${scopeId}, 'USD', 'ENFORCE', ${maxAtoms}, ${maxAtoms},
      now() - ${costSinceInterval}::interval
    )
  `;
}

export async function acquireTwoWithExistingIdempotencyKey(
  db: SQL,
  f: LedgerFixture,
  ctx: { acctId: string; walletId: string; lotId: string; nodeId: string; expiresAt: string },
) {
  const { wlId, slId } = await createManualLeases(
    db,
    ctx.nodeId,
    ctx.walletId,
    ctx.lotId,
    f.accountA.id,
    "500",
    "500",
    ctx.expiresAt,
  );
  await db`
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, operation, model, idempotency_key,
      fingerprint, held_atoms, credit_atoms, lot_allocations, supplier_holds, state, expires_at, closed_at
    ) VALUES (
      ${fastUuid()}::uuid, ${ctx.acctId}::uuid, ${ctx.walletId}::uuid, 'chat', 'gpt-4o', 'r2-dup-key',
      'fp-old', 400, 0, '[]'::jsonb, '[]'::jsonb, 'SETTLED', ${ctx.expiresAt}::timestamptz, now()
    )
  `;
  const dupReq = fastUuid();
  const healthyReq = fastUuid();
  const n2 = "{NULL,NULL}";
  const s1 = supHold(f.accountA.id, f.channelA.id, crypto.randomUUID());
  const s2 = supHold(f.accountA.id, f.channelA.id, crypto.randomUUID());
  const [row] = await db<{ admitted: string[] }[]>`
    SELECT public.acquire_leased_holds(
      ${ctx.nodeId}, ${[wlId]}::uuid[], ${[slId]}::uuid[],
      ${[dupReq, healthyReq]}::uuid[], ${[ctx.acctId, ctx.acctId]}::uuid[], ${[ctx.walletId, ctx.walletId]}::uuid[],
      ${n2}::uuid[], ${n2}::uuid[], ${n2}::numeric[], ${n2}::numeric[],
      ${["chat", "chat"]}::text[], ${["gpt-4o", "gpt-4o"]}::text[], ${["fp-1", "fp-2"]}::text[],
      ${["400", "500"]}::numeric[], ${[s1, s2]}::text[],
      ${[wlId, wlId]}::uuid[], ${[slId, slId]}::uuid[], ${[ctx.expiresAt, ctx.expiresAt]}::timestamptz[],
      ${["r2-dup-key", "r2-fresh-key"]}::text[]
    ) AS admitted
  `;
  return { admitted: row!.admitted, healthyReq };
}

export async function runDeterministicKeyLockCheck(
  db: SQL,
  f: LedgerFixture,
  base: {
    acctId: string;
    walletId: string;
    apiKeyId: string;
    wlId: string;
    slId: string;
    expiresAt: string;
  },
  chargeId: string,
) {
  const keyLocked = Promise.withResolvers<void>();
  const proceedFast = Promise.withResolvers<void>();
  const tx1 = db.begin(async (tx) => {
    await tx`SELECT id FROM public.api_keys WHERE id = ${base.apiKeyId}::uuid FOR SHARE`;
    keyLocked.resolve();
    await proceedFast.promise;
    return callFastCommitRpc(tx, fastCommitArgs(f, base, "20", "10"));
  });
  try {
    await keyLocked.promise;
    const refundP = f.ledger.refundCharge({
      charge_id: chargeId,
      external_ref: "r2-5-det-refund",
      amount_atoms: "10",
      reason: "deterministic lock order",
    });
    await waitForLockWaiter(db, "public.api_keys");
    proceedFast.resolve();
    const [fastOut, refundOut] = await Promise.all([tx1, refundP]);
    return { fastOk: Boolean(fastOut[0]?.res?.fast), refundedAtoms: refundOut.refunded_atoms };
  } finally {
    proceedFast.resolve();
  }
}

export async function runH5LoggingScenarios() {
  const lifecycle = new Lifecycle(16);
  const deferredWrite = Promise.withResolvers<void>();
  let sseWriteSettled = false;
  const logErrorsOnly = createPublicRequestLogging(
    createNoopLogStore(async (row) => {
      if (row.diagnostics?.client_transport === "sse") {
        await deferredWrite.promise;
        sseWriteSettled = true;
      }
    }),
    lifecycle,
    [],
    undefined,
    "errors_only",
  );
  const sseReq = new Request("http://gw.test/v1/chat/completions", { method: "POST" });
  const sseRes = await logErrorsOnly(sseReq, { operation: "chat", protocol: "chat" }, () => {
    const log = publicRequestLog(sseReq)!;
    setTimeout(() => log.record(makeRequestLogRow(log.id, 502, "sse", "upstream_error")), 1);
    return new Response("data: err\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });
  await Bun.sleep(10);
  let drainedBeforeResolve = false;
  const drainP = lifecycle.drain(5000).then(() => {
    drainedBeforeResolve = true;
  });
  await Bun.sleep(15);
  const drainedEarly = drainedBeforeResolve;
  deferredWrite.resolve();
  await drainP;

  const logSync = createPublicRequestLogging(
    createNoopLogStore(async () => {
      throw new Error("sync-log-failure");
    }),
    new Lifecycle(16),
    [],
    undefined,
    "sync",
  );
  let syncErr: unknown;
  try {
    await logSync(
      new Request("http://gw.test/v1/chat/completions", { method: "POST" }),
      { operation: "chat", protocol: "chat" },
      () => Response.json({ ok: true }),
    );
  } catch (err) {
    syncErr = err;
  }

  const abortController = new AbortController();
  const abortReq = new Request("http://gw.test/v1/chat/completions", {
    method: "POST",
    signal: abortController.signal,
  });
  const cancelledRows: InferenceRequestLog[] = [];
  const logAbort = createPublicRequestLogging(
    createNoopLogStore(async (row) => {
      cancelledRows.push(row);
    }),
    new Lifecycle(16),
    [],
    undefined,
    "errors_only",
  );
  const abortedRes = await logAbort(abortReq, { operation: "chat", protocol: "chat" }, () => {
    const log = publicRequestLog(abortReq)!;
    log.reviewUnconfirmedDelivery = async () => {};
    log.record(makeRequestLogRow(log.id, 200, "http"));
    abortController.abort();
    return Response.json({ ok: true });
  });
  return {
    sseStatus: sseRes.status,
    drainedEarly,
    drainedAfterResolve: drainedBeforeResolve,
    sseWriteSettled,
    syncErr,
    abortedStatus: abortedRes.status,
    cancelledRows,
  };
}

export function createMalformedOutboxGateway() {
  let ackCalls = 0;
  const malformedBatch: IncomingOutboxEvent = {
    seq: "55",
    event_id: crypto.randomUUID(),
    kind: "billing.settled_batch",
    billing_account_id: crypto.randomUUID(),
    payload: {
      version: 1,
      count: 2,
      items: [
        { event_id: crypto.randomUUID(), billing_account_id: crypto.randomUUID() },
        { event_id: crypto.randomUUID() },
      ],
    },
  };
  const gateway = {
    claimOutboxEvents: async () => ({ lease_token: "lease-1", events: [malformedBatch] }),
    ackOutboxEvents: async () => {
      ackCalls++;
      return { ok: true };
    },
  } as unknown as GatewayClient;
  return { gateway, ackCount: () => ackCalls };
}

export async function runC1RiskPolicyMix(
  db: SQL,
  f: LedgerFixture,
  base: {
    nodeId: string;
    acctId: string;
    walletId: string;
    wlId: string;
    slId: string;
    expiresAt: string;
  },
) {
  return Promise.all(
    Array.from({ length: 18 }, (_, idx) => {
      if (idx % 3 === 0) return callAcquireRpc(db, acquireRpcArgs(f, base, "10"));
      if (idx % 3 === 1) return callFastCommitRpc(db, fastCommitArgs(f, base, "10", "10"));
      return db.begin(async (tx) => {
        await tx`
          INSERT INTO public.inference_risk_limits (
            scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms, cost_since
          ) VALUES ('BILLING_ACCOUNT', ${base.acctId}, 'USD', 'ENFORCE', 99999999, 99999999, now())
          ON CONFLICT (scope, scope_id, currency)
          DO UPDATE SET max_exposure_atoms = public.inference_risk_limits.max_exposure_atoms + 1
        `;
      });
    }),
  );
}

export type AcquireRowSpec = {
  reqId: string;
  apiKeyId: string | null;
  sh: string;
  itemKlId: string | null;
  heldAtoms?: string;
};

export type LeasedRpcContext = {
  f: LedgerFixture;
  acctId: string;
  walletId: string;
  nodeId: string;
  expires: string;
  wlId: string;
  slId: string;
};

export async function callAcquireLeasedHolds(
  db: SQL,
  s: LeasedRpcContext,
  klIds: string[] | null,
  rows: AcquireRowSpec[],
) {
  const col = (fn: (r: AcquireRowSpec) => string | null) => pgArray(rows.map(fn));
  const nulls = col(() => null);
  const [out] = await db<{ admitted: string[] }[]>`
    SELECT public.acquire_leased_holds(
      ${s.nodeId}, ${pgArray([s.wlId])}::uuid[], ${pgArray([s.slId])}::uuid[],
      ${col((r) => r.reqId)}::uuid[], ${col(() => s.acctId)}::uuid[], ${col(() => s.walletId)}::uuid[],
      ${col((r) => r.apiKeyId)}::uuid[], ${nulls}::uuid[], ${nulls}::numeric[], ${nulls}::numeric[],
      ${col(() => "chat")}::text[], ${col(() => "gpt-4o")}::text[], ${col(() => "fp-t6")}::text[],
      ${col((r) => r.heldAtoms ?? "10")}::numeric[], ${col((r) => r.sh)}::text[],
      ${col(() => s.wlId)}::uuid[], ${col(() => s.slId)}::uuid[], ${col(() => s.expires)}::timestamptz[],
      ${nulls}::text[], ${klIds === null ? null : pgArray(klIds)}::uuid[], ${col((r) => r.itemKlId)}::uuid[]
    ) AS admitted`;
  return out!.admitted;
}

export async function callLeasedCommitRpc(
  tx: SQL,
  fn: "commit_leased_fast_batch" | "commit_leased_batch",
  p: LeasedRpcContext & {
    apiKeyId: string | null;
    klId: string | null;
    custAtoms: string;
    supAtoms: string;
    reqId?: string;
    attId?: string;
  },
) {
  const now = Date.now();
  const args = tx`(
    ${pgArray([fastUuid()])}::uuid[], ${pgArray([fastUuid()])}::uuid[], ${pgArray([p.reqId ?? fastUuid()])}::uuid[],
    ${pgArray([p.acctId])}::uuid[], ${pgArray([p.walletId])}::uuid[], ${pgArray([p.apiKeyId])}::uuid[],
    ${pgArray([null])}::uuid[], ${pgArray([null])}::numeric[], ${pgArray([null])}::numeric[],
    ${pgArray([p.wlId])}::uuid[], ${pgArray([p.slId])}::uuid[],
    ${pgArray([p.attId ?? fastUuid()])}::uuid[], ${pgArray([p.f.channelA.id])}::uuid[],
    ${pgArray(["gpt-4o"])}::text[], ${pgArray(["chat"])}::text[], ${pgArray(["PTS"])}::text[],
    ${pgArray([p.f.flatBillingPrice.id])}::uuid[], ${pgArray([p.f.costPrice.id])}::uuid[],
    ${pgArray(['{"input_tokens":"1","output_tokens":"0"}'])}::text[], ${pgArray(["0".repeat(64)])}::text[],
    ${pgArray([p.custAtoms])}::numeric[], ${pgArray([p.supAtoms])}::numeric[],
    ${pgArray(["USD"])}::text[], ${pgArray(["[]"])}::text[], ${pgArray(["CHARGE_CUSTOMER"])}::text[],
    ${new Date(now + 120_000).toISOString()}::timestamptz,
    ${new Date(now + 90_000).toISOString()}::timestamptz,
    ${new Date(now).toISOString()}::timestamptz,
    false, ${pgArray(["false"])}::boolean[], ${pgArray([p.klId])}::uuid[]
  )`;
  return fn === "commit_leased_fast_batch"
    ? await tx<{ res: { fast: boolean } }[]>`SELECT public.commit_leased_fast_batch${args} AS res`
    : await tx<{ res: { fast: boolean } }[]>`SELECT public.commit_leased_batch${args} AS res`;
}
