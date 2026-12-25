import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type ConservationReport,
  type QuotaGuard,
} from "@gateway/billing";
import { createDbPool, fastUuidV7, migrateDatabase } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { appendFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const BENCH_ENCRYPTION_KEYS =
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const BENCH_KEY_PEPPER = "v6-bench-prod-pepper-0123456789abcdef";

export const pgBin =
  process.env.PG_TOOLS_DIRECTORY?.trim() ||
  (Bun.which("postgres")
    ? resolve(Bun.which("postgres")!, "..")
    : "/opt/homebrew/opt/postgresql@17/bin");

export function resolvePgBin(name: string): string {
  const dir = process.env.PG_TOOLS_DIRECTORY?.trim();
  if (dir) return join(dir, name);
  return Bun.which(name) ?? join("/opt/homebrew/opt/postgresql@17/bin", name);
}

export function resolveRedisBin(): string {
  const configured = process.env.DURABILITY_REDIS_SERVER?.trim();
  if (configured) return configured;
  return Bun.which("redis-server") ?? "/opt/homebrew/opt/redis/bin/redis-server";
}

export function baseChildEnv(): Record<string, string> {
  const env: Record<string, string> = { LC_ALL: "C", LANG: "C" };
  for (const key of ["PATH", "HOME", "TMPDIR"] as const) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to allocate port");
  await new Promise<void>((done) => srv.close(() => done()));
  return addr.port;
}

export async function waitForJson(
  url: string,
  timeoutMs = 20_000,
  predicate?: (body: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) {
        const body = (await res.json()) as Record<string, unknown>;
        if (!predicate || predicate(body)) return body;
      }
    } catch (error) {
      lastErr = error;
    }
    await Bun.sleep(60);
  }
  const detail = lastErr instanceof Error ? ` (${lastErr.message})` : "";
  throw new Error(`Timed out waiting for ${url}${detail}`);
}

export function runSync(cwd: string, args: string[], env: Record<string, string>): Promise<void> {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, args, { cwd, env, stdio: "inherit" });
    proc.on("exit", (code) => {
      if (code === 0) done();
      else fail(new Error(`Exited ${code}: ${args.join(" ")}`));
    });
  });
}

