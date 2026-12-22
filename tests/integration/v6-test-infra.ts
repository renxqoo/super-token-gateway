import type { Dimension } from "@gateway/ai/values";
import type { ModelPricingRates } from "@gateway/contracts";
import { createDbPool, fastUuidV7, migrateDatabase } from "@gateway/db";
import {
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  type PricingSpec,
  type Rational,
  type SettlementCurrency,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { once } from "node:events";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

export function addUtcMonths(month: string, offset: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + offset, 1));
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export async function seedBillingOrg(
  db: SQL,
  n: number,
  currency: SettlementCurrency,
  opts?: { spendLimitAtoms?: bigint; spendLimitWindow?: "DAILY" | "MONTHLY" | "LIFETIME" },
) {
  const [orgId, keyId] = [fastUuidV7(), fastUuidV7()];
  await db`INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code) VALUES (${orgId}::uuid, ${`org-${n}`}, ${`Org ${n}`}, ${currency}, ${`ref-${n}-${orgId.slice(-6)}`})`;
  await db`INSERT INTO public.wallets (organization_id, currency) VALUES (${orgId}::uuid, ${currency})`;
  await db`INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash, spend_limit_atoms, spend_limit_window) VALUES (${keyId}::uuid, ${orgId}::uuid, ${`Key ${n}`}, ${`sk-${n}`}, ${`hash-${n}-${orgId}`}, ${opts?.spendLimitAtoms?.toString() ?? null}::bigint, ${opts?.spendLimitWindow ?? "LIFETIME"})`;
  return { orgId, keyId };
}

export async function seedBillingPlan(
  db: SQL,
  currency: SettlementCurrency,
  allowanceAtoms: bigint,
) {
  const planId = fastUuidV7();
  await db`INSERT INTO public.plans (id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms, reset_interval) VALUES (${planId}::uuid, ${`plan-${planId.slice(-8)}`}, 'Pro', ${currency}, 'MONTHLY', 2000, 'USD', ${allowanceAtoms.toString()}::bigint, 'MONTHLY')`;
  return planId;
}

export async function seedModelPriceVersions(
  db: SQL,
  opts: {
    modelId: string;
    supplierRatesUsd: ModelPricingRates;
    customerRatesUsd: ModelPricingRates;
    customerRatesPoints?: ModelPricingRates | null | undefined;
    contextWindow?: number | undefined;
    maxOutputTokens?: number | undefined;
  },
): Promise<void> {
  const ctxCeil = String(opts.contextWindow ?? 128_000);
  const outCeil = String(opts.maxOutputTokens ?? 16_384);
  const insertOne = async (
    side: "SUPPLIER" | "CUSTOMER",
    currency: "USD" | "POINTS",
    src: ModelPricingRates,
  ) => {
    const rates: Partial<Record<Dimension, Rational>> = {};
    const ceilings: Partial<Record<Dimension, string>> = {};
    const spec: PricingSpec = {};
    if (src.input !== undefined) {
      rates.input_tokens = perMillionRateToAtomRational(src.input, currency);
      ceilings.input_tokens = ctxCeil;
    }
    if (src.output !== undefined) {
      rates.output_tokens = perMillionRateToAtomRational(src.output, currency);
      ceilings.output_tokens = outCeil;
    }
    if (src.cache_read !== undefined) {
      rates.cached_input_tokens = perMillionRateToAtomRational(src.cache_read, currency);
      ceilings.cached_input_tokens = ctxCeil;
    }
    if (src.cache_write_5m !== undefined) {
      rates.cache_write_5m_tokens = perMillionRateToAtomRational(src.cache_write_5m, currency);
      ceilings.cache_write_5m_tokens = ctxCeil;
    }
    if (src.cache_write_1h !== undefined) {
      rates.cache_write_1h_tokens = perMillionRateToAtomRational(src.cache_write_1h, currency);
      ceilings.cache_write_1h_tokens = ctxCeil;
    }
    if (src.image !== undefined) {
      rates.images = perUnitRateToAtomRational(src.image, currency);
      ceilings.images = "10";
    }
    if (src.reasoning !== undefined) {
      spec.reasoning_rate = perMillionRateToAtomRational(src.reasoning, currency);
      ceilings.output_tokens = outCeil;
    }
    const digest = new Bun.CryptoHasher("sha256")
      .update(
        `${opts.modelId}:${side}:${currency}:${JSON.stringify(rates)}:${JSON.stringify(spec)}`,
      )
      .digest("hex");
    await db`
      INSERT INTO public.price_versions (
        id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
        version, effective_from, source, source_digest
      )
      VALUES (
        ${fastUuidV7()}::uuid,
        ${opts.modelId}::uuid,
        '*',
        ${side},
        ${currency},
        'PROVIDER_USAGE',
        ${db.json(rates)},
        ${db.json(ceilings)},
        ${db.json(spec)},
        1,
        now() - INTERVAL '1 hour',
        'MANUAL',
        ${digest}
      )
    `;
  };
  await insertOne("SUPPLIER", "USD", opts.supplierRatesUsd);
  await insertOne("CUSTOMER", "USD", opts.customerRatesUsd);
  if (opts.customerRatesPoints) {
    await insertOne("CUSTOMER", "POINTS", opts.customerRatesPoints);
  }
}

const PG_BIN = process.env.PG_TOOLS_DIRECTORY ?? "/opt/homebrew/opt/postgresql@17/bin";
const REDIS_BIN = process.env.DURABILITY_REDIS_SERVER ?? "/opt/homebrew/opt/redis/bin/redis-server";

export async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to allocate port");
  await new Promise<void>((r) => srv.close(() => r()));
  return addr.port;
}

export async function runBin(binPath: string, args: string[]): Promise<string> {
  const proc = Bun.spawn([binPath, ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${binPath} exited ${code}: ${out}\n${err}`);
  return out;
}

export async function waitFor<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs = 8_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null && val !== undefined) return val;
    await Bun.sleep(40);
  }
  throw new Error("Timed out waiting for condition");
}

export async function startIsolatedPgRedis(opts: {
  prefix: string;
  pgUser: string;
  dbName: string;
}) {
  const tempDir = await mkdtemp(opts.prefix);
  const pgDataDir = join(tempDir, "pgdata");
  const [pgPort, redisPort] = await Promise.all([findFreePort(), findFreePort()]);
  await runBin(join(PG_BIN, "initdb"), [
    "-D",
    pgDataDir,
    "-U",
    opts.pgUser,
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

  const adminDb = createDbPool(
    `postgres://${opts.pgUser}@127.0.0.1:${pgPort}/postgres`,
    "migration",
  );
  try {
    await adminDb.unsafe(`CREATE DATABASE ${opts.dbName}`);
  } finally {
    await adminDb.close({ timeout: 2 });
  }

  const databaseUrl = `postgres://${opts.pgUser}@127.0.0.1:${pgPort}/${opts.dbName}`;
  const db = createDbPool(databaseUrl, "gateway");
  await migrateDatabase(db);

  const redisProc = Bun.spawn(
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
  const redisUrl = `redis://127.0.0.1:${redisPort}`;

  return {
    databaseUrl,
    redisUrl,
    db,
    async stop() {
      await db.close({ timeout: 2 }).catch(() => undefined);
      redisProc.kill();
      await redisProc.exited.catch(() => undefined);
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
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
