import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  auditBillingConservation,
  createRedisQuotaGuard,
  createSettlementBatcher,
  creditTopup,
  drainUsageDailyRollups,
  hydrateOrgBalance,
  refundUsageCharge,
  type QuotaGuard,
} from "@gateway/billing";
import {
  createDbPool,
  dropArchivedUsageChargesMonth,
  exportUsageChargesMonth,
  fastUuidV7,
  migrateDatabase,
  prepareUsageChargesMonth,
  verifyUsageChargesArchive,
} from "@gateway/db";
import { convertPointsToUsdAtoms } from "@gateway/kernel";
import type { SQL } from "bun";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

const PG_BIN = process.env.PG_TOOLS_DIRECTORY ?? "/opt/homebrew/opt/postgresql@17/bin";
const REDIS_BIN = process.env.DURABILITY_REDIS_SERVER ?? "/opt/homebrew/opt/redis/bin/redis-server";
const PG_USER = "v6_dual_pg";
const TEST_DB_NAME = "stg_v6_dual_currency";

async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to allocate port");
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return addr.port;
}

async function runBin(binPath: string, args: string[]): Promise<string> {
  const proc = Bun.spawn([binPath, ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${binPath} exited ${code}: ${stdout}\n${stderr}`);
  return stdout;
}

function addUtcMonths(month: string, offset: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + offset, 1));
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

let tempDir = "";
let pgDataDir = "";
let redisProc: ReturnType<typeof Bun.spawn> | null = null;
let db!: SQL;
let redis!: QuotaGuard;
let currentUtcMonth = "";

beforeAll(async () => {
  tempDir = await mkdtemp("/tmp/stg-v6-dual-");
  pgDataDir = join(tempDir, "pgdata");
  const [pgPort, redisPort] = await Promise.all([findFreePort(), findFreePort()]);

  await runBin(join(PG_BIN, "initdb"), [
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
    `\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '${tempDir}'\nmax_connections = 96\nshared_buffers = 64MB\n`,
  );
  await runBin(join(PG_BIN, "pg_ctl"), [
    "-w",
    "-t",
    "15",
    "-D",
    pgDataDir,
    "-l",
    join(tempDir, "postgres.log"),
    "-o",
    `-p ${pgPort}`,
    "start",
  ]);

  const adminDb = createDbPool(`postgres://${PG_USER}@127.0.0.1:${pgPort}/postgres`, "migration");
  try {
    await adminDb.unsafe(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await adminDb.close({ timeout: 2 });
  }

  db = createDbPool(`postgres://${PG_USER}@127.0.0.1:${pgPort}/${TEST_DB_NAME}`, "gateway");
  await migrateDatabase(db);
  const [mRow] = await db<
    { month: string }[]
  >`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') AS month`;
  currentUtcMonth = mRow!.month;

  redisProc = Bun.spawn(
    [
      REDIS_BIN,
      "--bind",
      "127.0.0.1",
      "--port",
      String(redisPort),
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      tempDir,
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, LC_ALL: "C", LANG: "C" } },
  );
  redis = createRedisQuotaGuard(`redis://127.0.0.1:${redisPort}`, {
    keyPrefix: "stg_dual",
    defaultGwId: "gw-dual",
  });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    if (await redis.ping()) {
      ready = true;
      break;
    }
    await Bun.sleep(50);
  }
  if (!ready) throw new Error("Isolated Redis failed to start");
});