export async function runPgBin(binDir: string, name: string, args: string[]): Promise<void> {
  const binPath = join(binDir, name);
  const proc = Bun.spawn([binPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${name} failed (${code}): ${stdout} ${stderr}`);
}

export async function stopProcesses(procs: ChildProcess[]): Promise<void> {
  const running = procs.filter(
    (proc) => proc.pid && proc.exitCode === null && proc.signalCode === null,
  );
  const exits = Promise.all(
    running.map(
      (proc) => new Promise<void>((resolveExit) => proc.once("exit", () => resolveExit())),
    ),
  );
  for (const proc of running) proc.kill("SIGTERM");
  await Promise.race([exits, sleep(12_000, undefined, { ref: false })]);
  for (const proc of running) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  }
  await exits;
}

export function percentile(sorted: readonly number[] | Uint32Array, p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Number((sorted[idx]! as number).toFixed(2));
}

export function percentileMsFromUs(sortedUs: Uint32Array, p: number): number {
  if (sortedUs.length === 0) return 0;
  const idx = Math.min(sortedUs.length - 1, Math.floor((sortedUs.length - 1) * p));
  return Number((sortedUs[idx]! / 1000).toFixed(3));
}

export type PgDurabilitySettings = {
  readonly fsync: string;
  readonly full_page_writes: string;
  readonly synchronous_commit: string;
  readonly wal_compression: string;
  readonly shared_buffers: string;
  readonly max_wal_size: string;
  readonly max_connections: string;
};

export type IsolatedPgCluster = {
  readonly port: number;
  readonly user: string;
  readonly dataDir: string;
  readonly durability: PgDurabilitySettings;
  createDatabase(dbName: string): Promise<{ readonly url: string; readonly db: SQL }>;
  dropDatabase(dbName: string): Promise<void>;
  stop(): Promise<void>;
};

export async function startIsolatedPg17(tempDir: string): Promise<IsolatedPgCluster> {
  const dataDir = join(tempDir, "pgdata");
  const user = "v6_bench_pg";
  const port = await findFreePort();
  const binDir = resolve(resolvePgBin("postgres"), "..");

  await runPgBin(binDir, "initdb", [
    "-D",
    dataDir,
    "-U",
    user,
    "-A",
    "trust",
    "--encoding=UTF8",
    "--no-locale",
  ]);
  await appendFile(
    join(dataDir, "postgresql.conf"),
    [
      "",
      "listen_addresses = '127.0.0.1'",
      `unix_socket_directories = '${tempDir}'`,
      "max_connections = 200",
      "shared_buffers = 2GB",
      "max_wal_size = 4GB",
      "min_wal_size = 512MB",
      "checkpoint_timeout = 15min",
      "fsync = on",
      "full_page_writes = on",
      "synchronous_commit = on",
      "wal_compression = lz4",
      "",
    ].join("\n"),
  );
  await runPgBin(binDir, "pg_ctl", [
    "-w",
    "-t",
    "20",
    "-D",
    dataDir,
    "-l",
    join(tempDir, "postgres.log"),
    "-o",
    `-p ${port}`,
    "start",
  ]);

  const adminUrl = `postgres://${user}@127.0.0.1:${port}/postgres`;
  const adminDb = createDbPool(adminUrl, "migration");
  let durability: PgDurabilitySettings;
  try {
    const showSetting = async (name: string): Promise<string> => {
      const [row] = await adminDb.unsafe(`SHOW ${name}`);
      const val = row ? Object.values(row as Record<string, unknown>)[0] : undefined;
      return String(val ?? "");
    };
    durability = {
      fsync: await showSetting("fsync"),
      full_page_writes: await showSetting("full_page_writes"),
      synchronous_commit: await showSetting("synchronous_commit"),
      wal_compression: await showSetting("wal_compression"),
      shared_buffers: await showSetting("shared_buffers"),
      max_wal_size: await showSetting("max_wal_size"),
      max_connections: await showSetting("max_connections"),
    };
    if (
      durability.fsync !== "on" ||
      durability.full_page_writes !== "on" ||
      durability.synchronous_commit !== "on" ||
      durability.wal_compression !== "lz4"
    ) {
      throw new Error(`PG durability assertion failed: ${JSON.stringify(durability)}`);
    }
  } finally {
    await adminDb.close({ timeout: 2 });
  }

  return {
    port,
    user,
    dataDir,
    durability,
    async createDatabase(dbName: string) {
      const adm = createDbPool(adminUrl, "migration");
      try {
        await adm.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await adm.unsafe(`CREATE DATABASE ${dbName}`);
      } finally {
        await adm.close({ timeout: 2 });
      }
      const url = `postgres://${user}@127.0.0.1:${port}/${dbName}`;
      const db = createDbPool(url, "migration");
      await migrateDatabase(db);
      return { url, db };
    },
    async dropDatabase(dbName: string) {
      const adm = createDbPool(adminUrl, "migration");
      try {
        await adm.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      } finally {
        await adm.close({ timeout: 2 });
      }
    },
    async stop() {
      await runPgBin(binDir, "pg_ctl", [
        "-w",
        "-t",
        "15",
        "-D",
        dataDir,
        "-m",
        "immediate",
        "stop",
      ]).catch(() => undefined);
    },
  };
}

export type IsolatedRedis = {
  readonly port: number;
  readonly url: string;
  flushAll(): Promise<void>;
  stop(): Promise<void>;
};

export async function startIsolatedRedis(tempDir: string): Promise<IsolatedRedis> {
  const port = await findFreePort();
  const url = `redis://127.0.0.1:${port}`;
  const proc = Bun.spawn(
    [
      resolveRedisBin(),
      "--bind",
      "127.0.0.1",
      "--port",
      String(port),
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      tempDir,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    },
  );
  const probe = createRedisQuotaGuard(url, { keyPrefix: "stg_probe" });
  const deadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (await probe.ping()) {
      ready = true;
      break;
    }
    await Bun.sleep(50);
  }
  await probe.close();
  if (!ready) {
    proc.kill();
    throw new Error("Timed out waiting for isolated Redis server");
  }

  return {
    port,
    url,
    async flushAll() {
      const client = new Bun.RedisClient(url, { connectionTimeout: 2000 });
      try {
        await client.connect();
        await client.send("FLUSHALL", []);
      } finally {
        client.close();
      }
    },
    async stop() {
      proc.kill();
      await proc.exited.catch(() => undefined);
    },
  };
}

export function spawnExecutable(
  binPath: string,
  args: readonly string[],
  env: Record<string, string>,
): ChildProcess {
  const proc = spawn(resolve(binPath), [...args], {
    cwd: process.cwd(),
    env: { ...baseChildEnv(), ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (text) process.stderr.write(`[${binPath} ${args.join(" ")}] ${text}\n`);
  });
  return proc;
}

export function spawnBunScript(
  entry: string,
  args: readonly string[],
  env: Record<string, string>,
): ChildProcess {
  const proc = spawn(process.execPath, ["--no-env-file", resolve(entry), ...args], {
    cwd: process.cwd(),
    env: { ...baseChildEnv(), ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (text) process.stderr.write(`[${entry}] ${text}\n`);
  });
  return proc;
}

export async function getCurrentWalLsn(db: SQL): Promise<string> {
  const [row] = await db<{ lsn: string }[]>`SELECT pg_current_wal_lsn()::text AS lsn`;
  if (!row?.lsn) throw new Error("Failed to query pg_current_wal_lsn()");
  return row.lsn;
}

export async function measureWalBytes(db: SQL, startLsn: string): Promise<bigint> {
  const [row] = await db<{ bytes: string }[]>`
    SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), ${startLsn}::pg_lsn)::bigint::text AS bytes
  `;
  return BigInt(row?.bytes ?? "0");
}

export async function countUsageCharges(db: SQL): Promise<number> {
  const [row] = await db<
    { cnt: string }[]
  >`SELECT count(*)::bigint::text AS cnt FROM public.usage_charges`;
  return Number(row?.cnt ?? "0");
}

export async function waitForDrainedHolds(
  quotaGuard: QuotaGuard,
  orgIds: readonly string[],
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const active = await quotaGuard.listActiveHoldOrgs();
    if (active.length === 0) {
      const states = await Promise.all(orgIds.map((id) => quotaGuard.inspectOrgState(id)));
      const allZero = states.every(
        (st) => st === null || (st.holdsCount === 0 && st.reservedAtoms === 0n),
      );
      if (allZero) return;
    }
    await Bun.sleep(50);
  }
  throw new Error("Timed out waiting for Redis holds to drain");
}

export type BenchTenant = {
  readonly index: number;
  readonly orgId: string;
  readonly keyId: string;
  readonly rawKey: string;
  readonly currency: SettlementCurrency;
};

export async function seedBenchCatalogAndTenants(input: {
  readonly db: SQL;
  readonly quotaGuard: QuotaGuard;
  readonly upstreamBaseUrl: string;
  readonly orgCount: number;
  readonly dailySpendLimitAtoms: bigint | null;
  readonly orgMaxConcurrency: number;
  readonly topupAtoms?: bigint | undefined;
}): Promise<{
  readonly modelId: string;
  readonly channelId: string;
  readonly tenants: readonly BenchTenant[];
}> {
  const { db, quotaGuard, upstreamBaseUrl, orgCount, dailySpendLimitAtoms, orgMaxConcurrency } =
    input;
  const keyring = parseEncryptionKeyring(BENCH_ENCRYPTION_KEYS);
  const [modelId, channelId, channelKeyId] = [fastUuidV7(), fastUuidV7(), fastUuidV7()];

  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, context_window, max_output_tokens)
    VALUES (${modelId}::uuid, 'gpt-4o', 'GPT-4o', 'openai', ARRAY['chat', 'responses'], 128000, 16384)
  `;
  await db`
    INSERT INTO public.channels (id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps, priority, weight)
    VALUES (${channelId}::uuid, 'bench-openai', 'openai', ${`${upstreamBaseUrl}/openai`}, '{}'::jsonb, 10000, 100, 100)
  `;
  const encrypted = encryptWithKeyring(
    "sk-bench-upstream-key",
    keyring,
    `channel_key:${channelId}:${channelKeyId}`,
  );
  await db`
    INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint, weight)
    VALUES (${channelKeyId}::uuid, ${channelId}::uuid, 'primary', ${encrypted}, '...key', 100)
  `;
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight)
    VALUES (${fastUuidV7()}::uuid, ${modelId}::uuid, ${channelId}::uuid, 'gpt-4o', 100, 100)
  `;
  const supplierRates = {
    input_tokens: { numerator: "2500", denominator: "1" },
    output_tokens: { numerator: "10000", denominator: "1" },
    cached_input_tokens: { numerator: "1250", denominator: "1" },
  };
  const customerRates = {
    input_tokens: { numerator: "3000", denominator: "1" },
    output_tokens: { numerator: "12000", denominator: "1" },
    cached_input_tokens: { numerator: "1500", denominator: "1" },
  };
  const ceilings = {
    input_tokens: "128000",
    output_tokens: "16384",
    cached_input_tokens: "128000",
  };
  const supDigest = new Bun.CryptoHasher("sha256")
    .update(`bench:${modelId}:SUPPLIER:USD:${JSON.stringify(supplierRates)}`)
    .digest("hex");
  const custDigest = new Bun.CryptoHasher("sha256")
    .update(`bench:${modelId}:CUSTOMER:USD:${JSON.stringify(customerRates)}`)
    .digest("hex");
  await db`
    INSERT INTO public.price_versions (
      id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
      version, effective_from, source, source_digest
    )
    VALUES
      (
        ${fastUuidV7()}::uuid, ${modelId}::uuid, '*', 'SUPPLIER', 'USD', 'PROVIDER_USAGE',
        ${db.json(supplierRates)}, ${db.json(ceilings)}, '{}'::jsonb,
        1, now() - INTERVAL '1 hour', 'MANUAL', ${supDigest}
      ),
      (
        ${fastUuidV7()}::uuid, ${modelId}::uuid, '*', 'CUSTOMER', 'USD', 'PROVIDER_USAGE',
        ${db.json(customerRates)}, ${db.json(ceilings)}, '{}'::jsonb,
        1, now() - INTERVAL '1 hour', 'MANUAL', ${custDigest}
      )
  `;

  const topupAtoms = input.topupAtoms ?? 100_000_000_000_000n;
  const tenants: BenchTenant[] = [];

  for (let i = 0; i < orgCount; i++) {
    const orgId = fastUuidV7();
    const keyId = fastUuidV7();
    const slug = `bench-org-${String(i).padStart(4, "0")}`;
    const rawKey = `sk_bench_${String(i).padStart(4, "0")}_${crypto.randomUUID().replaceAll("-", "")}`;
    const keyHash = verifier(rawKey, BENCH_KEY_PEPPER);

    await db`
      INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code, max_concurrency)
      VALUES (${orgId}::uuid, ${slug}, ${`Bench Org ${i}`}, 'USD', ${`BREF${String(i).padStart(4, "0")}`}, ${orgMaxConcurrency})
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency)
      VALUES (${orgId}::uuid, 'USD')
    `;
    await db`
      INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash, spend_limit_atoms, spend_limit_window)
      VALUES (
        ${keyId}::uuid, ${orgId}::uuid, ${`Bench Key ${i}`}, ${rawKey.slice(0, 14)},
        ${keyHash}, ${dailySpendLimitAtoms?.toString() ?? null}::bigint, ${dailySpendLimitAtoms !== null ? "DAILY" : null}
      )
    `;
    await creditTopup(db, quotaGuard, {
      organizationId: orgId,
      cashAtoms: topupAtoms,
      idempotencyKey: `bench-topup-${orgId}`,
    });
    tenants.push({ index: i, orgId, keyId, rawKey, currency: "USD" });
  }

  return { modelId, channelId, tenants };
}

