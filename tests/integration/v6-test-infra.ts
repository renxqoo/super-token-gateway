import { createDbPool, fastUuidV7, migrateDatabase } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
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