afterAll(async () => {
  if (redis) await redis.close().catch(() => undefined);
  if (db) await db.close({ timeout: 2 }).catch(() => undefined);
  if (redisProc) {
    redisProc.kill();
    await redisProc.exited.catch(() => undefined);
  }
  if (pgDataDir) {
    await runBin(join(PG_BIN, "pg_ctl"), [
      "-w",
      "-t",
      "15",
      "-D",
      pgDataDir,
      "-m",
      "immediate",
      "stop",
    ]).catch(() => undefined);
  }
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("v6 dual-currency isolation, MVCC xid8 rollups, and O(1) cold-month archive drop", () => {
  test("B7 + C6: USD & POINTS 500 concurrent charges each, 0 rollup/margin drift, O(1) cold drop <= 500ms, I1-I6 === 0", async () => {
    const coldMonth = addUtcMonths(currentUtcMonth, -2);
    await prepareUsageChargesMonth(db, coldMonth);

    const usdOrgId = fastUuidV7();
    const ptsOrgId = fastUuidV7();
    const usdKey1 = fastUuidV7();
    const usdKey2 = fastUuidV7();
    const ptsKey1 = fastUuidV7();
    const ptsKey2 = fastUuidV7();
    const model1 = fastUuidV7();
    const model2 = fastUuidV7();
    const chan1 = fastUuidV7();
    const chan2 = fastUuidV7();

    await db`INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code) VALUES (${usdOrgId}::uuid, 'dual-usd', 'Dual USD', 'USD', 'dual-ref-usd'), (${ptsOrgId}::uuid, 'dual-pts', 'Dual POINTS', 'POINTS', 'dual-ref-pts')`;
    await db`INSERT INTO public.wallets (organization_id, currency) VALUES (${usdOrgId}::uuid, 'USD'), (${ptsOrgId}::uuid, 'POINTS')`;
    await db`INSERT INTO public.models (id, public_id, display_name, provider_family) VALUES (${model1}::uuid, 'm-alpha', 'Alpha', 'openai'), (${model2}::uuid, 'm-beta', 'Beta', 'anthropic')`;
    await db`INSERT INTO public.channels (id, name, provider_preset, base_url) VALUES (${chan1}::uuid, 'ch-1', 'openai', 'https://api.example.invalid'), (${chan2}::uuid, 'ch-2', 'anthropic', 'https://api.example.invalid')`;
    await db`INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash) VALUES (${usdKey1}::uuid, ${usdOrgId}::uuid, 'uk1', 'sk-u1', 'h-u1'), (${usdKey2}::uuid, ${usdOrgId}::uuid, 'uk2', 'sk-u2', 'h-u2'), (${ptsKey1}::uuid, ${ptsOrgId}::uuid, 'pk1', 'sk-p1', 'h-p1'), (${ptsKey2}::uuid, ${ptsOrgId}::uuid, 'pk2', 'sk-p2', 'h-p2')`;

    await Promise.all([
      creditTopup(db, redis, {
        organizationId: usdOrgId,
        cashAtoms: 500_000_000_000n,
        idempotencyKey: "dual-usd-seed",
      }),
      creditTopup(db, redis, {
        organizationId: ptsOrgId,
        cashAtoms: 500_000_000_000n,
        idempotencyKey: "dual-pts-seed",
      }),
    ]);

    let currencyUpdateRejected = false;
    try {
      await db`UPDATE public.organizations SET settlement_currency = 'POINTS' WHERE id = ${usdOrgId}::uuid`;
    } catch {
      currencyUpdateRejected = true;
    }
    expect(currencyUpdateRejected).toBe(true);

    const batcher = createSettlementBatcher(db, redis, {
      lanes: 4,
      lowLoadFlushMs: 1,
      maxBatchSize: 128,
    });
    const usdChargeTasks = Array.from({ length: 500 }, (_, i) => {
      const isCold = i < 450;
      const isErr = i % 10 === 0;
      const day = isCold ? `${coldMonth}-${String((i % 20) + 1).padStart(2, "0")}` : null;
      return batcher.submit({
        requestId: fastUuidV7(),
        createdAt: day ? `${day}T10:00:00.000Z` : undefined,
        organizationId: usdOrgId,
        apiKeyId: i % 5 === 0 ? null : i % 2 === 0 ? usdKey1 : usdKey2,
        modelId: i % 2 === 0 ? model1 : model2,
        channelId: i % 7 === 0 ? null : i % 2 === 0 ? chan1 : chan2,
        operation: "chat.completions",
        status: isErr ? "ERROR" : "SETTLED",
        inputTokens: BigInt(100 + i),
        outputTokens: isErr ? 0n : BigInt(50 + (i % 40)),
        cacheReadTokens: BigInt(i % 15),
        reasoningTokens: BigInt(i % 7),
        customerCurrency: "USD",
        customerCostAtoms: isErr ? 0n : BigInt(1_000_000 + i * 1_000),
        supplierCostUsdAtoms: isErr ? 0n : BigInt(600_000 + i * 500),
      });
    });

    const ptsChargeTasks = Array.from({ length: 500 }, (_, i) => {
      const isCold = i < 450;
      const isErr = i % 12 === 0;
      const day = isCold ? `${coldMonth}-${String((i % 20) + 1).padStart(2, "0")}` : null;
      return batcher.submit({
        requestId: fastUuidV7(),
        createdAt: day ? `${day}T11:00:00.000Z` : undefined,
        organizationId: ptsOrgId,
        apiKeyId: i % 6 === 0 ? null : i % 2 === 0 ? ptsKey1 : ptsKey2,
        modelId: i % 2 === 0 ? model1 : model2,
        channelId: i % 8 === 0 ? null : i % 2 === 0 ? chan1 : chan2,
        operation: "chat.completions",
        status: isErr ? "ERROR" : "SETTLED",
        inputTokens: BigInt(200 + i),
        outputTokens: isErr ? 0n : BigInt(80 + (i % 30)),
        cacheReadTokens: BigInt(i % 11),
        reasoningTokens: BigInt(i % 5),
        customerCurrency: "POINTS",
        customerCostAtoms: isErr ? 0n : BigInt(1_500_000 + i * 2_000),
        supplierCostUsdAtoms: isErr ? 0n : BigInt(700 + i),
        fxRateSnapshot: "1000",
      });
    });

    const [usdResults, ptsResults] = await Promise.all([
      Promise.all(usdChargeTasks),
      Promise.all(ptsChargeTasks),
    ]);
    await batcher.drain();
    expect(usdResults.every((r) => r.status === "COMMITTED")).toBe(true);
    expect(ptsResults.every((r) => r.status === "COMMITTED")).toBe(true);

    const usdColdRefundTarget = usdResults[1]!;
    const ptsColdRefundTarget = ptsResults[1]!;
    await Promise.all([
      refundUsageCharge(db, redis, {
        chargeId: usdColdRefundTarget.chargeId!,
        amountAtoms: 250_000n,
        reason: "usd cold refund",
        idempotencyKey: "dual-usd-cold-ref",
      }),
      refundUsageCharge(db, redis, {
        chargeId: ptsColdRefundTarget.chargeId!,
        amountAtoms: 300_000n,
        reason: "pts cold refund",
        idempotencyKey: "dual-pts-cold-ref",
      }),
    ]);

    const firstDrain = await drainUsageDailyRollups(db, 150);
    expect(firstDrain.totalProcessedRows).toBe(1_000);
    const secondDrain = await drainUsageDailyRollups(db, 150);
    expect(secondDrain.totalProcessedRows).toBe(0);

    type CurAgg = {
      customer_currency: "USD" | "POINTS";
      reqs: string;
      errs: string;
      in_tok: string;
      out_tok: string;
      cr_tok: string;
      rt_tok: string;
      cost: string;
      ref: string;
      sup: string;
    };
    const chargeAgg = await db<CurAgg[]>`
      SELECT customer_currency, count(*)::text AS reqs, count(*) FILTER (WHERE status = 'ERROR')::text AS errs,
        sum(input_tokens)::text AS in_tok, sum(output_tokens)::text AS out_tok, sum(cache_read_tokens)::text AS cr_tok,
        sum(reasoning_tokens)::text AS rt_tok, sum(customer_cost_atoms)::text AS cost, sum(refunded_atoms)::text AS ref,
        sum(supplier_cost_usd_atoms)::text AS sup
      FROM public.usage_charges GROUP BY customer_currency ORDER BY customer_currency ASC
    `;
    const rollupAgg = await db<CurAgg[]>`
      SELECT customer_currency, sum(request_count)::text AS reqs, sum(error_count)::text AS errs,
        sum(input_tokens)::text AS in_tok, sum(output_tokens)::text AS out_tok, sum(cache_read_tokens)::text AS cr_tok,
        sum(reasoning_tokens)::text AS rt_tok, sum(customer_cost_atoms)::text AS cost, sum(refunded_atoms)::text AS ref,
        sum(supplier_cost_usd_atoms)::text AS sup
      FROM public.usage_daily_rollups GROUP BY customer_currency ORDER BY customer_currency ASC
    `;
    expect(rollupAgg).toEqual(chargeAgg);

    const calcUnifiedGrossMarginUsd = (rows: CurAgg[]) => {
      const byCur = new Map(rows.map((r) => [r.customer_currency, r]));
      const u = byCur.get("USD")!;
      const p = byCur.get("POINTS")!;
      const usdNet = BigInt(u.cost) - BigInt(u.ref);
      const ptsNetUsd = convertPointsToUsdAtoms(BigInt(p.cost) - BigInt(p.ref), 1_000n);
      const supUsd = BigInt(u.sup) + BigInt(p.sup);
      return usdNet + ptsNetUsd - supUsd;
    };
    expect(calcUnifiedGrossMarginUsd(rollupAgg)).toBe(calcUnifiedGrossMarginUsd(chargeAgg));

    const archiveDir = join(tempDir, "archive");
    const manifestPath = await exportUsageChargesMonth(db, coldMonth, archiveDir);
    const manifest = await verifyUsageChargesArchive(manifestPath);
    expect(manifest.currency_aggregates.map((c) => c.currency).sort()).toEqual(["POINTS", "USD"]);

    const badManifestPath = join(archiveDir, "tampered.json");
    const manifestJson = JSON.parse(await readFile(manifestPath, "utf8")) as {
      manifest_sha256: string;
    };
    manifestJson.manifest_sha256 = "0".repeat(64);
    await writeFile(badManifestPath, JSON.stringify(manifestJson));
    await expect(dropArchivedUsageChargesMonth(db, badManifestPath)).rejects.toThrow();

    const t0 = performance.now();
    const dropped = await dropArchivedUsageChargesMonth(db, manifestPath);
    const dropElapsedMs = performance.now() - t0;
    expect(dropped.dropped).toBe(true);
    expect(dropElapsedMs).toBeLessThanOrEqual(500);

    const [remainingCount] = await db<
      { c: string }[]
    >`SELECT count(*)::text AS c FROM public.usage_charges`;
    expect(Number(remainingCount!.c)).toBe(100);

    const rollupAfterDrop = await db<CurAgg[]>`
      SELECT customer_currency, sum(request_count)::text AS reqs, sum(error_count)::text AS errs,
        sum(input_tokens)::text AS in_tok, sum(output_tokens)::text AS out_tok, sum(cache_read_tokens)::text AS cr_tok,
        sum(reasoning_tokens)::text AS rt_tok, sum(customer_cost_atoms)::text AS cost, sum(refunded_atoms)::text AS ref,
        sum(supplier_cost_usd_atoms)::text AS sup
      FROM public.usage_daily_rollups GROUP BY customer_currency ORDER BY customer_currency ASC
    `;
    expect(rollupAfterDrop).toEqual(rollupAgg);

    expect((await hydrateOrgBalance(db, usdOrgId)).balanceVersion).toBeGreaterThan(0n);
    expect((await hydrateOrgBalance(db, ptsOrgId)).balanceVersion).toBeGreaterThan(0n);

    const report = await auditBillingConservation(db, redis);
    expect(report.violations).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