export function formatConservationSummary(report: ConservationReport) {
  return {
    ok: report.ok,
    i1_cash_drift_atoms: report.i1CashDriftAtoms.toString(),
    i2_grant_drift_atoms: report.i2GrantDriftAtoms.toString(),
    i3_subscription_drift_atoms: report.i3SubscriptionDriftAtoms.toString(),
    i4_charge_drift_atoms: report.i4ChargeDriftAtoms.toString(),
    i4_refund_drift_atoms: report.i4RefundDriftAtoms.toString(),
    i4_duplicate_request_ids: report.i4DuplicateRequestIds,
    i5_bounds_violations: report.i5BoundsViolations,
    i6_redis_drift_atoms: report.i6RedisDriftAtoms.toString(),
    i6_redis_reserved_atoms: report.i6RedisReservedAtoms.toString(),
    i6_redis_holds_count: report.i6RedisHoldsCount,
    i6_key_spend_drift_atoms: report.i6KeySpendDriftAtoms.toString(),
    violations: report.violations,
  };
}

export async function verifyConservationStrict(
  db: SQL,
  quotaGuard?: QuotaGuard | null,
): Promise<ConservationReport> {
  const report = await auditBillingConservation(db, quotaGuard);
  if (
    !report.ok ||
    report.i1CashDriftAtoms !== 0n ||
    report.i2GrantDriftAtoms !== 0n ||
    report.i3SubscriptionDriftAtoms !== 0n ||
    report.i4ChargeDriftAtoms !== 0n ||
    report.i4RefundDriftAtoms !== 0n ||
    report.i4DuplicateRequestIds !== 0 ||
    report.i5BoundsViolations !== 0 ||
    report.i6RedisDriftAtoms !== 0n ||
    report.i6RedisReservedAtoms !== 0n ||
    report.i6RedisHoldsCount !== 0 ||
    report.i6KeySpendDriftAtoms !== 0n
  ) {
    throw new Error(
      `Conservation check failed: ${JSON.stringify(formatConservationSummary(report))}`,
    );
  }
  return report;
}

export async function cleanupTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}
