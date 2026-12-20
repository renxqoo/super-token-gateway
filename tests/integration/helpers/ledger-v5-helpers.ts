import { expect } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  fastUuid,
  type AcquireHoldInput,
  type InferenceAttemptWrite,
  type InferenceRequestLog,
  type LedgerOptions,
} from "@gateway/ledger";
import type { seedFixture } from "../ledger-fixture.ts";

const ROLES_SQL_URL = new URL("../../../infra/postgres/roles.sql", import.meta.url);

export type LedgerRole = "stg_data" | "stg_worker" | "stg_control" | "stg_audit";

export const CONSERVATION_CLEAN = {
  ok: true,
  unbalanced_journals: 0,
  broken_lots: 0,
  wallet_mismatches: 0,
  reservation_mismatches: 0,
  customer_ledger_mismatches: 0,
  supplier_ledger_mismatches: 0,
  open_holds: 0,
  unknown_holds: 0,
};

export type LedgerFixture = Awaited<ReturnType<typeof seedFixture>>;
export type LedgerInstance = ReturnType<typeof createLedgerEngine>;

export function pgArray(items: readonly (string | null)[]): string {
  return (
    "{" +
    items.map((v) => (v === null ? "NULL" : '"' + v.replace(/[\\"]/g, "\\$&") + '"')).join(",") +
    "}"
  );
}

export async function fundAccount(
  f: LedgerFixture,
  acctId: string,
  ref: string,
  walletAtoms = "2000000",
  supplierAtoms = "2000000",
) {
  const credit = await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${ref}-cash`,
    amount_atoms: walletAtoms,
    kind: "CASH",
  });
  await f.ledger.rechargeSupplier({
    account_id: f.accountA.id,
    currency: "USD",
    external_ref: `${ref}-sup`,
    amount_atoms: supplierAtoms,
  });
  return credit;
}

export async function acquireReq(
  ledger: LedgerInstance,
  f: LedgerFixture,
  acctId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? fastUuid();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: acctId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-review",
    customer_atoms: "200",
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "100",
    expires_at: expiresAt,
    ...overrides,
  });
  return { requestId, attemptId, res };
}

export function settleReq(
  ledger: LedgerInstance,
  f: LedgerFixture,
  req: { requestId: string; attemptId: string },
  acctId: string,
  inputTokens: string,
  outputTokens: string,
  opts?: {
    api_key_id?: string | null;
    provider_request_id?: string;
    diagnostics?: InferenceAttemptWrite;
  },
) {
  return ledger.commitTerminal({
    request_id: req.requestId,
    billing_account_id: acctId,
    selected_attempt_id: req.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    billing_basis: "PROVIDER_USAGE",
    supplier_basis: "PROVIDER_USAGE",
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
    ...(opts?.api_key_id !== undefined ? { api_key_id: opts.api_key_id } : {}),
    ...(opts?.provider_request_id !== undefined
      ? { provider_request_id: opts.provider_request_id }
      : {}),
    ...(opts?.diagnostics !== undefined ? { diagnostics: opts.diagnostics } : {}),
  });
}

export async function warmLeasedFast(
  ledger: LedgerInstance,
  f: LedgerFixture,
  acctId: string,
  expiresAt: string,
) {
  const warm = await Promise.all(
    Array.from({ length: 4 }, () => acquireReq(ledger, f, acctId, expiresAt)),
  );
  expect(warm.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
  const settled = await Promise.all(warm.map((w) => settleReq(ledger, f, w, acctId, "2", "1")));
  expect(settled.every((r) => r.ok && !r.replayed)).toBe(true);
}

export async function createManualLeases(
  db: SQL,
  nodeId: string,
  walletId: string,
  lotId: string,
  accountId: string,
  walletAtoms: string,
  supplierAtoms: string,
  expiresAt: string,
) {
  const wlId = crypto.randomUUID();
  const slId = crypto.randomUUID();
  const allocs = [{ lot_id: lotId, amount_atoms: walletAtoms, expires_at_ms: null }];
  await db.begin(async (tx) => {
    await tx`UPDATE public.wallet_lots SET available_atoms = available_atoms - ${walletAtoms}::numeric, reserved_atoms = reserved_atoms + ${walletAtoms}::numeric WHERE id = ${lotId}::uuid`;
    await tx`UPDATE public.wallets SET available_atoms = available_atoms - ${walletAtoms}::numeric, reserved_atoms = reserved_atoms + ${walletAtoms}::numeric WHERE id = ${walletId}::uuid`;
    await tx`INSERT INTO public.wallet_leases (id, node_id, wallet_id, currency, lot_allocations, remaining_atoms, state, expires_at) VALUES (${wlId}::uuid, ${nodeId}, ${walletId}::uuid, 'PTS', ${allocs}::jsonb, ${walletAtoms}::numeric, 'ACTIVE', ${expiresAt}::timestamptz)`;
    await tx`UPDATE public.supplier_root_balances SET balance_atoms = balance_atoms - ${supplierAtoms}::numeric, revision = revision + 1 WHERE account_id = ${accountId}::uuid AND currency = 'USD'`;
    await tx`INSERT INTO public.supplier_cells (account_id, currency, cell, balance_atoms, reserved_atoms, spent_atoms, revision) VALUES (${accountId}::uuid, 'USD', 0, ${supplierAtoms}::numeric, ${supplierAtoms}::numeric, 0, 1) ON CONFLICT (account_id, currency, cell) DO UPDATE SET balance_atoms = public.supplier_cells.balance_atoms + ${supplierAtoms}::numeric, reserved_atoms = public.supplier_cells.reserved_atoms + ${supplierAtoms}::numeric, revision = public.supplier_cells.revision + 1`;
    await tx`INSERT INTO public.supplier_leases (id, node_id, account_id, currency, cell, remaining_atoms, state, expires_at) VALUES (${slId}::uuid, ${nodeId}, ${accountId}::uuid, 'USD', 0, ${supplierAtoms}::numeric, 'ACTIVE', ${expiresAt}::timestamptz)`;
  });
  return { wlId, slId };
}

export function fastEngine(db: SQL, overrides: LedgerOptions = {}) {
  return createLedgerEngine(db, {
    batchWindowMs: 2,
    maxBatchSize: 32,
    reservationMode: "leased_fast",
    leasedFastMinHeadroomMultiplier: 10,
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
    riskLimitsCacheMs: 500,
    ...overrides,
  });
}

export async function activeLeaseCounts(db: SQL) {
  const [row] = await db<{ wallet: number; supplier: number }[]>`
    SELECT
      (SELECT count(*)::int FROM public.wallet_leases WHERE state = 'ACTIVE') AS wallet,
      (SELECT count(*)::int FROM public.supplier_leases WHERE state = 'ACTIVE') AS supplier
  `;
  return row!;
}

export async function applyRolesSql(db: SQL): Promise<void> {
  const raw = await Bun.file(ROLES_SQL_URL).text();
  const conn = await db.reserve();
  try {
    await conn.unsafe(raw.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""));
  } finally {
    conn.release();
  }
}

export function asRole<T>(db: SQL, role: LedgerRole, run: (tx: SQL) => Promise<T>) {
  return db.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE ${role}`);
    return run(tx);
  });
}

export async function withRoleConnection<T>(
  db: SQL,
  role: LedgerRole,
  run: (conn: SQL) => Promise<T>,
): Promise<T> {
  const conn = await db.reserve();
  try {
    await conn.unsafe(`SET ROLE ${role}`);
    return await run(conn);
  } finally {
    await conn.unsafe("RESET ROLE").catch(() => undefined);
    conn.release();
  }
}

export async function waitForLockWaiter(db: SQL, querySubstring: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await db<{ pid: number }[]>`
      SELECT pid
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND query LIKE ${`%${querySubstring}%`}
      LIMIT 1
    `;
    if (row) return row.pid;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for lock waiter matching ${querySubstring}`);
}

export async function createApiKeyRow(
  db: SQL,
  acctId: string,
  name: string,
  spendLimitAtoms: string | null,
  window: "DAILY" | "MONTHLY" | "LIFETIME" = "DAILY",
): Promise<string> {
  const id = crypto.randomUUID();
  await db`
    INSERT INTO public.api_keys (
      id, billing_account_id, name, prefix, verifier, enabled, spend_limit_atoms, spend_limit_window
    ) VALUES (
      ${id}::uuid, ${acctId}::uuid, ${name}, ${`sk-${name.slice(0, 8)}`}, ${`ver-${id}`},
      true, ${spendLimitAtoms}::numeric, ${window}
    )
  `;
  return id;
}

export function wrapDbForAcquireFault(
  db: SQL,
  faultForRequest: (requestIds: readonly string[]) => Promise<never> | null,
): SQL {
  const fragmentRequests = new WeakMap<object, string[]>();
  return new Proxy(db, {
    apply(target, _thisArg, argArray: unknown[]) {
      const first = argArray[0];
      if (Array.isArray(first) && typeof first[0] === "string") {
        if (first[0].includes("public.acquire_leased_holds(")) {
          const reqs = Array.isArray(argArray[4]) ? argArray[4].map((v) => String(v)) : [];
          const fragment = Reflect.apply(target, target, argArray) as object;
          if (typeof fragment === "object" && fragment !== null) {
            fragmentRequests.set(fragment, reqs);
          }
          return fragment;
        }
        for (let i = 1; i < argArray.length; i++) {
          const val = argArray[i];
          if (typeof val === "object" && val !== null) {
            const reqs = fragmentRequests.get(val);
            if (reqs) {
              const fault = faultForRequest(reqs);
              if (fault) return fault;
            }
          }
        }
      }
      return Reflect.apply(target, target, argArray);
    },
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function triggerPgStatementTimeout(db: SQL): Promise<never> {
  return db.begin(async (tx) => {
    await tx`SET LOCAL statement_timeout = '1ms'`;
    await tx`SELECT pg_sleep(0.05)`;
    throw new Error("Expected statement timeout");
  });
}

export function callAcquireRpc(
  tx: SQL,
  p: {
    nodeId: string;
    wlId: string;
    slId: string;
    requestId: string;
    billingAccountId: string;
    walletId: string;
    accountId: string;
    channelId: string;
    atoms: string;
    supplierAtoms?: string;
    idempotencyKey?: string | null;
    expiresAt: string;
    attemptId?: string;
  },
) {
  const attempt = JSON.stringify([
    {
      attempt_id: p.attemptId ?? crypto.randomUUID(),
      account_id: p.accountId,
      channel_id: p.channelId,
      currency: "USD",
      cell: 0,
      held_atoms: p.supplierAtoms ?? p.atoms,
      state: "HELD",
    },
  ]);
  const n = pgArray([null]);
  return tx<{ admitted: string[] }[]>`
    SELECT public.acquire_leased_holds(
      ${p.nodeId}, ${pgArray([p.wlId])}::uuid[], ${pgArray([p.slId])}::uuid[],
      ${pgArray([p.requestId])}::uuid[], ${pgArray([p.billingAccountId])}::uuid[], ${pgArray([p.walletId])}::uuid[],
      ${n}::uuid[], ${n}::uuid[], ${n}::numeric[], ${n}::numeric[],
      ${pgArray(["chat"])}::text[], ${pgArray(["gpt-4o"])}::text[], ${pgArray(["fp-rpc"])}::text[],
      ${pgArray([p.atoms])}::numeric[], ${pgArray([attempt])}::text[],
      ${pgArray([p.wlId])}::uuid[], ${pgArray([p.slId])}::uuid[], ${pgArray([p.expiresAt])}::timestamptz[],
      ${pgArray([p.idempotencyKey ?? null])}::text[]
    ) AS admitted
  `;
}

export function callFastCommitRpc(
  tx: SQL,
  p: {
    requestId: string;
    billingAccountId: string;
    walletId: string;
    apiKeyId?: string | null;
    wlId: string;
    slId: string;
    attemptId: string;
    channelId: string;
    billingPriceId: string;
    costVersionId: string;
    customerAtoms: string;
    supplierAtoms: string;
    expiresAt: string;
    observedBasis?: boolean;
  },
) {
  const nowIso = new Date().toISOString();
  const renewIso = new Date(Date.now() + 10_000).toISOString();
  const n = pgArray([null]);
  return tx<{ res: { fast: boolean } }[]>`
    SELECT public.commit_leased_fast_batch(
      ${pgArray([crypto.randomUUID()])}::uuid[], ${pgArray([crypto.randomUUID()])}::uuid[], ${pgArray([p.requestId])}::uuid[],
      ${pgArray([p.billingAccountId])}::uuid[], ${pgArray([p.walletId])}::uuid[],
      ${pgArray([p.apiKeyId ?? null])}::uuid[], ${n}::uuid[], ${n}::numeric[], ${n}::numeric[],
      ${pgArray([p.wlId])}::uuid[], ${pgArray([p.slId])}::uuid[], ${pgArray([p.attemptId])}::uuid[], ${pgArray([p.channelId])}::uuid[],
      ${pgArray(["gpt-4o"])}::text[], ${pgArray(["chat"])}::text[], ${pgArray(["PTS"])}::text[],
      ${pgArray([p.billingPriceId])}::uuid[], ${pgArray([p.costVersionId])}::uuid[],
      ${pgArray(['{"input_tokens":"1","output_tokens":"1"}'])}::text[], ${pgArray(["0".repeat(64)])}::text[],
      ${pgArray([p.customerAtoms])}::numeric[], ${pgArray([p.supplierAtoms])}::numeric[],
      ${pgArray(["USD"])}::text[], ${pgArray(["[]"])}::text[], ${pgArray(["CHARGE_CUSTOMER"])}::text[],
      ${p.expiresAt}::timestamptz, ${renewIso}::timestamptz, ${nowIso}::timestamptz, false,
      ${pgArray([p.observedBasis ? "true" : "false"])}::boolean[]
    ) AS res
  `;
}

export function makeRequestLogRow(
  id: string,
  status: number,
  transport: "http" | "sse",
  errorCode: string | null = null,
): InferenceRequestLog {
  return {
    request_id: id,
    client_ip: null,
    billing_request_id: null,
    billing_account_id: null,
    api_key_id: null,
    enterprise_member_id: null,
    operation: "chat",
    started_at: new Date().toISOString(),
    duration_ms: 5,
    status,
    model: "gpt-4o",
    channel: "ch",
    error_code: errorCode,
    error_message: null,
    attempts: [],
    diagnostics: {
      outcome: status >= 400 ? "failed" : "succeeded",
      client_transport: transport,
      client_http_status: status,
    },
  };
}
