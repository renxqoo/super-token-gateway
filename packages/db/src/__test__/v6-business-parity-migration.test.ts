import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { eq, getTableColumns, getTableName } from "drizzle-orm";
import { once } from "node:events";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  SCHEMA_VERSION,
  createDbPool,
  createDrizzle,
  currencies,
  dropArchivedUsageChargesMonth,
  dropExpiredInferenceRequestLogPartitions,
  ensureInferenceRequestLogPartitions,
  exportUsageChargesMonth,
  fastUuidV7,
  fxRateVersions,
  getSchemaVersion,
  inferenceRequestLogs,
  migrateDatabase,
  organizations,
  prepareInferenceRequestLogsMonth,
  prepareUsageChargesMonth,
  priceVersions,
  pricingSnapshots,
  usageCharges,
  usageDailyRollups,
  userTables,
  users,
  wallets,
} from "../index.ts";

const PG_BIN = process.env.PG_TOOLS_DIRECTORY ?? "/opt/homebrew/opt/postgresql@17/bin";
const PG_USER = "v6_parity_pg";
const TEST_DB_NAME = "stg_v6_parity_test";

async function findFreePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") {
    throw new Error("Failed to allocate local port");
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

async function expectPgError(operation: () => Promise<unknown>, expectedCode: string) {
  try {
    await operation();
  } catch (error) {
    expect(extractPgCode(error), `Expected PG ${expectedCode}, got ${String(error)}`).toBe(
      expectedCode,
    );
    return;
  }
  throw new Error(`Expected SQL operation to fail with ${expectedCode}`);
}

let tempDir = "";
let pgDataDir = "";
let db!: SQL;
let currentUtcMonth = "";

beforeAll(async () => {
  tempDir = await mkdtemp("/tmp/stg-v6-parity-");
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

  db = createDbPool(`postgres://${PG_USER}@127.0.0.1:${port}/${TEST_DB_NAME}`, "migration");
});

