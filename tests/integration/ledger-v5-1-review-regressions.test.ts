import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import {
  createLedgerEngine,
  createLedgerQueries,
  fastUuid,
  getApiKeySpend,
  resetApiKeySpendWithEpoch,
  type AcquireHoldInput,
  type CommitTerminalInput,
  type LedgerOptions,
  type SpendLimitWindow,
} from "@gateway/ledger";
import { expandIncomingOutboxEvents } from "../../apps/console-api/src/outbox-batch.ts";
import { createInternalApi } from "../../apps/gateway/src/internal-api.ts";
import { reduceConversationReservation } from "../../packages/ledger/src/conversation-reservation.ts";
import { nextSpendWindowBoundaryMs } from "../../packages/ledger/src/key-leases.ts";
import { createLeaseManager } from "../../packages/ledger/src/lease-manager.ts";
import { createLeasedFastController } from "../../packages/ledger/src/leased-fast.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const CONSERVATION_CLEAN = {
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

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Ledger = ReturnType<typeof createLedgerEngine>;

function makeEngine(db: SQL, options: LedgerOptions = {}) {
  return createLedgerEngine(db, {
    batchWindowMs: 2,
    maxBatchSize: 64,
    leaseIdleReleaseMs: 30_000,
    walletLeaseIdleReleaseMs: 30_000,
    ...options,
  });
}

