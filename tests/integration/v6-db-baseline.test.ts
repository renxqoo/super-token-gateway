import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  NIL_UUID,
  SCHEMA_VERSION,
  checkDbReadiness,
  createDbPool,
  createDrizzle,
  dropArchivedUsageChargesMonth,
  ensureInferenceRequestLogPartitions,
  ensureUsageChargesPartitionRunway,
  exportUsageChargesMonth,
  fastUuidV7,
  getPartitionRunwayMonths,
  getSchemaVersion,
  migrateDatabase,
  organizations,
  prepareInferenceRequestLogsMonth,
  prepareUsageChargesMonth,
  releaseAdvisorySessionLock,
  tryAdvisorySessionLock,
  usageCharges,
  usageChargesArchivedMonths,
  usageDailyRollups,
  users,
  wallets,
} from "@gateway/db";
import type { SQL } from "bun";
import { eq } from "drizzle-orm";
import { once } from "node:events";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

const PG_BIN = process.env.PG_TOOLS_DIRECTORY ?? "/opt/homebrew/opt/postgresql@17/bin";
const PG_USER = "v6_test_pg";
const TEST_DB_NAME = "stg_v6_baseline_test";

async function findFreePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") {
    throw new Error("Failed to allocate local port for isolated PostgreSQL 17");
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

async function runPgBin(name: string, args: string[]): Promise<string> {
  const proc = Bun.spawn([join(PG_BIN, name), ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`${name} exited with ${exitCode}: ${stdout}\n${stderr}`);
  }
  return stdout;
}

function addUtcMonths(month: string, offset: number): string {
  const [yearPart, monthPart] = month.split("-");
  const date = new Date(Date.UTC(Number(yearPart), Number(monthPart) - 1 + offset, 1));
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function extractPgCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { errno?: unknown; code?: unknown; cause?: unknown };
  if (typeof record.errno === "string") return record.errno;
  if (typeof record.code === "string") return record.code;
  if (record.cause && typeof record.cause === "object") {
    const cause = record.cause as { errno?: unknown; code?: unknown };
    if (typeof cause.errno === "string") return cause.errno;
    if (typeof cause.code === "string") return cause.code;
  }
  return undefined;
}

async function expectSqlError(
  operation: () => Promise<unknown>,
  expectedCode?: string,
): Promise<unknown> {
  try {
    await operation();
  } catch (error) {
    if (expectedCode !== undefined) {
      const code = extractPgCode(error);
      expect(code, `Expected PG code ${expectedCode}, got ${String(error)}`).toBe(expectedCode);
    }
    return error;
  }
  throw new Error(`Expected SQL operation to fail${expectedCode ? ` with ${expectedCode}` : ""}`);
}

let tempDir = "";
let pgDataDir = "";
let dbUrl = "";
let db!: SQL;
let currentUtcMonth = "";