afterAll(async () => {
  if (db) await db.close({ timeout: 2 }).catch(() => undefined);
  if (pgDataDir) {
    await runPgBin("pg_ctl", ["-w", "-t", "15", "-D", pgDataDir, "-m", "immediate", "stop"]).catch(
      () => undefined,
    );
  }
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("0002_v6_business_parity migration, currency locking, and inference log partitions", () => {
  test("upgrades 0001 -> 0002 losslessly, migrates pricing_catalog to price_versions, and matches Drizzle schema", async () => {
    expect(await migrateDatabase(db, 2026122110)).toBe(2026122110);

    const modelId = fastUuidV7();
    await db`
      INSERT INTO public.models (id, public_id, display_name, provider_family, context_window, max_output_tokens)
      VALUES (${modelId}::uuid, 'gpt-legacy-mig', 'Legacy Mig', 'openai', 128000, 16384)
    `;
    await db`
      INSERT INTO public.pricing_catalog (
        model_id, version, supplier_rates_usd, customer_rates_usd, customer_rates_points, source
      ) VALUES (
        ${modelId}::uuid,
        1,
        '{"input":"2.5","output":"0.0005","image":"0.04","reasoning":"20"}'::jsonb,
        '{"input":"1/2000","output":"10","cache_read":"0.25","cache_write_5m":"3.75","cache_write_1h":"6"}'::jsonb,
        '{"input":"0.5","output":"1000"}'::jsonb,
        'MANUAL'
      )
    `;

    expect(await migrateDatabase(db)).toBe(SCHEMA_VERSION);
    expect(await getSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(await migrateDatabase(db)).toBe(SCHEMA_VERSION);

    const orm = createDrizzle(db);

    const seededCurrencies = await orm.select().from(currencies);
    expect(seededCurrencies.map((c) => [c.code, c.decimals, c.minorDigits, c.kind]).sort()).toEqual(
      [
        ["CNY", 9, 2, "FIAT"],
        ["POINTS", 6, 0, "VIRTUAL"],
        ["USD", 9, 2, "FIAT"],
      ],
    );

    const seededFx = await orm.select().from(fxRateVersions);
    expect(
      seededFx
        .map(
          (fx) =>
            `${fx.baseCurrency}->${fx.quoteCurrency}=${fx.rateNumerator}/${fx.rateDenominator}`,
        )
        .sort(),
    ).toEqual([
      "CNY->POINTS=4000/29",
      "CNY->USD=100/725",
      "USD->CNY=725/100",
      "USD->POINTS=1000/1",
    ]);

    const migratedPrices = await orm
      .select()
      .from(priceVersions)
      .where(eq(priceVersions.modelId, modelId));
    expect(migratedPrices).toHaveLength(3);

    const supplierUsd = migratedPrices.find((p) => p.side === "SUPPLIER" && p.currency === "USD")!;
    expect(supplierUsd.rates).toEqual({
      input_tokens: { numerator: "2500", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "2" },
      images: { numerator: "40000000", denominator: "1" },
    });
    expect(supplierUsd.pricingSpec).toEqual({
      reasoning_rate: { numerator: "20000", denominator: "1" },
    });

    const customerUsd = migratedPrices.find((p) => p.side === "CUSTOMER" && p.currency === "USD")!;
    expect(customerUsd.rates).toEqual({
      input_tokens: { numerator: "1", denominator: "2" },
      output_tokens: { numerator: "10000", denominator: "1" },
      cached_input_tokens: { numerator: "250", denominator: "1" },
      cache_write_5m_tokens: { numerator: "3750", denominator: "1" },
      cache_write_1h_tokens: { numerator: "6000", denominator: "1" },
    });

    const customerPoints = migratedPrices.find(
      (p) => p.side === "CUSTOMER" && p.currency === "POINTS",
    )!;
    expect(customerPoints.rates).toEqual({
      input_tokens: { numerator: "1", denominator: "2" },
      output_tokens: { numerator: "1000", denominator: "1" },
    });

    const [catalogDropped] = await db<{ reg: string | null }[]>`
      SELECT to_regclass('public.pricing_catalog')::text AS reg
    `;
    expect(catalogDropped?.reg).toBeNull();

    const pgTables = await db<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
        AND NOT c.relispartition
      ORDER BY c.relname
    `;
    expect(pgTables.filter((t) => t.relname !== "schema_migrations")).toHaveLength(45);

    for (const table of Object.values(userTables)) {
      const tableName = getTableName(table);
      const pgCols = await db<{ column_name: string }[]>`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${tableName}
        ORDER BY column_name
      `;
      const drizzleCols = Object.values(getTableColumns(table))
        .map((c) => c.name)
        .sort();
      expect(drizzleCols, `Live PG column parity for ${tableName}`).toEqual(
        pgCols.map((c) => c.column_name),
      );
    }

    const [curRow] = await db<{ month: string }[]>`
      SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS month
    `;
    currentUtcMonth = curRow!.month;
  });

  test("V1-7, V1-8, V1-9: zero-tx org switches currency and syncs wallet; any financial record locks currency; referenced currency blocks delete", async () => {
    const orm = createDrizzle(db);

    const freeOrgId = fastUuidV7();
    await orm.insert(organizations).values({
      id: freeOrgId,
      name: "Switchable Org",
      slug: "switchable-org",
      kind: "TEAM",
      settlementCurrency: "USD",
      referralCode: "REFSWITCH1",
    });
    await orm.insert(wallets).values({
      organizationId: freeOrgId,
      currency: "USD",
      cashAtoms: 0n,
      balanceVersion: 0n,
    });

    await orm
      .update(organizations)
      .set({ settlementCurrency: "CNY" })
      .where(eq(organizations.id, freeOrgId));

    const [switchedOrg] = await orm
      .select()
      .from(organizations)
      .where(eq(organizations.id, freeOrgId));
    const [switchedWallet] = await orm
      .select()
      .from(wallets)
      .where(eq(wallets.organizationId, freeOrgId));
    expect(switchedOrg?.settlementCurrency).toBe("CNY");
    expect(switchedWallet?.currency).toBe("CNY");
    expect(switchedWallet?.balanceVersion).toBe(1n);

    await expectPgError(() => db`DELETE FROM public.currencies WHERE code = 'CNY'`, "23503");

    await orm.insert(currencies).values({
      code: "EUR",
      name: "Euro",
      symbol: "€",
      decimals: 9,
      minorDigits: 2,
      kind: "FIAT",
      settlementEnabled: true,
      fiatPaymentEnabled: true,
    });
    await orm
      .update(organizations)
      .set({ settlementCurrency: "EUR" })
      .where(eq(organizations.id, freeOrgId));
    const [eurWallet] = await orm
      .select()
      .from(wallets)
      .where(eq(wallets.organizationId, freeOrgId));
    expect(eurWallet?.currency).toBe("EUR");
    expect(eurWallet?.balanceVersion).toBe(2n);

    const userId = fastUuidV7();
    await orm.insert(users).values({
      id: userId,
      email: "locktest@example.com",
      name: "Lock Test",
    });
    const planId = fastUuidV7();
    await db`
      INSERT INTO public.plans (id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms, reset_interval)
      VALUES (${planId}::uuid, 'cny-plan', 'CNY Plan', 'CNY', 'MONTHLY', 9900, 'CNY', 100000000000, 'MONTHLY')
    `;
    const modelId = fastUuidV7();
    await db`
      INSERT INTO public.models (id, public_id, display_name, provider_family)
      VALUES (${modelId}::uuid, 'lock-model', 'Lock Model', 'deepseek')
    `;

    const lockKinds = [
      "wallet_transactions",
      "payment_orders",
      "subscriptions",
      "usage_charges",
      "enterprise_member_allocations",
    ] as const;

    let rejectedCount = 0;
    for (let i = 0; i < lockKinds.length; i++) {
      const kind = lockKinds[i]!;
      const orgId = fastUuidV7();
      await orm.insert(organizations).values({
        id: orgId,
        name: `Locked ${kind}`,
        slug: `locked-${i}`,
        kind: "TEAM",
        settlementCurrency: "CNY",
        referralCode: `REFLOCK${i}`,
      });
      await orm.insert(wallets).values({
        organizationId: orgId,
        currency: "CNY",
      });

      if (kind === "wallet_transactions") {
        await db`
          INSERT INTO public.wallet_transactions (organization_id, idempotency_key, kind, currency, cash_delta_atoms, balance_version)
          VALUES (${orgId}::uuid, ${`lock-tx-${i}`}, 'TOPUP', 'CNY', 1, 1)
        `;
      } else if (kind === "payment_orders") {
        await db`
          INSERT INTO public.payment_orders (organization_id, kind, provider, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms)
          VALUES (${orgId}::uuid, 'TOPUP', 'alipay', 'CNY', 100, 'CNY', 1000000000)
        `;
      } else if (kind === "subscriptions") {
        await db`
          INSERT INTO public.subscriptions (
            organization_id, plan_id, currency, status, allowance_atoms, remaining_atoms,
            period_start, period_end, next_allowance_reset_at
          ) VALUES (
            ${orgId}::uuid, ${planId}::uuid, 'CNY', 'ACTIVE', 100000000000, 100000000000,
            now(), now() + INTERVAL '30 days', now() + INTERVAL '30 days'
          )
        `;
      } else if (kind === "usage_charges") {
        await db`
          INSERT INTO public.usage_charges (
            id, request_id, created_at, organization_id, model_id, operation, status,
            customer_currency, customer_cost_atoms, cash_deducted_atoms, supplier_currency, supplier_cost_atoms
          ) VALUES (
            ${fastUuidV7()}::uuid, ${fastUuidV7()}::uuid, now(), ${orgId}::uuid, ${modelId}::uuid,
            'chat', 'SETTLED', 'CNY', 100, 100, 'CNY', 80
          )
        `;
      } else {
        await db`
          INSERT INTO public.enterprise_member_allocations (organization_id, user_id, currency, allocated_atoms)
          VALUES (${orgId}::uuid, ${userId}::uuid, 'CNY', 1000000000)
        `;
      }

      for (const target of ["USD", "POINTS"] as const) {
        await expectPgError(
          () =>
            db`UPDATE public.organizations SET settlement_currency = ${target} WHERE id = ${orgId}::uuid`,
          "23514",
        );
        rejectedCount += 1;
      }
    }
    expect(rejectedCount).toBe(10);
  });

  test("inference_request_logs maintains monthly partitions and drops expired partitions in O(1)", async () => {
    const initialParts = await db<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.inference_request_logs'::regclass
      ORDER BY c.relname
    `;
    expect(initialParts).toHaveLength(4);

    const ensured = await ensureInferenceRequestLogPartitions(db, 4);
    expect(ensured).toHaveLength(5);

    const orm = createDrizzle(db);
    const reqId = fastUuidV7();
    await orm.insert(inferenceRequestLogs).values({
      requestId: reqId,
      operation: "chat",
      modelPublicId: "deepseek-flash",
      httpStatus: 200,
      durationMs: 120,
      ttftMs: 42,
      tags: ["prod", "v6"],
      attempts: [
        {
          channel_id: fastUuidV7(),
          channel_key_hint: "sk-...99",
          upstream_model: "deepseek-chat",
          status: 200,
          latency_ms: 118,
          ttft_ms: 42,
        },
      ],
    });
    const [logged] = await orm
      .select()
      .from(inferenceRequestLogs)
      .where(eq(inferenceRequestLogs.requestId, reqId));
    expect(logged?.httpStatus).toBe(200);
    expect(logged?.attempts).toHaveLength(1);

    const expiredMonth = addUtcMonths(currentUtcMonth, -3);
    expect(await prepareInferenceRequestLogsMonth(db, expiredMonth)).toBe(true);
    expect(await prepareInferenceRequestLogsMonth(db, expiredMonth)).toBe(false);

    const dropped = await dropExpiredInferenceRequestLogPartitions(db, 30);
    expect(dropped).toEqual([`inference_request_logs_${expiredMonth.replace("-", "")}`]);

    const afterParts = await db<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.inference_request_logs'::regclass
      ORDER BY c.relname
    `;
    expect(afterParts).toHaveLength(5);
  });

  test("usage_charges cold-month archive drop supports CNY after 0002", async () => {
    const orm = createDrizzle(db);
    const coldMonth = addUtcMonths(currentUtcMonth, -2);
    expect(await prepareUsageChargesMonth(db, coldMonth)).toBe(true);

    const orgId = fastUuidV7();
    const modelId = fastUuidV7();
    const day = `${coldMonth}-12`;

    await orm.insert(usageCharges).values({
      id: fastUuidV7(),
      requestId: fastUuidV7(),
      createdAt: `${day}T09:00:00.000Z`,
      organizationId: orgId,
      modelId,
      operation: "chat",
      status: "SETTLED",
      inputTokens: 1000n,
      outputTokens: 500n,
      customerCurrency: "CNY",
      customerCostAtoms: 312_032_000n,
      cashDeductedAtoms: 312_032_000n,
      supplierCurrency: "CNY",
      supplierCostAtoms: 200_000_000n,
      supplierCostUsdAtoms: 27_586_207n,
      subsidyAtoms: 10_000_000n,
      pricingSnapshot: { rc: "deepseek-cny", mods: ["offpeak"] },
      responseId: "resp_cny_001",
      latencyMs: 90,
    });
    await orm.insert(usageDailyRollups).values({
      day,
      organizationId: orgId,
      modelId,
      customerCurrency: "CNY",
      requestCount: 1n,
      errorCount: 0n,
      inputTokens: 1000n,
      outputTokens: 500n,
      cacheReadTokens: 0n,
      reasoningTokens: 0n,
      customerCostAtoms: 312_032_000n,
      refundedAtoms: 0n,
      supplierCostUsdAtoms: 27_586_207n,
      subsidyAtoms: 10_000_000n,
    });

    const manifestPath = await exportUsageChargesMonth(db, coldMonth, join(tempDir, "archive-cny"));
    const dropped = await dropArchivedUsageChargesMonth(db, manifestPath);
    expect(dropped.dropped).toBe(true);
    expect(dropped.currencies).toEqual([
      {
        currency: "CNY",
        charge_rows: 1,
        total_customer_cost_atoms: "312032000",
        total_sub_deducted_atoms: "0",
        total_grant_deducted_atoms: "0",
        total_cash_deducted_atoms: "312032000",
        total_refunded_atoms: "0",
        total_supplier_cost_usd_atoms: "27586207",
      },
    ]);
  });

  test("0004 applies partial wallet_transactions indexes, fillfactor=70, and lossless pricing_snapshots archive export", async () => {
    const fillRows = await db<{ relname: string; reloptions: string[] | null }[]>`
      SELECT c.relname, c.reloptions
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN ('wallets', 'api_key_spend_buckets', 'usage_daily_rollups', 'wallet_transactions')
      ORDER BY c.relname
    `;
    expect(fillRows).toHaveLength(4);
    for (const r of fillRows) {
      expect(r.reloptions).toEqual(expect.arrayContaining(["fillfactor=70"]));
    }

    const idxRows = await db<{ indexname: string }[]>`
      SELECT indexname
      FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public' AND tablename = 'wallet_transactions'
      ORDER BY indexname
    `;
    const idxNames = idxRows.map((r) => r.indexname);
    expect(idxNames).toContain("wallet_transactions_idempotency_non_usage_uq");
    expect(idxNames).toContain("wallet_transactions_currency_kind_non_usage_idx");
    expect(idxNames).toContain("wallet_transactions_usage_bucket_uq");
    expect(idxNames).not.toContain("wallet_transactions_idempotency_key_key");
    expect(idxNames).not.toContain("wallet_transactions_currency_kind_idx");

    const snapDigest = new Bun.CryptoHasher("sha256")
      .update('{"mods":["peak"],"rc":"card-004"}')
      .digest();
    const orm = createDrizzle(db);
    const [snapRow] = await orm
      .insert(pricingSnapshots)
      .values({
        digest: new Uint8Array(snapDigest),
        snapshot: { rc: "card-004", mods: ["peak"] },
      })
      .returning();
    expect(snapRow?.id).toBeGreaterThan(0);

    const coldMonth = addUtcMonths(currentUtcMonth, -1);
    expect(await prepareUsageChargesMonth(db, coldMonth)).toBe(true);
    const orgId = fastUuidV7();
    const modelId = fastUuidV7();
    const day = `${coldMonth}-15`;
    const reqId = fastUuidV7();
    const chgId = fastUuidV7();
    await orm.insert(usageCharges).values({
      id: chgId,
      requestId: reqId,
      createdAt: `${day}T10:00:00.000Z`,
      organizationId: orgId,
      modelId,
      operation: "chat",
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: 500_000n,
      cashDeductedAtoms: 500_000n,
      pricingSnapshot: null,
      pricingSnapshotId: snapRow!.id,
      latencyMs: 50,
    });
    await expectPgError(
      () =>
        orm.insert(usageCharges).values({
          id: fastUuidV7(),
          requestId: reqId,
          createdAt: `${currentUtcMonth}-15T10:00:00.000Z`,
          organizationId: orgId,
          modelId,
          operation: "chat",
          status: "SETTLED",
          customerCurrency: "USD",
          customerCostAtoms: 100_000n,
          cashDeductedAtoms: 100_000n,
          latencyMs: 10,
        }),
      "23505",
    );
    await expectPgError(
      () =>
        orm.insert(usageCharges).values({
          id: chgId,
          requestId: fastUuidV7(),
          createdAt: `${currentUtcMonth}-15T10:00:00.000Z`,
          organizationId: orgId,
          modelId,
          operation: "chat",
          status: "SETTLED",
          customerCurrency: "USD",
          customerCostAtoms: 100_000n,
          cashDeductedAtoms: 100_000n,
          latencyMs: 10,
        }),
      "23505",
    );
    const planRows = await db<{ "QUERY PLAN": string }[]>`
      EXPLAIN (COSTS OFF)
      SELECT 1
      FROM public.usage_charges c
      WHERE (c.created_at < ${`${currentUtcMonth}-01T00:00:00.000Z`}::timestamptz
         OR c.created_at >= ${`${addUtcMonths(currentUtcMonth, 1)}-01T00:00:00.000Z`}::timestamptz)
        AND c.request_id = ANY(${db.array([reqId], "UUID")})
    `;
    const planText = planRows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(planText).not.toContain(`usage_charges_${currentUtcMonth.replace("-", "")}`);
    const manifestPath = await exportUsageChargesMonth(
      db,
      coldMonth,
      join(tempDir, "archive-dedup-snap"),
    );
    const manifestDoc = (await Bun.file(manifestPath).json()) as { file: string; rows: number };
    expect(manifestDoc.rows).toBe(1);
    const gzText = await new Response(
      Bun.file(join(tempDir, "archive-dedup-snap", manifestDoc.file))
        .stream()
        .pipeThrough(new DecompressionStream("gzip")),
    ).text();
    const exportedRow = JSON.parse(gzText.trim()) as {
      pricingSnapshot: { rc: string; mods: string[] } | null;
      pricingSnapshotId: number | null;
    };
    expect(exportedRow.pricingSnapshotId).toBe(snapRow!.id);
    expect(exportedRow.pricingSnapshot).toEqual({ rc: "card-004", mods: ["peak"] });
  });

  test("symptom: migration 0005 adds created_at BRIN index on usage_charges partitions and tunes wallet_transactions autovacuum", async () => {
    const curPartition = `usage_charges_${currentUtcMonth.replace("-", "")}`;
    const brinRows = await db<
      {
        relname: string;
        amname: string;
        inddef: string;
      }[]
    >`
      SELECT
        t.relname,
        am.amname,
        pg_get_indexdef(i.indexrelid) AS inddef
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_class t ON t.oid = i.indrelid
      JOIN pg_am am ON am.oid = idx.relam
      WHERE t.relnamespace = 'public'::regnamespace
        AND t.relname IN ('usage_charges', ${curPartition})
        AND am.amname = 'brin'
        AND pg_get_indexdef(i.indexrelid) LIKE '%(created_at)%'
      ORDER BY t.relname
    `;
    expect(brinRows.map((r) => r.relname)).toEqual(["usage_charges", curPartition]);
    for (const row of brinRows) {
      expect(row.inddef).toContain("pages_per_range='32'");
      expect(row.inddef).toContain("autosummarize='on'");
    }

    const [wtRel] = await db<{ reloptions: string[] | null }[]>`
      SELECT reloptions
      FROM pg_class
      WHERE oid = 'public.wallet_transactions'::regclass
    `;
    expect(wtRel?.reloptions).toEqual(
      expect.arrayContaining([
        "fillfactor=70",
        "autovacuum_vacuum_scale_factor=0.05",
        "autovacuum_vacuum_threshold=200",
      ]),
    );
  });
});