async function setupFundedKey(
  f: Fixture,
  tag: string,
  spendLimitAtoms: string | null,
  spendLimitWindow: SpendLimitWindow = "DAILY",
) {
  const acctId = f.billingAccount.id;
  await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${tag}-cash`,
    amount_atoms: "10000000",
    kind: "CASH",
  });
  await f.ledger.rechargeSupplier({
    account_id: f.accountA.id,
    currency: "USD",
    external_ref: `${tag}-sup-a`,
    amount_atoms: "10000000",
  });
  const keyFields = {
    billing_account_id: acctId,
    name: `k-${tag}`,
    verifier: `v-${tag}`,
    prefix: `stg_${tag.slice(0, 6)}`,
  };
  const key = await f.catalog.upsertApiKey({
    ...keyFields,
    spend_limit_atoms: spendLimitAtoms,
    spend_limit_window: spendLimitWindow,
  });
  return { acctId, key, keyFields };
}

async function acquireReq(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  apiKeyId: string | null,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? fastUuid();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: acctId,
    api_key_id: apiKeyId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-r1-reg",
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

function settleReq(
  ledger: Ledger,
  f: Fixture,
  req: { requestId: string; attemptId: string },
  acctId: string,
  inputTokens: string,
  outputTokens = "0",
  overrides: Partial<CommitTerminalInput> = {},
) {
  return ledger.commitTerminal({
    request_id: req.requestId,
    billing_account_id: acctId,
    selected_attempt_id: req.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
    ...overrides,
  });
}

async function warmKeyLeases(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  apiKeyId: string,
  expiresAt: string,
  customerAtoms = "200",
) {
  const warm = await Promise.all(
    Array.from({ length: 4 }, () =>
      acquireReq(ledger, f, acctId, apiKeyId, expiresAt, { customer_atoms: customerAtoms }),
    ),
  );
  expect(warm.every((w) => w.res.ok)).toBe(true);
  const settled = await Promise.all(
    warm.map((w) => settleReq(ledger, f, w, acctId, customerAtoms)),
  );
  expect(settled.every((s) => s.ok && !s.replayed)).toBe(true);
}

const readKeyCounters = (db: SQL, keyId: string) =>
  db<{ spent_atoms: string; monthly_spent_atoms: string; lifetime_spent_atoms: string }[]>`
    SELECT spent_atoms::text, monthly_spent_atoms::text, lifetime_spent_atoms::text
    FROM public.api_keys WHERE id = ${keyId}::uuid
  `.then((rows) => rows[0]);

test("R1 B1 symptom: PUT /internal/v1/api-keys and POST /internal/v1/api-keys/:keyId/reset-spend invalidate local and cluster api_key_leases without overdraft", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "b1-inv", "500000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const ledgerA = makeEngine(db, { reservationMode: "leased_fast" });
    const ledgerB = makeEngine(db, { reservationMode: "leased_fast" });
    const publishedEpochs: number[] = [];
    const adminToken = "s".repeat(48);
    const internal = createInternalApi({
      db,
      onAuditFailure: () => undefined,
      config: {
        maxBodyBytes: 1024 * 1024,
        keyPepper: "test-pepper",
        internalCredentials: [
          {
            id: "sec-admin",
            token_sha256: new Bun.CryptoHasher("sha256").update(adminToken).digest("hex"),
            roles: ["security", "auditor"],
            consumers: [],
          },
        ],
      } as never,
      catalog: f.catalog,
      ledger: ledgerA,
      queries: createLedgerQueries(db),
      asyncTasks: {} as never,
      snapshot: {
        isLoaded: () => true,
        refreshTo: async () => undefined,
      } as never,
      router: {} as never,
      cluster: {
        publishConfigEpoch: (epoch: number) => {
          publishedEpochs.push(epoch);
          ledgerB.invalidateFastCaches();
        },
      } as never,
      pluginEngine: {} as never,
      wasmExecutor: null,
    });
    const postInternal = (method: "PUT" | "POST", path: string, body: Record<string, unknown>) =>
      internal.app.fetch(
        new Request(`http://gw.local${path}`, {
          method,
          headers: {
            authorization: `Bearer ${adminToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    try {
      await warmKeyLeases(ledgerA, f, acctId, key.id, expiresAt);
      await warmKeyLeases(ledgerB, f, acctId, key.id, expiresAt);
      const [activeBefore] = await db<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.api_key_leases WHERE api_key_id = ${key.id}::uuid AND state = 'ACTIVE'
      `;
      expect(activeBefore?.n).toBe(2);

      const putKey = (name: string, spendLimitAtoms: string) =>
        postInternal("PUT", "/internal/v1/api-keys", {
          id: key.id,
          billing_account_id: acctId,
          name,
          role: "INVOKER",
          allowed_cidrs: [],
          models: [],
          operations: [],
          enabled: true,
          spend_limit_atoms: spendLimitAtoms,
          spend_limit_window: "DAILY",
        });

      expect((await putKey("k-b1-lowered", "1700")).status).toBe(200);
      expect(publishedEpochs.length).toBe(1);

      const overA = await acquireReq(ledgerA, f, acctId, key.id, expiresAt, {
        customer_atoms: "200",
      });
      expect(overA.res).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });
      const overB = await acquireReq(ledgerB, f, acctId, key.id, expiresAt, {
        customer_atoms: "200",
      });
      expect(overB.res).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });

      const exactA = await acquireReq(ledgerA, f, acctId, key.id, expiresAt, {
        customer_atoms: "100",
      });
      expect(exactA.res).toMatchObject({ ok: true });
      expect((await settleReq(ledgerA, f, exactA, acctId, "100")).ok).toBe(true);
      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("1700");

      expect((await putKey("k-b1-raised", "500000")).status).toBe(200);
      await warmKeyLeases(ledgerA, f, acctId, key.id, expiresAt);
      await warmKeyLeases(ledgerB, f, acctId, key.id, expiresAt);

      const resetRes = await postInternal("POST", `/internal/v1/api-keys/${key.id}/reset-spend`, {
        reason: "b1 reset",
      });
      expect(resetRes.status).toBe(200);
      expect(await resetRes.json()).toMatchObject({ spent_atoms: "0", reserved_atoms: "0" });
      expect(publishedEpochs.length).toBe(3);

      const postResetA = await acquireReq(ledgerA, f, acctId, key.id, expiresAt);
      expect(postResetA.res.ok).toBe(true);
      expect(
        await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${postResetA.requestId}::uuid`,
      ).toEqual([{ n: 1 }]);
      expect((await settleReq(ledgerA, f, postResetA, acctId, "150")).ok).toBe(true);
      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("150");

      await warmKeyLeases(ledgerB, f, acctId, key.id, expiresAt);
      const staleFast = await acquireReq(ledgerB, f, acctId, key.id, expiresAt);
      expect(staleFast.res.ok).toBe(true);
      expect(
        await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${staleFast.requestId}::uuid`,
      ).toEqual([{ n: 0 }]);

      await resetApiKeySpendWithEpoch(db, key.id);
      const settledAfterFallback = await settleReq(ledgerB, f, staleFast, acctId, "125");
      expect(settledAfterFallback).toMatchObject({ ok: true, customer_atoms: "125" });

      const nextAfterFallback = await acquireReq(ledgerB, f, acctId, key.id, expiresAt);
      expect(nextAfterFallback.res.ok).toBe(true);
      expect(
        await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${nextAfterFallback.requestId}::uuid`,
      ).toEqual([{ n: 1 }]);
      expect((await settleReq(ledgerB, f, nextAfterFallback, acctId, "75")).ok).toBe(true);
      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("200");
    } finally {
      await ledgerA.drain();
      await ledgerB.drain();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("R1 B2 symptom: LIFETIME api_key_lease in month 2+ caps window_expires_at at next UTC month, credits monthly_spent_atoms, and avoids month rollover bleed", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "b2-life", "500000", "LIFETIME");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const ledger = makeEngine(db, { reservationMode: "leased_fast" });
    const worker = makeEngine(db, { enableLeases: false });

    try {
      await db`
        UPDATE public.api_keys
        SET spend_window_start = (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '45 days') AT TIME ZONE 'UTC',
            spend_window_changed_at = (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '45 days') AT TIME ZONE 'UTC',
            lifetime_window_start = (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '45 days') AT TIME ZONE 'UTC',
            monthly_window_start = date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
            spent_atoms = 1000,
            monthly_spent_atoms = 0,
            lifetime_spent_atoms = 1000
        WHERE id = ${key.id}::uuid
      `;

      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
      const [lease] = await db<
        { id: string; window_start_ms: number; window_expires_ms: number | null; now_ms: number }[]
      >`
        SELECT id::text,
          floor(extract(epoch FROM window_start) * 1000)::float8 AS window_start_ms,
          floor(extract(epoch FROM window_expires_at) * 1000)::float8 AS window_expires_ms,
          floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now_ms
        FROM public.api_key_leases
        WHERE api_key_id = ${key.id}::uuid AND state = 'ACTIVE'
      `;
      expect(lease).toBeDefined();
      const expectedNextMonth = nextSpendWindowBoundaryMs("LIFETIME", Number(lease!.now_ms));
      const nowDate = new Date(Number(lease!.now_ms));
      const thisMonthStart = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1);
      expect(Number(lease!.window_expires_ms)).toBe(expectedNextMonth);
      expect(Number(lease!.window_start_ms)).toBeGreaterThanOrEqual(thisMonthStart);

      const [r1, r2] = await Promise.all([
        acquireReq(ledger, f, acctId, key.id, expiresAt),
        acquireReq(ledger, f, acctId, key.id, expiresAt),
      ]);
      expect(r1!.res.ok && r2!.res.ok).toBe(true);
      expect(
        await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id IN (${r1!.requestId}::uuid, ${r2!.requestId}::uuid)`,
      ).toEqual([{ n: 0 }]);
      const [s1, s2] = await Promise.all([
        settleReq(ledger, f, r1!, acctId, "200"),
        settleReq(ledger, f, r2!, acctId, "200"),
      ]);
      if (!s1?.ok || !s2?.ok) throw new Error("Expected holdless LIFETIME charges to settle");

      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("2200");
      await ledger.releaseIdleLeases();
      expect(await readKeyCounters(db, key.id)).toEqual({
        spent_atoms: "2200",
        monthly_spent_atoms: "1200",
        lifetime_spent_atoms: "2200",
      });

      await ledger.refundCharge({
        charge_id: s1.charge_id,
        external_ref: "b2-life-refund",
        amount_atoms: "50",
        reason: "month-2 lifetime refund",
      });
      expect(await readKeyCounters(db, key.id)).toEqual({
        spent_atoms: "2150",
        monthly_spent_atoms: "1150",
        lifetime_spent_atoms: "2150",
      });

      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
      const r3 = await acquireReq(ledger, f, acctId, key.id, expiresAt);
      expect(r3.res.ok).toBe(true);
      expect((await settleReq(ledger, f, r3, acctId, "200")).ok).toBe(true);

      await db`
        UPDATE public.api_keys
        SET monthly_window_start = (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month') AT TIME ZONE 'UTC',
            monthly_spent_atoms = 500
        WHERE id = ${key.id}::uuid
      `;
      await db`
        UPDATE public.api_key_leases
        SET window_start = (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '15 days') AT TIME ZONE 'UTC',
            window_expires_at = date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
            expires_at = clock_timestamp() - interval '5 seconds'
        WHERE api_key_id = ${key.id}::uuid AND state = 'ACTIVE'
      `;
      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("3150");
      expect(await worker.sweepExpiredLeases()).toBeGreaterThanOrEqual(1);
      expect(await readKeyCounters(db, key.id)).toEqual({
        spent_atoms: "3150",
        monthly_spent_atoms: "0",
        lifetime_spent_atoms: "3150",
      });
    } finally {
      await ledger.drain();
      await worker.drain();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("R1 H1 symptom: resetApiKeySpend assigns one identical timestamp across all three window starts and subsequent leased spend updates all three counters", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "h1-reset", "500000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const ledger = makeEngine(db, { reservationMode: "leased_fast" });

    try {
      const [beforeEpoch] = await db<{ version: number }[]>`
        SELECT version::int AS version FROM public.config_epoch WHERE id = 1
      `;
      let prevEpoch = Number(beforeEpoch!.version);
      for (let i = 0; i < 5; i++) {
        const res = await resetApiKeySpendWithEpoch(db, key.id);
        expect(res).not.toBeNull();
        expect(res!.config_epoch).toBe(prevEpoch + 1);
        prevEpoch = res!.config_epoch;
        const [tsCheck] = await db<{ all_equal: boolean }[]>`
          SELECT (spend_window_start = monthly_window_start
            AND monthly_window_start = lifetime_window_start) AS all_equal
          FROM public.api_keys WHERE id = ${key.id}::uuid
        `;
        expect(tsCheck?.all_equal).toBe(true);
      }

      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
      const req = await acquireReq(ledger, f, acctId, key.id, expiresAt);
      expect(req.res.ok).toBe(true);
      expect((await settleReq(ledger, f, req, acctId, "150")).ok).toBe(true);
      await ledger.releaseIdleLeases();
      expect(await readKeyCounters(db, key.id)).toEqual({
        spent_atoms: "950",
        monthly_spent_atoms: "950",
        lifetime_spent_atoms: "950",
      });
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("R1 M1 symptom: prune_ledger_hot_tables prunes old RELEASED and key_spend_counted direct-settled holds while retaining uncounted legacy holds", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "m1-prune", "500000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const strictLedger = makeEngine(db, { reservationMode: "strict" });

    try {
      const directReleased = await acquireReq(f.ledger, f, acctId, key.id, expiresAt);
      expect(directReleased.res.ok).toBe(true);
      expect(await f.ledger.releaseHold(directReleased.requestId)).toBe(true);

      const directSettled = await acquireReq(f.ledger, f, acctId, key.id, expiresAt);
      expect(directSettled.res.ok).toBe(true);
      const settledRes = await settleReq(f.ledger, f, directSettled, acctId, "100");
      if (!settledRes.ok) throw new Error("Expected direct settlement");

      const legacySettled = await acquireReq(f.ledger, f, acctId, key.id, expiresAt);
      expect(legacySettled.res.ok).toBe(true);
      const legacyRes = await settleReq(f.ledger, f, legacySettled, acctId, "80");
      if (!legacyRes.ok) throw new Error("Expected legacy settlement");
      await db`UPDATE public.billing_charges SET key_spend_counted = false WHERE id = ${legacyRes.charge_id}::uuid`;

      await warmKeyLeases(strictLedger, f, acctId, key.id, expiresAt);
      const leasedReleased = await acquireReq(strictLedger, f, acctId, key.id, expiresAt);
      expect(leasedReleased.res.ok).toBe(true);
      expect(await strictLedger.releaseHold(leasedReleased.requestId)).toBe(true);
      await strictLedger.releaseIdleLeases();

      const ids = [
        directReleased.requestId,
        directSettled.requestId,
        legacySettled.requestId,
        leasedReleased.requestId,
      ];
      await db`UPDATE public.billing_holds SET closed_at = now() - interval '60 days' WHERE request_id = ANY(${ids}::uuid[])`;
      const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const [pruned] = await db<{ res: { pruned_holds: number } }[]>`
        SELECT public.prune_ledger_hot_tables(${cutoff}::timestamptz, ${cutoff}::timestamptz, ${cutoff}::timestamptz, 100) AS res
      `;
      expect(pruned!.res.pruned_holds).toBe(3);
      const remaining = await db<{ request_id: string }[]>`
        SELECT request_id::text FROM public.billing_holds WHERE request_id = ANY(${ids}::uuid[])
      `;
      expect(remaining.map((r) => r.request_id)).toEqual([legacySettled.requestId]);
      await f.ledger.refundCharge({
        charge_id: settledRes.charge_id,
        external_ref: "m1-pruned-refund",
        amount_atoms: "30",
        reason: "refund after hold prune",
      });
      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("950");
      await db`UPDATE public.api_keys SET spend_limit_atoms = NULL WHERE id = ${key.id}::uuid`;
      expect((await getApiKeySpend(db, key.id))?.spent_atoms).toBe("950");
    } finally {
      await strictLedger.drain();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("R1 M2 symptom: getApiKeySpend uses REPEATABLE READ READ ONLY and stays exact without torn reads during concurrent api_key_lease closure", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "m2-rr", "500000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const ledger = makeEngine(db, { reservationMode: "leased_fast" });

    try {
      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
      const fastReqs = await Promise.all(
        Array.from({ length: 5 }, () => acquireReq(ledger, f, acctId, key.id, expiresAt)),
      );
      expect(fastReqs.every((r) => r.res.ok)).toBe(true);
      const settled = await Promise.all(
        fastReqs.map((r) => settleReq(ledger, f, r, acctId, "200")),
      );
      expect(settled.every((s) => s.ok)).toBe(true);

      const seenModes: string[] = [];
      const spiedDb = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "begin") {
            return (...args: unknown[]) => {
              if (typeof args[0] === "string") seenModes.push(args[0]);
              return (target.begin as (...a: unknown[]) => unknown)(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const [snapshots] = await Promise.all([
        Promise.all(Array.from({ length: 25 }, () => getApiKeySpend(spiedDb, key.id))),
        ledger.releaseIdleLeases(),
      ]);
      expect(seenModes.length).toBe(25);
      expect(
        seenModes.every((m) => m.toUpperCase() === "ISOLATION LEVEL REPEATABLE READ READ ONLY"),
      ).toBe(true);
      for (const snap of snapshots) {
        expect(snap).toMatchObject({ spent_atoms: "1800", reserved_atoms: "0" });
      }
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("R1 M3, M4, and L1 symptoms: no FK on billing_holds.api_key_lease_id, strict-mode isKeySpendLimited hint works, and conversation reservation skips key-leased holds", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "m34l1", "500000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const strictLedger = makeEngine(db, { reservationMode: "strict" });
    const rawLeases = createLeaseManager(db, { enableLeases: false }, 16);

    try {
      const fkRows = await db<{ conname: string }[]>`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.billing_holds'::regclass
          AND confrelid = 'public.api_key_leases'::regclass
      `;
      expect([...fkRows]).toEqual([]);

      await warmKeyLeases(strictLedger, f, acctId, key.id, expiresAt);
      const leasedReq = await acquireReq(strictLedger, f, acctId, key.id, expiresAt);
      expect(leasedReq.res.ok).toBe(true);
      const [holdMeta] = await db<{ api_key_lease_id: string | null }[]>`
        SELECT api_key_lease_id::text FROM public.billing_holds WHERE request_id = ${leasedReq.requestId}::uuid
      `;
      expect(holdMeta?.api_key_lease_id).not.toBeNull();
      expect((await settleReq(strictLedger, f, leasedReq, acctId, "100")).ok).toBe(true);
      await strictLedger.releaseIdleLeases();
      await db`DELETE FROM public.api_key_leases WHERE id = ${holdMeta!.api_key_lease_id}::uuid`;
      expect(
        await db`SELECT count(*)::int AS n FROM public.api_key_leases WHERE id = ${holdMeta!.api_key_lease_id}::uuid`,
      ).toEqual([{ n: 0 }]);

      const strictFast = createLeasedFastController(db, rawLeases, {
        reservationMode: "strict",
        minHeadroomMultiplier: 10,
        riskLimitsCacheMs: 500,
      });
      expect(strictFast.enabled).toBe(false);
      expect(strictFast.isKeySpendLimited(acctId, key.id)).toBe(false);
      strictFast.recordAccountEligibility(acctId, key.id, true, true);
      expect(strictFast.isKeySpendLimited(acctId, key.id)).toBe(true);
      strictFast.invalidateAccount(acctId);
      expect(strictFast.isKeySpendLimited(acctId, key.id)).toBe(false);

      const usdAcct = await f.catalog.upsertBillingAccount({
        name: "l1-usd",
        currency: "USD",
        rpm: 1000,
        tpm: 1000000,
        concurrency: 100,
      });
      await f.ledger.creditWallet({
        billing_account_id: usdAcct.id,
        currency: "USD",
        external_ref: "l1-usd-cash",
        amount_atoms: "100000",
        kind: "CASH",
      });
      const usdKey = await f.catalog.upsertApiKey({
        billing_account_id: usdAcct.id,
        name: "k-l1u",
        verifier: "v-l1u",
        prefix: "stg_l1u",
        spend_limit_atoms: "50000",
        spend_limit_window: "DAILY",
      });
      const convPrice = await f.catalog.createPriceVersion({
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: {
          input_tokens: { numerator: "2", denominator: "1" },
          cached_input_tokens: { numerator: "1", denominator: "1" },
          output_tokens: { numerator: "2", denominator: "1" },
        },
      });
      const convHold = await acquireReq(f.ledger, f, usdAcct.id, usdKey.id, expiresAt, {
        currency: "USD",
        customer_atoms: "1000",
        customer_price_version_id: convPrice.id,
        pricing_terms: {
          customer: { currency: "USD", rates: convPrice.rates, basis: "PROVIDER_USAGE" },
          supplier: { currency: "USD", rates: f.costPrice.rates, basis: "PROVIDER_USAGE" },
        },
        usage_authorization: {
          conversation_v1: {
            transport: "json",
            adapter_version_id: crypto.randomUUID(),
            upstream_model: "gpt-4o",
          },
          cache_evidence: "required",
          output_tokens: "100",
          hosted_tools: {},
        },
      });
      expect(convHold.res).toMatchObject({ ok: true });
      const deliveryWrite = {
        write_result: "completed",
        missing_dimensions: ["cached_input_tokens"],
        original_held_atoms: "1000",
        leased: false,
        prompt_tokens: "10",
        output_tokens: "10",
      };
      await db`
        UPDATE public.billing_holds
        SET state = 'UNKNOWN', customer_deadline_at = clock_timestamp() + interval '5 minutes',
            reconciliation_reason = 'usage_incomplete', api_key_lease_id = ${crypto.randomUUID()}::uuid,
            supplier_holds = jsonb_set(supplier_holds, '{0,state}', '"UNKNOWN"'::jsonb),
            delivery_write = ${deliveryWrite}::jsonb
        WHERE request_id = ${convHold.requestId}::uuid
      `;
      const heldAtoms = () =>
        db<{ held_atoms: string }[]>`
          SELECT held_atoms::text FROM public.billing_holds WHERE request_id = ${convHold.requestId}::uuid
        `.then((r) => r[0]?.held_atoms);
      await db.begin((tx) => reduceConversationReservation(tx, convHold.requestId));
      expect(await heldAtoms()).toBe("1000");

      await db`UPDATE public.billing_holds SET api_key_lease_id = NULL WHERE request_id = ${convHold.requestId}::uuid`;
      await db.begin((tx) => reduceConversationReservation(tx, convHold.requestId));
      expect(await heldAtoms()).toBe("40");
      expect(await f.ledger.releaseHold(convHold.requestId)).toBe(true);
    } finally {
      await strictLedger.drain();
      await rawLeases.releaseIdleLeases();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("R1 WAL Polish 1 & 2: redundant api_key charge index dropped, listCharges/getApiKeySpend exact, and Outbox v2 base64url + dict.usages lossless with strict validation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key: key1 } = await setupFundedKey(f, "wal-k1", null, "LIFETIME");
    const key2 = await f.catalog.upsertApiKey({
      billing_account_id: acctId,
      name: "k-wal-k2",
      verifier: "v-wal-k2",
      prefix: "stg_walk2",
      spend_limit_atoms: null,
      spend_limit_window: "LIFETIME",
    });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const queries = createLedgerQueries(db);
    const fastLedger = makeEngine(db, {
      reservationMode: "leased_fast",
      outboxCoalescingMode: "batch",
      batchWindowMs: 20,
    });

    try {
      const idx = await db<{ indexname: string }[]>`
        SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'billing_charges'
          AND indexname = 'billing_charges_api_key_created_idx'
      `;
      expect([...idx]).toEqual([]);

      await warmKeyLeases(fastLedger, f, acctId, key1.id, expiresAt);
      await db`DELETE FROM public.outbox_events`;
      const k1Reqs = await Promise.all(
        Array.from({ length: 4 }, () => acquireReq(fastLedger, f, acctId, key1.id, expiresAt)),
      );
      const k2Req = await acquireReq(fastLedger, f, acctId, key2.id, expiresAt);
      expect(k1Reqs.every((r) => r.res.ok) && k2Req.res.ok).toBe(true);
      const settled = await Promise.all([
        ...k1Reqs.map((r) => settleReq(fastLedger, f, r, acctId, "50", "50")),
        settleReq(fastLedger, f, k2Req, acctId, "60", "40"),
      ]);
      expect(settled.every((s) => s.ok)).toBe(true);

      const byKey1 = await queries.listCharges({ api_key_id: key1.id });
      expect(byKey1.total).toBe(8);
      expect(byKey1.items.every((c) => c.apiKeyId === key1.id)).toBe(true);
      const byKey2 = await queries.listCharges({ api_key_id: key2.id });
      expect(byKey2.total).toBe(1);
      expect(byKey2.items[0]?.requestId).toBe(k2Req.requestId);
      expect(await queries.listCharges({ api_key_id: crypto.randomUUID() })).toMatchObject({
        items: [],
        total: 0,
      });
      expect((await getApiKeySpend(db, key1.id))?.spent_atoms).toBe("1200");
      expect((await getApiKeySpend(db, key2.id))?.spent_atoms).toBe("100");

      type OutboxV2Row = {
        seq: string;
        event_id: string;
        kind: string;
        request_id: string | null;
        billing_account_id: string;
        payload: {
          version: number;
          count: number;
          dict: Record<string, unknown[]>;
          rows: unknown[][];
        };
      };
      const outbox = await db<OutboxV2Row[]>`
        SELECT seq::text, event_id::text, kind, request_id::text, billing_account_id::text, payload
        FROM public.outbox_events ORDER BY seq ASC`;
      expect(outbox).toHaveLength(1);
      const batch = outbox[0]!;
      expect(batch).toMatchObject({
        kind: "billing.settled_batch",
        payload: { version: 2, count: 5 },
      });
      expect(batch.payload.dict.usages).toHaveLength(2);
      const isB64 = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{22}$/.test(v);
      const dictOk =
        (["accounts", "channels"] as const).every((k) => batch.payload.dict[k]!.every(isB64)) &&
        (["keys", "overrides"] as const).every((k) =>
          batch.payload.dict[k]!.every((v) => v === null || isB64(v)),
        );
      const rowsOk = batch.payload.rows.every(
        (r) => [0, 1, 2, 3].every((c) => isB64(r[c])) && typeof r[12] === "number",
      );
      expect(dictOk && rowsOk).toBe(true);
      const expanded = expandIncomingOutboxEvents([batch]);
      expect(expanded.map((e) => e.request_id).toSorted()).toEqual(
        [...k1Reqs.map((r) => r.requestId), k2Req.requestId].toSorted(),
      );
      const bad = `${String(batch.payload.rows[0]![0]).slice(0, 21)}B`;
      expect(Buffer.from(bad, "base64url").toString("base64url")).not.toBe(bad);
      const [r0, ...restRows] = batch.payload.rows;
      const badRow = {
        ...batch,
        payload: { ...batch.payload, rows: [[bad, ...r0!.slice(1)], ...restRows] },
      };
      const badDict = {
        ...batch,
        payload: { ...batch.payload, dict: { ...batch.payload.dict, accounts: [bad] } },
      };
      expect(() => expandIncomingOutboxEvents([badRow])).toThrow(GatewayError);
      expect(() => expandIncomingOutboxEvents([badDict])).toThrow(GatewayError);
    } finally {
      await fastLedger.drain();
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));