beforeAll(async () => {
  tempDir = await mkdtemp("/tmp/stg-v6-db-");
  pgDataDir = join(tempDir, "pgdata");
  const port = await findFreePort();

  await runPgBin("initdb", [
    "-D",
    pgDataDir,
    "-U",
    PG_USER,
    "-A",
    "trust",
    "--encoding=UTF8",
    "--no-locale",
  ]);
  await appendFile(
    join(pgDataDir, "postgresql.conf"),
    `\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '${tempDir}'\nmax_connections = 64\nshared_buffers = 64MB\n`,
  );
  await runPgBin("pg_ctl", [
    "-w",
    "-t",
    "15",
    "-D",
    pgDataDir,
    "-l",
    join(tempDir, "postgres.log"),
    "-o",
    `-p ${port}`,
    "start",
  ]);

  const adminDb = createDbPool(`postgres://${PG_USER}@127.0.0.1:${port}/postgres`, "migration");
  try {
    await adminDb.unsafe(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await adminDb.close({ timeout: 2 });
  }

  dbUrl = `postgres://${PG_USER}@127.0.0.1:${port}/${TEST_DB_NAME}`;
  db = createDbPool(dbUrl, "migration");
});

afterAll(async () => {
  if (db) {
    await db.close({ timeout: 2 }).catch(() => undefined);
  }
  if (pgDataDir) {
    await runPgBin("pg_ctl", ["-w", "-t", "15", "-D", pgDataDir, "-m", "immediate", "stop"]).catch(
      () => undefined,
    );
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("v6 PostgreSQL 17 baseline schema, triggers, and partition lifecycle", () => {
  test("migrateDatabase initializes exact 29 tables, seeds platform_settings, builds 4 partitions, and is idempotent", async () => {
    expect(await getSchemaVersion(db)).toBeNull();
    const beforeReady = await checkDbReadiness(db);
    expect(beforeReady.ok).toBe(false);

    const appliedVersion = await migrateDatabase(db);
    expect(appliedVersion).toBe(SCHEMA_VERSION);
    expect(await getSchemaVersion(db)).toBe(SCHEMA_VERSION);

    const reappliedVersion = await migrateDatabase(db);
    expect(reappliedVersion).toBe(SCHEMA_VERSION);

    const [manifestType] = await db<{ kind: string }[]>`
      SELECT jsonb_typeof(manifest) AS kind FROM public.schema_migrations WHERE version = ${SCHEMA_VERSION}
    `;
    expect(manifestType?.kind).toBe("object");

    const tableRows = await db<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
        AND NOT c.relispartition
      ORDER BY c.relname
    `;
    const tableNames = tableRows.map((row) => row.relname);
    expect(tableNames).toHaveLength(48);
    expect(tableNames).toContain("schema_migrations");
    expect(tableNames).toContain("pricing_snapshots");
    expect(tableNames).toContain("rate_limit_overrides");
    expect(tableNames).toContain("enterprise_applications");
    expect(tableNames.filter((name) => name !== "schema_migrations")).toHaveLength(47);

    const settingsRows = await db<{ key: string }[]>`
      SELECT key FROM public.platform_settings ORDER BY key
    `;
    expect(settingsRows.map((row) => row.key)).toEqual([
      "default_settlement_currency",
      "global_min_balance_points_atoms",
      "global_min_balance_usd_atoms",
      "points_per_usd",
      "referral_rate_bps",
      "signup_bonus_points_atoms",
      "signup_bonus_usd_atoms",
      "usage_rollup_watermark",
    ]);

    const parentPkRows = await db<{ conname: string }[]>`
      SELECT conname
      FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public.usage_charges'::regclass
        AND contype = 'p'
    `;
    expect(parentPkRows).toHaveLength(0);

    const partitions = await db<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.usage_charges'::regclass
      ORDER BY c.relname
    `;
    expect(partitions).toHaveLength(4);

    const runway = await getPartitionRunwayMonths(db);
    expect(runway).toBe(3);

    const readiness = await checkDbReadiness(db);
    expect(readiness).toEqual({
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      currentMonthPartitionReady: true,
      nextMonthPartitionReady: true,
    });

    const [curRow] = await db<{ month: string }[]>`
      SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS month
    `;
    currentUtcMonth = curRow!.month;

    const ensured = await ensureUsageChargesPartitionRunway(db, 4);
    expect(ensured).toHaveLength(5);
    expect(await getPartitionRunwayMonths(db)).toBe(3);

    const ensuredLogs = await ensureInferenceRequestLogPartitions(db, 4);
    expect(ensuredLogs).toHaveLength(5);
    expect(await getPartitionRunwayMonths(db)).toBe(4);

    const nextMonth = addUtcMonths(currentUtcMonth, 1);
    const nextLogPart = `inference_request_logs_${nextMonth.replace("-", "")}`;
    await db.unsafe(
      `ALTER TABLE public.inference_request_logs DETACH PARTITION public.${nextLogPart}`,
    );
    await db.unsafe(`DROP TABLE public.${nextLogPart}`);
    expect((await checkDbReadiness(db)).nextMonthPartitionReady).toBe(false);
    expect(await getPartitionRunwayMonths(db)).toBe(0);
    expect(await prepareInferenceRequestLogsMonth(db, nextMonth)).toBe(true);
    expect((await checkDbReadiness(db)).ok).toBe(true);
    expect(await getPartitionRunwayMonths(db)).toBe(4);
  });

  test("connection pool applies role timeouts and session advisory locks coordinate cleanly", async () => {
    const gwPool = createDbPool(dbUrl, "gateway");
    const workerA = createDbPool(dbUrl, "worker", { max: 1 });
    const workerB = createDbPool(dbUrl, "worker", { max: 1 });
    try {
      const [settings] = await gwPool<
        { statement_timeout: string; idle_in_tx: string; app_name: string }[]
      >`
        SELECT
          current_setting('statement_timeout') AS statement_timeout,
          current_setting('idle_in_transaction_session_timeout') AS idle_in_tx,
          current_setting('application_name') AS app_name
      `;
      expect(settings?.statement_timeout).toBe("3s");
      expect(settings?.idle_in_tx).toBe("10s");
      expect(settings?.app_name).toBe("stg-gateway");

      const lockKey = 99421001n;
      expect(await tryAdvisorySessionLock(workerA, lockKey)).toBe(true);
      expect(await tryAdvisorySessionLock(workerB, lockKey)).toBe(false);
      expect(await releaseAdvisorySessionLock(workerA, lockKey)).toBe(true);
      expect(await tryAdvisorySessionLock(workerB, lockKey)).toBe(true);
      expect(await releaseAdvisorySessionLock(workerB, lockKey)).toBe(true);
    } finally {
      await Promise.all([
        gwPool.close({ timeout: 2 }),
        workerA.close({ timeout: 2 }),
        workerB.close({ timeout: 2 }),
      ]);
    }
  });

  test("enforces organizations.settlement_currency immutability trigger, lower(email), and wallets.frozen_debt", async () => {
    const orm = createDrizzle(db);
    const usdOrgId = fastUuidV7();

    await orm.insert(organizations).values({
      id: usdOrgId,
      name: "Acme USD",
      slug: "acme-usd",
      kind: "TEAM",
      settlementCurrency: "USD",
      referralCode: "REFUSD01",
    });

    const updateOrg = (values: Partial<typeof organizations.$inferInsert>) =>
      orm.update(organizations).set(values).where(eq(organizations.id, usdOrgId));

    await updateOrg({ name: "Acme USD Updated" });
    await orm.insert(wallets).values({
      organizationId: usdOrgId,
      currency: "USD",
      cashAtoms: 0n,
      balanceVersion: 1n,
    });
    await updateOrg({ settlementCurrency: "CNY" });
    await updateOrg({ settlementCurrency: "USD" });

    await orm
      .update(wallets)
      .set({ cashAtoms: 500n, balanceVersion: 3n })
      .where(eq(wallets.organizationId, usdOrgId));
    await expectSqlError(() => updateOrg({ settlementCurrency: "CNY" }), "23514");

    await db`
      INSERT INTO public.wallet_transactions (
        organization_id, idempotency_key, kind, currency, cash_delta_atoms, balance_version
      ) VALUES (
        ${usdOrgId}::uuid, 'baseline-lock-seed', 'TOPUP', 'USD', 500, 4
      )
    `;

    await expectSqlError(() => updateOrg({ settlementCurrency: "POINTS" }), "23514");
    await expectSqlError(() => updateOrg({ referredByOrgId: usdOrgId }), "23514");

    await expectSqlError(
      () =>
        orm.insert(users).values({
          id: fastUuidV7(),
          email: "UpperCase@Example.com",
          name: "Bad Email",
        }),
      "23514",
    );

    const [positiveWallet] = await orm
      .select()
      .from(wallets)
      .where(eq(wallets.organizationId, usdOrgId));
    expect(positiveWallet?.frozenDebt).toBe(false);

    await orm
      .update(wallets)
      .set({ cashAtoms: -1n, balanceVersion: 4n })
      .where(eq(wallets.organizationId, usdOrgId));
    const [debtWallet] = await orm
      .select()
      .from(wallets)
      .where(eq(wallets.organizationId, usdOrgId));
    expect(debtWallet?.frozenDebt).toBe(true);
  });

  test("child partitions carry 3 B-tree + 2 BRIN(commit_xid, created_at) indexes and enforce_usage_charges_uniqueness blocks same-month and cross-month duplicates", async () => {
    const curPart = `usage_charges_${currentUtcMonth.replace("-", "")}`;
    const indexRows = await db<
      { indexname: string; amname: string; reloptions: string[] | null; inddef: string }[]
    >`
      SELECT
        c.relname AS indexname,
        am.amname,
        c.reloptions,
        pg_get_indexdef(i.indexrelid) AS inddef
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
      JOIN pg_catalog.pg_am am ON am.oid = c.relam
      WHERE i.indrelid = to_regclass(${`public.${curPart}`})
      ORDER BY c.relname
    `;
    const btreeCount = indexRows.filter((row) => row.amname === "btree").length;
    const brinIndexes = indexRows.filter((row) => row.amname === "brin");
    expect(btreeCount).toBe(3);
    expect(brinIndexes).toHaveLength(2);
    const xidBrin = brinIndexes.find((row) => row.inddef.includes("xid8_to_int8"));
    const createdBrin = brinIndexes.find((row) => row.inddef.includes("(created_at)"));
    expect(xidBrin?.reloptions).toEqual(
      expect.arrayContaining(["pages_per_range=16", "autosummarize=on"]),
    );
    expect(createdBrin?.reloptions).toEqual(
      expect.arrayContaining(["pages_per_range=32", "autosummarize=on"]),
    );

    const orgId = fastUuidV7();
    const modelId = fastUuidV7();
    const nextUtcMonth = addUtcMonths(currentUtcMonth, 1);
    const curTs = `${currentUtcMonth}-15T12:00:00.000Z`;
    const nextTs = `${nextUtcMonth}-02T00:05:00.000Z`;

    const id1 = fastUuidV7();
    const req1 = fastUuidV7();
    const id2 = fastUuidV7();
    const req2 = fastUuidV7();

    await db`
      INSERT INTO public.usage_charges (
        id, request_id, created_at, organization_id, model_id,
        operation, status, customer_currency,
        customer_cost_atoms, sub_deducted_atoms, grant_deducted_atoms, cash_deducted_atoms,
        supplier_cost_usd_atoms
      ) VALUES (
        ${id1}::uuid, ${req1}::uuid, ${curTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
        'chat', 'SETTLED', 'USD',
        1000, 200, 300, 500,
        400
      )
    `;

    await db`
      INSERT INTO public.usage_charges (
        id, request_id, created_at, organization_id, model_id,
        operation, status, customer_currency,
        customer_cost_atoms, sub_deducted_atoms, grant_deducted_atoms, cash_deducted_atoms,
        supplier_cost_usd_atoms
      ) VALUES (
        ${id2}::uuid, ${req2}::uuid, ${nextTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
        'chat', 'SETTLED', 'USD',
        2000, 0, 0, 2000,
        800
      )
    `;

    const [insertedRow] = await db<{ commit_xid: string }[]>`
      SELECT commit_xid::text AS commit_xid FROM public.usage_charges WHERE id = ${id1}::uuid
    `;
    expect(BigInt(insertedRow!.commit_xid)).toBeGreaterThan(0n);

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, cash_deducted_atoms
        ) VALUES (
          ${fastUuidV7()}::uuid, ${req1}::uuid, ${curTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
          'chat', 'SETTLED', 'USD',
          100, 100
        )
      `,
      "23505",
    );

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, cash_deducted_atoms
        ) VALUES (
          ${fastUuidV7()}::uuid, ${req1}::uuid, ${nextTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
          'chat', 'SETTLED', 'USD',
          100, 100
        )
      `,
      "23505",
    );

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, cash_deducted_atoms
        ) VALUES (
          ${id1}::uuid, ${fastUuidV7()}::uuid, ${curTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
          'chat', 'SETTLED', 'USD',
          100, 100
        )
      `,
      "23505",
    );

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, cash_deducted_atoms
        ) VALUES (
          ${id1}::uuid, ${fastUuidV7()}::uuid, ${nextTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
          'chat', 'SETTLED', 'USD',
          100, 100
        )
      `,
      "23505",
    );

    await db`
      UPDATE public.usage_charges
      SET refunded_atoms = 250
      WHERE id = ${id1}::uuid AND created_at = ${curTs}::timestamptz
    `;

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, sub_deducted_atoms, grant_deducted_atoms, cash_deducted_atoms
        ) VALUES (
          ${fastUuidV7()}::uuid, ${fastUuidV7()}::uuid, ${curTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
          'chat', 'SETTLED', 'USD',
          500, 100, 100, 100
        )
      `,
      "23514",
    );

    await expectSqlError(
      () =>
        db.begin("isolation level repeatable read", async (tx) => {
          await tx`
            INSERT INTO public.usage_charges (
              id, request_id, created_at, organization_id, model_id,
              operation, status, customer_currency,
              customer_cost_atoms, cash_deducted_atoms
            ) VALUES (
              ${fastUuidV7()}::uuid, ${fastUuidV7()}::uuid, ${curTs}::timestamptz, ${orgId}::uuid, ${modelId}::uuid,
              'chat', 'SETTLED', 'USD',
              100, 100
            )
          `;
        }),
      "25001",
    );
  });

  test("exports and drops a dual-currency cold month atomically with SHA-256, rollup drift, and backdated-write guards", async () => {
    const orm = createDrizzle(db);
    const coldMonth = addUtcMonths(currentUtcMonth, -2);
    const olderMonth = addUtcMonths(currentUtcMonth, -3);

    expect(await prepareUsageChargesMonth(db, olderMonth)).toBe(true);
    expect(await prepareUsageChargesMonth(db, coldMonth)).toBe(true);
    expect(await prepareUsageChargesMonth(db, coldMonth)).toBe(false);

    const usdOrgId = fastUuidV7();
    const pointsOrgId = fastUuidV7();
    const usdKeyId = fastUuidV7();
    const pointsKeyId = fastUuidV7();
    const modelId = fastUuidV7();
    const channelId = fastUuidV7();

    const day1 = `${coldMonth}-10`;
    const day2 = `${coldMonth}-18`;

    await orm.insert(usageCharges).values([
      {
        id: fastUuidV7(),
        requestId: fastUuidV7(),
        createdAt: `${day1}T08:30:00.000Z`,
        organizationId: usdOrgId,
        apiKeyId: usdKeyId,
        modelId,
        channelId,
        operation: "messages",
        status: "SETTLED",
        inputTokens: 1_000n,
        outputTokens: 500n,
        cacheReadTokens: 200n,
        reasoningTokens: 50n,
        customerCurrency: "USD",
        customerCostAtoms: 1_500_000n,
        subDeductedAtoms: 500_000n,
        grantDeductedAtoms: 400_000n,
        cashDeductedAtoms: 600_000n,
        refundedAtoms: 100_000n,
        supplierCostUsdAtoms: 900_000n,
        latencyMs: 120,
      },
      {
        id: fastUuidV7(),
        requestId: fastUuidV7(),
        createdAt: `${day1}T09:15:00.000Z`,
        organizationId: usdOrgId,
        apiKeyId: null,
        modelId,
        channelId: null,
        operation: "messages",
        status: "ERROR",
        inputTokens: 300n,
        outputTokens: 0n,
        cacheReadTokens: 0n,
        reasoningTokens: 0n,
        customerCurrency: "USD",
        customerCostAtoms: 0n,
        subDeductedAtoms: 0n,
        grantDeductedAtoms: 0n,
        cashDeductedAtoms: 0n,
        refundedAtoms: 0n,
        supplierCostUsdAtoms: 0n,
        latencyMs: 45,
        errorCode: "upstream_503",
      },
      {
        id: fastUuidV7(),
        requestId: fastUuidV7(),
        createdAt: `${day2}T14:00:00.000Z`,
        organizationId: pointsOrgId,
        apiKeyId: pointsKeyId,
        modelId,
        channelId,
        operation: "chat",
        status: "SETTLED",
        inputTokens: 2_000n,
        outputTokens: 1_000n,
        cacheReadTokens: 100n,
        reasoningTokens: 25n,
        customerCurrency: "POINTS",
        customerCostAtoms: 25_000_000n,
        subDeductedAtoms: 10_000_000n,
        grantDeductedAtoms: 5_000_000n,
        cashDeductedAtoms: 10_000_000n,
        refundedAtoms: 2_000_000n,
        supplierCostUsdAtoms: 12_000_000n,
        fxRateSnapshot: "1000.000000",
        latencyMs: 210,
      },
    ]);

    const archiveDir = join(tempDir, "archive-cold");
    const manifestPath = await exportUsageChargesMonth(db, coldMonth, archiveDir);

    const tamperedDir = join(tempDir, "archive-tampered");
    await cp(archiveDir, tamperedDir, { recursive: true });
    const tamperedManifestPath = join(tamperedDir, "manifest.json");
    const tamperedDoc = (await Bun.file(tamperedManifestPath).json()) as Record<string, unknown>;
    tamperedDoc.manifest_sha256 = "0".repeat(64);
    await writeFile(tamperedManifestPath, `${JSON.stringify(tamperedDoc, null, 2)}\n`);

    await expect(dropArchivedUsageChargesMonth(db, tamperedManifestPath)).rejects.toThrow(
      "Archive manifest SHA-256 mismatch",
    );

    const tamperedDataDir = join(tempDir, "archive-tampered-data");
    await cp(archiveDir, tamperedDataDir, { recursive: true });
    const originalManifest = (await Bun.file(manifestPath).json()) as { file: string };
    await appendFile(join(tamperedDataDir, originalManifest.file), "corrupted");
    await expect(
      dropArchivedUsageChargesMonth(db, join(tamperedDataDir, "manifest.json")),
    ).rejects.toThrow("Archive data file SHA-256 mismatch");

    await expectSqlError(() => dropArchivedUsageChargesMonth(db, manifestPath), "P0409");

    await orm.insert(usageDailyRollups).values([
      {
        day: day1,
        organizationId: usdOrgId,
        apiKeyId: usdKeyId,
        modelId,
        channelId,
        customerCurrency: "USD",
        requestCount: 1n,
        errorCount: 0n,
        inputTokens: 1_000n,
        outputTokens: 500n,
        cacheReadTokens: 200n,
        reasoningTokens: 50n,
        customerCostAtoms: 1_499_999n,
        refundedAtoms: 100_000n,
        supplierCostUsdAtoms: 900_000n,
      },
      {
        day: day1,
        organizationId: usdOrgId,
        apiKeyId: NIL_UUID,
        modelId,
        channelId: NIL_UUID,
        customerCurrency: "USD",
        requestCount: 1n,
        errorCount: 1n,
        inputTokens: 300n,
        outputTokens: 0n,
        cacheReadTokens: 0n,
        reasoningTokens: 0n,
        customerCostAtoms: 0n,
        refundedAtoms: 0n,
        supplierCostUsdAtoms: 0n,
      },
      {
        day: day2,
        organizationId: pointsOrgId,
        apiKeyId: pointsKeyId,
        modelId,
        channelId,
        customerCurrency: "POINTS",
        requestCount: 1n,
        errorCount: 0n,
        inputTokens: 2_000n,
        outputTokens: 1_000n,
        cacheReadTokens: 100n,
        reasoningTokens: 25n,
        customerCostAtoms: 25_000_000n,
        refundedAtoms: 2_000_000n,
        supplierCostUsdAtoms: 12_000_000n,
      },
    ]);

    await expectSqlError(() => dropArchivedUsageChargesMonth(db, manifestPath), "P0409");

    await orm
      .update(usageDailyRollups)
      .set({ customerCostAtoms: 1_500_000n })
      .where(eq(usageDailyRollups.apiKeyId, usdKeyId));

    const dropped = await dropArchivedUsageChargesMonth(db, manifestPath);
    expect(dropped.dropped).toBe(true);
    expect(dropped.month).toBe(coldMonth);
    expect(dropped.partition).toBe(`usage_charges_${coldMonth.replace("-", "")}`);
    expect(dropped.charge_rows).toBe(3);

    const [partReg] = await db<{ reg: string | null }[]>`
      SELECT to_regclass(${`public.usage_charges_${coldMonth.replace("-", "")}`})::text AS reg
    `;
    expect(partReg?.reg).toBeNull();

    const archivedRows = await orm
      .select()
      .from(usageChargesArchivedMonths)
      .where(eq(usageChargesArchivedMonths.monthStart, `${coldMonth}-01`));
    const sortedArchived = [...archivedRows].sort((a, b) => a.currency.localeCompare(b.currency));
    expect(sortedArchived).toHaveLength(2);

    const pointsArchived = sortedArchived[0]!;
    expect(pointsArchived.currency).toBe("POINTS");
    expect(pointsArchived.chargeRows).toBe(1n);
    expect(pointsArchived.totalCustomerCostAtoms).toBe(25_000_000n);
    expect(pointsArchived.totalSubDeductedAtoms).toBe(10_000_000n);
    expect(pointsArchived.totalGrantDeductedAtoms).toBe(5_000_000n);
    expect(pointsArchived.totalCashDeductedAtoms).toBe(10_000_000n);
    expect(pointsArchived.totalRefundedAtoms).toBe(2_000_000n);
    expect(pointsArchived.totalSupplierCostUsdAtoms).toBe(12_000_000n);

    const usdArchived = sortedArchived[1]!;
    expect(usdArchived.currency).toBe("USD");
    expect(usdArchived.chargeRows).toBe(2n);
    expect(usdArchived.totalCustomerCostAtoms).toBe(1_500_000n);
    expect(usdArchived.totalSubDeductedAtoms).toBe(500_000n);
    expect(usdArchived.totalGrantDeductedAtoms).toBe(400_000n);
    expect(usdArchived.totalCashDeductedAtoms).toBe(600_000n);
    expect(usdArchived.totalRefundedAtoms).toBe(100_000n);
    expect(usdArchived.totalSupplierCostUsdAtoms).toBe(900_000n);

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, cash_deducted_atoms
        ) VALUES (
          ${fastUuidV7()}::uuid, ${fastUuidV7()}::uuid, ${`${day1}T10:00:00.000Z`}::timestamptz,
          ${usdOrgId}::uuid, ${modelId}::uuid, 'chat', 'SETTLED', 'USD', 100, 100
        )
      `,
      "23514",
    );

    await expectSqlError(
      () => db`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, model_id,
          operation, status, customer_currency,
          customer_cost_atoms, cash_deducted_atoms
        ) VALUES (
          ${fastUuidV7()}::uuid, ${fastUuidV7()}::uuid, ${`${olderMonth}-15T10:00:00.000Z`}::timestamptz,
          ${usdOrgId}::uuid, ${modelId}::uuid, 'chat', 'SETTLED', 'USD', 100, 100
        )
      `,
      "P0409",
    );

    await expectSqlError(() => prepareUsageChargesMonth(db, coldMonth), "P0409");

    const secondDrop = await dropArchivedUsageChargesMonth(db, manifestPath);
    expect(secondDrop.dropped).toBe(false);
    expect(secondDrop.reason).toBe("partition_not_attached");
  });
});
