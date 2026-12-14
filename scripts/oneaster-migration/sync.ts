import { chmodSync, closeSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { SQL } from "bun";
import {
  CONSOLE_SCHEMA_VERSION,
  createConsoleDatabase,
  migrateConsoleDb,
} from "@gateway/console-api";
import {
  createDatabase,
  createLedgerEngine,
  migrate as migrateLedgerDb,
  SCHEMA_VERSION,
} from "@gateway/ledger";
import {
  assertDistinctDatabases,
  assertSafeSourceRestore,
  assertSafeTargetReset,
  buildRemoteDumpCommand,
  formatDatabaseSummary,
  parsePostgresUrl,
  parseSyncArgs,
  redactSecrets,
  resolvePgBin,
  splitPostgresPassword,
  syncUsageText,
} from "./sync-lib.ts";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function pgSubprocessEnv(password: string | null): Record<string, string | undefined> {
  if (!password) return { ...process.env };
  return { ...process.env, PGPASSWORD: password };
}

function precreateSecretFile(filePath: string): void {
  const fd = openSync(filePath, "wx", 0o600);
  closeSync(fd);
  chmodSync(filePath, 0o600);
}

function runProcess(
  cmd: string[],
  options?: {
    env?: Record<string, string | undefined>;
    stdoutFile?: string;
    captureStdout?: boolean;
    secrets?: readonly (string | null | undefined)[];
  },
): { stdout: string; stderr: string } {
  const proc = Bun.spawnSync(cmd, {
    env: options?.env ?? process.env,
    stdout: options?.stdoutFile ? Bun.file(options.stdoutFile) : "pipe",
    stderr: "pipe",
  });
  const stderr = proc.stderr ? proc.stderr.toString() : "";
  const stdout = !options?.stdoutFile && proc.stdout ? proc.stdout.toString() : "";
  if (proc.exitCode !== 0) {
    const rawDetail = stderr.trim() || stdout.trim();
    const detail = redactSecrets(rawDetail, options?.secrets);
    throw new Error(`Command failed (exit ${proc.exitCode}): ${cmd[0]} ${detail}`.slice(0, 800));
  }
  return { stdout, stderr };
}

function quotePgIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

async function recreateDatabase(rawUrl: string): Promise<void> {
  const info = parsePostgresUrl(rawUrl);
  const adminDb = new SQL(info.adminUrl, { max: 1 });
  try {
    await adminDb`
      SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
      WHERE datname = ${info.dbName} AND pid <> pg_backend_pid()
    `;
    await adminDb.unsafe(`DROP DATABASE IF EXISTS ${quotePgIdent(info.dbName)}`);
    await adminDb.unsafe(`CREATE DATABASE ${quotePgIdent(info.dbName)}`);
  } finally {
    await adminDb.close();
  }
}

async function ensureDatabaseExists(rawUrl: string): Promise<void> {
  const info = parsePostgresUrl(rawUrl);
  const adminDb = new SQL(info.adminUrl, { max: 1 });
  try {
    const rows = await adminDb<{ exists: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = ${info.dbName}) AS exists
    `;
    if (!rows[0]?.exists) {
      await adminDb.unsafe(`CREATE DATABASE ${quotePgIdent(info.dbName)}`);
    }
  } finally {
    await adminDb.close();
  }
}

function pullRemoteDump(
  host: string,
  remoteDb: string,
  remotePgDump: string,
  remoteSudoUser: string | null,
  includeBodies: boolean,
  dumpFile: string,
): { path: string; bytes: number } {
  const absPath = resolve(dumpFile);
  mkdirSync(dirname(absPath), { recursive: true, mode: 0o700 });
  const tempPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
  const remoteCmd = buildRemoteDumpCommand(remoteDb, remotePgDump, remoteSudoUser, includeBodies);
  precreateSecretFile(tempPath);
  try {
    runProcess(["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", "--", host, remoteCmd], {
      stdoutFile: tempPath,
    });
    chmodSync(tempPath, 0o600);
    const size = statSync(tempPath).size;
    if (size < 1024) {
      throw new Error(`Pulled dump is unexpectedly small (${size} bytes)`);
    }
    renameSync(tempPath, absPath);
    return { path: absPath, bytes: size };
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function backupSourceDatabase(
  pgDumpBin: string,
  sourceUrl: string,
  backupDir: string,
): { path: string; bytes: number } {
  const absDir = resolve(backupDir);
  mkdirSync(absDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const info = parsePostgresUrl(sourceUrl);
  const { safeUrl, password } = splitPostgresPassword(sourceUrl);
  const outPath = join(absDir, `${info.dbName}-${stamp}.dump`);
  precreateSecretFile(outPath);
  try {
    runProcess(
      [pgDumpBin, "-Fc", "-Z", "6", "--no-owner", "--no-acl", "-f", outPath, "-d", safeUrl],
      { env: pgSubprocessEnv(password), secrets: [password] },
    );
    chmodSync(outPath, 0o600);
    return { path: outPath, bytes: statSync(outPath).size };
  } catch (error) {
    rmSync(outPath, { force: true });
    throw error;
  }
}

async function restoreDumpIntoSource(
  pgRestoreBin: string,
  sourceUrl: string,
  dumpPath: string,
  jobs: number,
): Promise<number> {
  const absDump = resolve(dumpPath);
  if (statSync(absDump).size < 1024) {
    throw new Error(`Dump file is missing or too small: ${absDump}`);
  }
  await recreateDatabase(sourceUrl);
  const { safeUrl, password } = splitPostgresPassword(sourceUrl);
  runProcess([pgRestoreBin, "--no-owner", "--no-acl", "-j", String(jobs), "-d", safeUrl, absDump], {
    env: pgSubprocessEnv(password),
    secrets: [password],
  });
  const src = new SQL(sourceUrl, { max: 2 });
  try {
    const [row] = await src<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM pg_tables WHERE schemaname = 'public'
    `;
    return Number(row?.cnt ?? "0");
  } finally {
    await src.close();
  }
}

async function applySchemaAndRoles(
  psqlBin: string,
  ledgerUrl: string,
  consoleUrl: string,
): Promise<void> {
  await ensureDatabaseExists(ledgerUrl);
  await ensureDatabaseExists(consoleUrl);

  const ledgerDb = createDatabase(ledgerUrl, 4);
  try {
    await migrateLedgerDb(ledgerDb, SCHEMA_VERSION);
  } finally {
    await ledgerDb.close();
  }
  const ledgerConn = splitPostgresPassword(ledgerUrl);
  runProcess(
    [
      psqlBin,
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      ledgerConn.safeUrl,
      "-f",
      resolve("infra/postgres/roles.sql"),
    ],
    { env: pgSubprocessEnv(ledgerConn.password), secrets: [ledgerConn.password] },
  );

  const consoleDb = createConsoleDatabase(consoleUrl, 4);
  try {
    await migrateConsoleDb(consoleDb, CONSOLE_SCHEMA_VERSION);
  } finally {
    await consoleDb.close();
  }
  const consoleConn = splitPostgresPassword(consoleUrl);
  runProcess(
    [
      psqlBin,
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      consoleConn.safeUrl,
      "-f",
      resolve("infra/postgres/console-roles.sql"),
    ],
    { env: pgSubprocessEnv(consoleConn.password), secrets: [consoleConn.password] },
  );
}

async function verifyMigrationState(ledgerUrl: string, consoleUrl: string) {
  const ledgerDb = new SQL(ledgerUrl, { max: 4 });
  const consoleDb = new SQL(consoleUrl, { max: 4 });
  try {
    const ledger = createLedgerEngine(ledgerDb);
    const conservation = await ledger.auditConservation();
    const [ledgerStats] = await ledgerDb<
      {
        epoch: string;
        active_plugins: string;
        active_channels: string;
        active_routes: string;
        route_overrides: string;
        api_keys_total: string;
      }[]
    >`
      SELECT
        (SELECT version::text FROM public.config_epoch WHERE id = 1) AS epoch,
        (SELECT count(*)::text FROM public.plugins WHERE builtin = false AND enabled = true) AS active_plugins,
        (SELECT count(*)::text FROM public.channels WHERE state = 'ACTIVE') AS active_channels,
        (SELECT count(*)::text FROM public.routes WHERE enabled = true) AS active_routes,
        (SELECT count(*)::text FROM public.routes WHERE adapter_overrides <> '{}'::jsonb) AS route_overrides,
        (SELECT count(*)::text FROM public.api_keys WHERE enabled = true) AS api_keys_total
    `;
    const [consoleStats] = await consoleDb<
      {
        users: string;
        channels_pending: string;
        models_pending: string;
        routes_pending: string;
        accounts_pending: string;
      }[]
    >`
      SELECT
        (SELECT count(*)::text FROM public.users) AS users,
        (SELECT count(*)::text FROM public.channels WHERE sync_status <> 'SYNCED') AS channels_pending,
        (SELECT count(*)::text FROM public.model_catalog WHERE sync_status <> 'SYNCED') AS models_pending,
        (SELECT count(*)::text FROM public.routes WHERE sync_status <> 'SYNCED') AS routes_pending,
        (SELECT count(*)::text FROM public.billing_accounts WHERE sync_status <> 'SYNCED') AS accounts_pending
    `;
    const pendingTotal =
      Number(consoleStats?.channels_pending ?? "0") +
      Number(consoleStats?.models_pending ?? "0") +
      Number(consoleStats?.routes_pending ?? "0") +
      Number(consoleStats?.accounts_pending ?? "0");
    if (!conservation.ok) {
      throw new Error(`Ledger conservation failed: ${JSON.stringify(conservation)}`);
    }
    if (pendingTotal > 0) {
      throw new Error(`Console has pending sync items: ${JSON.stringify(consoleStats)}`);
    }
    return {
      db_epoch: Number(ledgerStats?.epoch ?? "0"),
      active_custom_plugins: Number(ledgerStats?.active_plugins ?? "0"),
      active_channels: Number(ledgerStats?.active_channels ?? "0"),
      active_routes: Number(ledgerStats?.active_routes ?? "0"),
      non_empty_route_overrides: Number(ledgerStats?.route_overrides ?? "0"),
      enabled_api_keys: Number(ledgerStats?.api_keys_total ?? "0"),
      console_users: Number(consoleStats?.users ?? "0"),
      console_pending_sync: pendingTotal,
      conservation_ok: conservation.ok,
    };
  } finally {
    await Promise.all([ledgerDb.close(), consoleDb.close()]);
  }
}

async function checkLiveServices(expectedEpoch: number) {
  const publicUrl = (process.env.GATEWAY_PUBLIC_URL?.trim() || "http://127.0.0.1:8080").replace(
    /\/+$/,
    "",
  );
  const internalUrl = (process.env.GATEWAY_INTERNAL_URL?.trim() || "http://127.0.0.1:8081").replace(
    /\/+$/,
    "",
  );
  const auditorToken = process.env.GATEWAY_AUDITOR_TOKEN?.trim();

  const deadline = Date.now() + 10_000;
  let ready: { status?: string; epoch?: number } = {};
  let lastReason = "";
  while (true) {
    try {
      const readyRes = await fetch(`${publicUrl}/readyz`);
      if (readyRes.ok) {
        ready = (await readyRes.json()) as { status?: string; epoch?: number };
        if (ready.status === "ready" && (ready.epoch ?? 0) >= expectedEpoch) {
          break;
        }
        lastReason = `status=${ready.status} epoch=${ready.epoch} expected>=${expectedEpoch}`;
      } else {
        lastReason = `HTTP ${readyRes.status}`;
      }
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() >= deadline) {
      throw new Error(`Gateway not converged: ${lastReason}`);
    }
    await Bun.sleep(250);
  }
  let conservationStatus: number | null = null;
  if (auditorToken) {
    const auditRes = await fetch(`${internalUrl}/internal/v1/audit/conservation`, {
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    conservationStatus = auditRes.status;
    if (!auditRes.ok) {
      throw new Error(`Gateway conservation endpoint failed with HTTP ${auditRes.status}`);
    }
    const auditBody = (await auditRes.json()) as { ok?: boolean };
    if (!auditBody.ok) {
      throw new Error(
        `Gateway conservation endpoint reported not ok: ${JSON.stringify(auditBody)}`,
      );
    }
  }
  return {
    gateway_ready: true,
    gateway_epoch: ready.epoch ?? null,
    gateway_conservation_http: conservationStatus,
  };
}

async function main() {
  const startedAt = Date.now();
  const options = parseSyncArgs(process.argv.slice(2));
  if (options.help) {
    console.log(syncUsageText());
    return;
  }

  const sourceUrl = requiredEnv("SOURCE_ONEASTER_DATABASE_URL");
  const ledgerUrl = requiredEnv("MIGRATION_DATABASE_URL");
  const consoleUrl = requiredEnv("MIGRATION_CONSOLE_DATABASE_URL");
  assertDistinctDatabases(sourceUrl, ledgerUrl, consoleUrl);

  const pgToolsDir = process.env.PG_TOOLS_DIRECTORY;
  const psqlBin = resolvePgBin("psql", pgToolsDir);
  const pgDumpBin = resolvePgBin("pg_dump", pgToolsDir);
  const pgRestoreBin = resolvePgBin("pg_restore", pgToolsDir);

  const steps: Record<string, unknown> = {
    source_db: formatDatabaseSummary(sourceUrl),
    ledger_db: formatDatabaseSummary(ledgerUrl),
    console_db: formatDatabaseSummary(consoleUrl),
    dry_run: options.dryRun,
  };

  if (options.pullSsh) {
    assertSafeSourceRestore(sourceUrl, ledgerUrl, consoleUrl);
    const pulled = pullRemoteDump(
      options.pullSsh,
      options.remoteDb,
      options.remotePgDump,
      options.remoteSudoUser,
      options.includeBodies,
      options.dumpFile,
    );
    const tablesRestored = await restoreDumpIntoSource(
      pgRestoreBin,
      sourceUrl,
      pulled.path,
      options.restoreJobs,
    );
    steps.pulled_dump = { host: options.pullSsh, bytes: pulled.bytes, tables: tablesRestored };
  } else if (options.restoreDump) {
    assertSafeSourceRestore(sourceUrl, ledgerUrl, consoleUrl);
    const tablesRestored = await restoreDumpIntoSource(
      pgRestoreBin,
      sourceUrl,
      options.restoreDump,
      options.restoreJobs,
    );
    steps.restored_dump = { path: resolve(options.restoreDump), tables: tablesRestored };
  }

  if (options.backupDir) {
    steps.source_backup = backupSourceDatabase(pgDumpBin, sourceUrl, options.backupDir);
  }

  if (!options.dryRun) {
    if (options.resetTarget) {
      assertSafeTargetReset(sourceUrl, ledgerUrl, consoleUrl, options.confirmReset);
      await recreateDatabase(ledgerUrl);
      await recreateDatabase(consoleUrl);
      steps.target_reset = true;
    }
    if (!options.skipSchema) {
      await applySchemaAndRoles(psqlBin, ledgerUrl, consoleUrl);
      steps.schema_synced = {
        ledger_schema_version: SCHEMA_VERSION,
        console_schema_version: CONSOLE_SCHEMA_VERSION,
      };
    }
  }

  const migrateArgs = ["bun", "--no-env-file", "scripts/oneaster-migration/migrate.ts"];
  if (options.dryRun) migrateArgs.push("--dry-run");
  if (options.allowBalanceDrift) migrateArgs.push("--allow-balance-drift");
  const migrated = runProcess(migrateArgs, { captureStdout: true });
  steps.migration = JSON.parse(migrated.stdout);

  if (!options.dryRun) {
    const verification = await verifyMigrationState(ledgerUrl, consoleUrl);
    steps.verification = verification;
    if (options.checkLive) {
      steps.live_check = await checkLiveServices(verification.db_epoch);
    }
  }

  steps.elapsed_ms = Date.now() - startedAt;
  console.log(JSON.stringify(steps, null, 2));
}

await main();
