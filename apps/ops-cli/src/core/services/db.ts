import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { encodePgUrl } from "../config/compiler.ts";
import type { StgConfig } from "../config/schema.ts";
import { saveSecrets, type StgSecrets } from "../config/secrets.ts";
import { internalError, policyError, validationError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import { commandExists } from "../host/probe.ts";
import { assertSafeArchiveEntryPath, sha256File } from "../release/signing.ts";
import type { StgPaths } from "../state/store.ts";

export const backupIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, "Invalid backup ID format")
  .refine((id) => !id.includes(".."), "Backup ID cannot contain '..'");

const backupManifestSchema = z.strictObject({
  id: backupIdSchema,
  createdAt: z.string().min(1),
  reason: z.string(),
  gatewaySchema: z.number().int().nonnegative().nullable(),
  consoleSchema: z.number().int().nonnegative().nullable(),
  files: z.array(
    z.strictObject({
      name: z.enum(["ledger.dump", "console.dump"]),
      database: z.string().regex(/^[A-Za-z0-9_]+$/),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      bytes: z.number().int().positive(),
    }),
  ),
});

export type BackupManifest = z.output<typeof backupManifestSchema>;

export function adminPgUrl(config: StgConfig, secrets: StgSecrets, database = "postgres"): string {
  return encodePgUrl({
    user: config.postgres.admin_user,
    ...(secrets.postgres_admin_password ? { password: secrets.postgres_admin_password } : {}),
    host: config.postgres.host,
    port: config.postgres.port,
    database,
    sslmode: config.postgres.sslmode,
    ...(config.postgres.ca_cert ? { caCert: config.postgres.ca_cert } : {}),
  });
}

export function adminPgConnection(
  config: StgConfig,
  secrets: StgSecrets,
  database = "postgres",
): { url: string; env: Record<string, string> } {
  const url = encodePgUrl({
    user: config.postgres.admin_user,
    host: config.postgres.host,
    port: config.postgres.port,
    database,
    sslmode: config.postgres.sslmode,
    ...(config.postgres.ca_cert ? { caCert: config.postgres.ca_cert } : {}),
  });
  const env: Record<string, string> = {};
  if (secrets.postgres_admin_password) {
    env.PGPASSWORD = secrets.postgres_admin_password;
  }
  return { url, env };
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlIdent(ident: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(ident)) {
    throw validationError("invalid_sql_identifier", `Unsafe SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

export function buildRoleLoginSql(
  login: string,
  password: string,
  role: string,
  rotateExisting = false,
): string {
  if (password.includes("\0")) {
    throw validationError("invalid_password", `Password for ${login} cannot contain NUL bytes`);
  }
  const safeLoginIdent = sqlIdent(login);
  const safeRoleIdent = sqlIdent(role);
  const encodedPassword = Buffer.from(password, "utf8").toString("base64");
  return [
    "DO $stg_role_cfg$",
    "DECLARE",
    `  v_login text := ${sqlLiteral(login)};`,
    `  v_password text := convert_from(decode(${sqlLiteral(encodedPassword)}, 'base64'), 'UTF8');`,
    "BEGIN",
    "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_login) THEN",
    "    EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', v_login, v_password);",
    ...(rotateExisting
      ? [
          "  ELSE",
          "    EXECUTE format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', v_login, v_password);",
        ]
      : []),
    "  END IF;",
    "END",
    "$stg_role_cfg$;",
    `GRANT ${safeRoleIdent} TO ${safeLoginIdent};`,
    "",
  ].join("\n");
}

export function validateBackupId(backupId: string): string {
  if (!backupIdSchema.safeParse(backupId).success) {
    throw validationError(
      "invalid_backup_id",
      `Unsafe or invalid backup ID: "${backupId}"`,
      undefined,
      "backupId",
    );
  }
  return backupId;
}

function validateBackupFilename(name: string, backupDir: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || name.includes("..")) {
    throw policyError("unsafe_backup_entry", `Unsafe backup file name in manifest: "${name}"`);
  }
  return assertSafeArchiveEntryPath(name, backupDir);
}

export async function installLocalPostgresIfNeeded(
  host: HostExecutor,
  config: StgConfig,
  secrets?: StgSecrets,
  etcDir?: string,
): Promise<{ installed: boolean; detail: string; secrets: StgSecrets | undefined }> {
  if (config.postgres.mode !== "local") {
    return { installed: false, detail: "external postgres", secrets };
  }
  let installed = false;
  if (!(await commandExists(host, "psql"))) {
    if (await commandExists(host, "apt-get")) {
      const res = await host.exec("sh", [
        "-c",
        "DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq postgresql-17 || apt-get install -y -qq postgresql",
      ]);
      if (res.exitCode !== 0) {
        throw internalError(
          "postgres_install_failed",
          `Failed to install PostgreSQL: ${res.stderr.trim()}`,
        );
      }
      await host.exec("systemctl", ["enable", "--now", "postgresql"]);
      installed = true;
    } else {
      throw internalError(
        "postgres_install_unsupported",
        "Automatic local PostgreSQL installation requires apt-get; install PostgreSQL 17 manually or use postgres.mode=external",
      );
    }
  }
  let effectiveSecrets = secrets;
  if (installed && secrets && !secrets.postgres_admin_password) {
    const generatedAdminPass = randomBytes(24).toString("base64url");
    const encoded = Buffer.from(generatedAdminPass, "utf8").toString("base64");
    const alterSql = [
      "DO $stg_admin_pw$",
      "DECLARE",
      `  v_user text := ${sqlLiteral(config.postgres.admin_user)};`,
      `  v_pw text := convert_from(decode(${sqlLiteral(encoded)}, 'base64'), 'UTF8');`,
      "BEGIN",
      "  EXECUTE format('ALTER ROLE %I WITH PASSWORD %L', v_user, v_pw);",
      "END",
      "$stg_admin_pw$;",
      "",
    ].join("\n");
    const bootstrapRes = await host.exec(
      "su",
      ["-", "postgres", "-c", "psql -v ON_ERROR_STOP=1 -f -"],
      { stdin: alterSql },
    );
    if (bootstrapRes.exitCode === 0) {
      effectiveSecrets = { ...secrets, postgres_admin_password: generatedAdminPass };
      if (etcDir) {
        await saveSecrets(etcDir, effectiveSecrets);
      }
    }
  }
  return {
    installed,
    detail: installed ? "installed via apt-get" : "local postgres already installed",
    secrets: effectiveSecrets,
  };
}

export async function installLocalRedisIfNeeded(
  host: HostExecutor,
  config: StgConfig,
): Promise<{ installed: boolean; detail: string }> {
  if (config.redis.mode !== "local")
    return { installed: false, detail: `redis mode ${config.redis.mode}` };
  if (await commandExists(host, "redis-server")) {
    return { installed: false, detail: "local redis already installed" };
  }
  if (await commandExists(host, "apt-get")) {
    const res = await host.exec("sh", [
      "-c",
      "DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq redis-server",
    ]);
    if (res.exitCode !== 0) {
      throw internalError("redis_install_failed", `Failed to install Redis: ${res.stderr.trim()}`);
    }
    await host.exec("systemctl", ["enable", "--now", "redis-server"]);
    return { installed: true, detail: "installed via apt-get" };
  }
  throw internalError(
    "redis_install_unsupported",
    "Automatic local Redis installation requires apt-get; install Redis 7.4 manually or use redis.mode=external",
  );
}

export async function ensureDatabasesExist(
  host: HostExecutor,
  config: StgConfig,
  secrets: StgSecrets,
): Promise<{ created: string[] }> {
  const created: string[] = [];
  const dbs: string[] = [];
  if (config.gateway.enabled || config.worker.enabled) dbs.push(config.postgres.ledger_db);
  if (config.console.enabled) dbs.push(config.postgres.console_db);
  const conn = adminPgConnection(config, secrets, "postgres");

  for (const dbName of dbs) {
    const check = await host.exec(
      "psql",
      [conn.url, "-tAc", `SELECT 1 FROM pg_database WHERE datname = ${sqlLiteral(dbName)}`],
      { env: conn.env },
    );
    if (check.exitCode === 0 && check.stdout.trim() === "1") continue;
    const createRes = await host.exec(
      "psql",
      [conn.url, "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${sqlIdent(dbName)}`],
      { env: conn.env },
    );
    if (createRes.exitCode !== 0) {
      throw internalError(
        "db_create_failed",
        `Failed to create database ${dbName}: ${createRes.stderr.trim()}`,
      );
    }
    created.push(dbName);
  }
  return { created };
}

export async function runDatabaseMigrations(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig;
  secrets: StgSecrets;
  gatewayReleaseDir?: string;
  consoleReleaseDir?: string;
  runGateway?: boolean;
  runConsole?: boolean;
}): Promise<{ gatewayMigrated: boolean; consoleMigrated: boolean }> {
  let gatewayMigrated = false;
  let consoleMigrated = false;

  const shouldRunGateway = params.runGateway ?? params.config.gateway.enabled;
  const shouldRunConsole = params.runConsole ?? params.config.console.enabled;

  if (shouldRunGateway) {
    const gwDir = params.gatewayReleaseDir ?? join(params.paths.optDir, "active", "gateway");
    const gwBin = join(gwDir, "bin", "stg-gateway");
    if (!(await params.host.exists(gwBin))) {
      throw policyError(
        "gateway_binary_missing",
        `Gateway migration binary not found at ${gwBin}`,
        "Run ledger migrations on a node with Gateway staged",
      );
    }
    const ledgerUrl = adminPgUrl(params.config, params.secrets, params.config.postgres.ledger_db);
    const res = await params.host.exec(gwBin, ["migrate"], {
      env: {
        DATABASE_URL: ledgerUrl,
        STG_LEDGER_MIGRATIONS_DIR: join(gwDir, "migrations"),
      },
      timeoutMs: 900_000,
    });
    if (res.exitCode !== 0) {
      throw internalError(
        "gateway_migrate_failed",
        `Gateway migration failed: ${res.stderr.trim() || res.stdout.trim()}`,
      );
    }
    gatewayMigrated = true;
  }

  if (shouldRunConsole) {
    const conDir = params.consoleReleaseDir ?? join(params.paths.optDir, "active", "console-api");
    const conBin = join(conDir, "bin", "stg-console-api");
    if (!(await params.host.exists(conBin))) {
      throw policyError(
        "console_binary_missing",
        `Console migration binary not found at ${conBin}`,
        "Run Console migrations on a node with Console API staged",
      );
    }
    const consoleUrl = adminPgUrl(params.config, params.secrets, params.config.postgres.console_db);
    const res = await params.host.exec(conBin, ["migrate"], {
      env: {
        CONSOLE_MIGRATION_DATABASE_URL: consoleUrl,
        STG_CONSOLE_MIGRATIONS_DIR: join(conDir, "console-migrations"),
      },
      timeoutMs: 900_000,
    });
    if (res.exitCode !== 0) {
      throw internalError(
        "console_migrate_failed",
        `Console migration failed: ${res.stderr.trim() || res.stdout.trim()}`,
      );
    }
    consoleMigrated = true;
  }

  return { gatewayMigrated, consoleMigrated };
}

export async function applyDatabaseRolesAndLogins(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig;
  secrets: StgSecrets;
  gatewayReleaseDir?: string;
  consoleReleaseDir?: string;
  runGateway?: boolean;
  runConsole?: boolean;
  rotateExisting?: boolean;
}): Promise<void> {
  const shouldRunGateway = params.runGateway ?? params.config.gateway.enabled;
  const shouldRunConsole = params.runConsole ?? params.config.console.enabled;

  if (shouldRunGateway) {
    const gwDir = params.gatewayReleaseDir ?? join(params.paths.optDir, "active", "gateway");
    const rolesSql = join(gwDir, "roles.sql");
    const conn = adminPgConnection(params.config, params.secrets, params.config.postgres.ledger_db);
    const apply = await params.host.exec(
      "psql",
      [conn.url, "-v", "ON_ERROR_STOP=1", "-f", rolesSql],
      { env: conn.env },
    );
    if (apply.exitCode !== 0) {
      throw internalError(
        "ledger_roles_failed",
        `Failed to apply roles.sql: ${apply.stderr.trim()}`,
      );
    }
    const loginBindings: Array<[string, string, string]> = [
      ["stg_gateway_login", params.secrets.postgres_gateway_password, "stg_data"],
      ["stg_control_login", params.secrets.postgres_control_password, "stg_control"],
      ["stg_worker_login", params.secrets.postgres_worker_password, "stg_worker"],
      ["stg_audit_login", params.secrets.postgres_audit_password, "stg_audit"],
    ];
    for (const [login, password, role] of loginBindings) {
      const sql = buildRoleLoginSql(login, password, role, params.rotateExisting);
      const res = await params.host.exec("psql", [conn.url, "-v", "ON_ERROR_STOP=1", "-f", "-"], {
        env: conn.env,
        stdin: sql,
      });
      if (res.exitCode !== 0) {
        throw internalError(
          "ledger_login_failed",
          `Failed to configure ${login}: ${res.stderr.trim()}`,
        );
      }
    }
  }

  if (shouldRunConsole) {
    const conDir = params.consoleReleaseDir ?? join(params.paths.optDir, "active", "console-api");
    const rolesSql = join(conDir, "console-roles.sql");
    const conn = adminPgConnection(
      params.config,
      params.secrets,
      params.config.postgres.console_db,
    );
    const apply = await params.host.exec(
      "psql",
      [conn.url, "-v", "ON_ERROR_STOP=1", "-f", rolesSql],
      { env: conn.env },
    );
    if (apply.exitCode !== 0) {
      throw internalError(
        "console_roles_failed",
        `Failed to apply console-roles.sql: ${apply.stderr.trim()}`,
      );
    }
    const loginSql = buildRoleLoginSql(
      "stg_console_login",
      params.secrets.postgres_console_password,
      "stg_console",
      params.rotateExisting,
    );
    const res = await params.host.exec("psql", [conn.url, "-v", "ON_ERROR_STOP=1", "-f", "-"], {
      env: conn.env,
      stdin: loginSql,
    });
    if (res.exitCode !== 0) {
      throw internalError(
        "console_login_failed",
        `Failed to configure stg_console_login: ${res.stderr.trim()}`,
      );
    }
  }
}

export async function queryLiveSchemaVersions(
  host: HostExecutor,
  config: StgConfig,
  secrets: StgSecrets,
  options?: { allowUninitialized?: boolean },
): Promise<{ gatewaySchema: number | null; consoleSchema: number | null }> {
  let gatewaySchema: number | null = null;
  let consoleSchema: number | null = null;
  if (!(await commandExists(host, "psql"))) {
    throw internalError(
      "psql_missing",
      "psql CLI tool is required to verify live PostgreSQL schema versions",
    );
  }
  if (config.gateway.enabled || config.worker.enabled) {
    const conn = adminPgConnection(config, secrets, config.postgres.ledger_db);
    const res = await host.exec(
      "psql",
      [conn.url, "-tAc", "SELECT COALESCE(MAX(version), 0) FROM public.schema_migrations"],
      { env: conn.env },
    );
    if (res.exitCode !== 0) {
      if (options?.allowUninitialized && /does not exist/i.test(res.stderr)) {
        gatewaySchema = 0;
      } else {
        throw internalError(
          "ledger_schema_query_failed",
          `Failed to query live ledger schema version from ${config.postgres.ledger_db}: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
        );
      }
    } else {
      const parsed = Number(res.stdout.trim());
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw internalError(
          "ledger_schema_invalid",
          `Unexpected ledger schema version returned by psql: "${res.stdout.trim()}"`,
        );
      }
      gatewaySchema = parsed;
    }
  }
  if (config.console.enabled) {
    const conn = adminPgConnection(config, secrets, config.postgres.console_db);
    const res = await host.exec(
      "psql",
      [conn.url, "-tAc", "SELECT COALESCE(MAX(version), 0) FROM public.console_schema_migrations"],
      { env: conn.env },
    );
    if (res.exitCode !== 0) {
      if (options?.allowUninitialized && /does not exist/i.test(res.stderr)) {
        consoleSchema = 0;
      } else {
        throw internalError(
          "console_schema_query_failed",
          `Failed to query live Console schema version from ${config.postgres.console_db}: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
        );
      }
    } else {
      const parsed = Number(res.stdout.trim());
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw internalError(
          "console_schema_invalid",
          `Unexpected Console schema version returned by psql: "${res.stdout.trim()}"`,
        );
      }
      consoleSchema = parsed;
    }
  }
  return { gatewaySchema, consoleSchema };
}

export function backupsRootDir(paths: StgPaths): string {
  return join(paths.optDir, "shared", "backups");
}

export async function createDatabaseBackup(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig;
  secrets: StgSecrets;
  reason: string;
}): Promise<BackupManifest> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const id = `backup-${stamp}-${randomBytes(6).toString("hex")}`;
  const backupDir = join(backupsRootDir(params.paths), id);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const schemas = await queryLiveSchemaVersions(params.host, params.config, params.secrets);
  const files: BackupManifest["files"] = [];

  if (params.config.gateway.enabled || params.config.worker.enabled) {
    const file = join(backupDir, "ledger.dump");
    const conn = adminPgConnection(params.config, params.secrets, params.config.postgres.ledger_db);
    const dump = await params.host.exec("pg_dump", ["--format=custom", "--file", file, conn.url], {
      env: conn.env,
      timeoutMs: 600_000,
    });
    if (dump.exitCode !== 0) {
      throw internalError("backup_failed", `pg_dump failed for ledger DB: ${dump.stderr.trim()}`);
    }
    const statInfo = await sha256File(file);
    files.push({
      name: "ledger.dump",
      database: params.config.postgres.ledger_db,
      sha256: statInfo.sha256,
      bytes: statInfo.bytes,
    });
  }

  if (params.config.console.enabled) {
    const file = join(backupDir, "console.dump");
    const conn = adminPgConnection(
      params.config,
      params.secrets,
      params.config.postgres.console_db,
    );
    const dump = await params.host.exec("pg_dump", ["--format=custom", "--file", file, conn.url], {
      env: conn.env,
      timeoutMs: 600_000,
    });
    if (dump.exitCode !== 0) {
      throw internalError("backup_failed", `pg_dump failed for console DB: ${dump.stderr.trim()}`);
    }
    const statInfo = await sha256File(file);
    files.push({
      name: "console.dump",
      database: params.config.postgres.console_db,
      sha256: statInfo.sha256,
      bytes: statInfo.bytes,
    });
  }

  const manifest: BackupManifest = {
    id,
    createdAt: new Date().toISOString(),
    reason: params.reason,
    gatewaySchema: schemas.gatewaySchema,
    consoleSchema: schemas.consoleSchema,
    files,
  };
  await params.host.writeFileAtomic(
    join(backupDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    0o600,
  );
  return manifest;
}

export async function listDatabaseBackups(paths: StgPaths): Promise<BackupManifest[]> {
  const root = backupsRootDir(paths);
  if (!existsSync(root)) return [];
  const entries = await readdir(root, { withFileTypes: true });
  const list: BackupManifest[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(root, entry.name, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const manifest = backupManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
      if (manifest.id === entry.name) list.push(manifest);
    } catch {
      continue;
    }
  }
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function verifyDatabaseBackup(
  paths: StgPaths,
  backupId: string,
  config?: StgConfig,
): Promise<{ valid: boolean; manifest: BackupManifest; errors: string[] }> {
  const safeId = validateBackupId(backupId);
  const dir = join(backupsRootDir(paths), safeId);
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw validationError(
      "backup_not_found",
      `Backup "${safeId}" not found under ${backupsRootDir(paths)}`,
    );
  }
  let manifest: BackupManifest;
  try {
    manifest = backupManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
  } catch (error) {
    throw internalError("backup_corrupted", `Invalid backup manifest for ${safeId}`, error);
  }
  const errors: string[] = [];
  if (manifest.id !== safeId) errors.push("Backup ID mismatch");
  if (manifest.files.length === 0) errors.push("Backup is empty");
  if (new Set(manifest.files.map((f) => f.database)).size !== manifest.files.length)
    errors.push("Duplicate database");
  for (const [name, schema, enabled, database] of [
    [
      "ledger.dump",
      manifest.gatewaySchema,
      config && (config.gateway.enabled || config.worker.enabled),
      config?.postgres.ledger_db,
    ],
    ["console.dump", manifest.consoleSchema, config?.console.enabled, config?.postgres.console_db],
  ] as const) {
    const files = manifest.files.filter((f) => f.name === name);
    if (files.length !== (schema === null ? 0 : 1))
      errors.push(`Unexpected file count for ${name}`);
    if (
      enabled !== undefined &&
      (enabled !== (schema !== null) || (enabled && files[0]?.database !== database))
    ) {
      errors.push(`Backup target for ${name} does not match the deployment`);
    }
  }
  for (const item of manifest.files) {
    const filePath = validateBackupFilename(item.name, dir);
    if (!existsSync(filePath)) {
      errors.push(`Missing backup file ${item.name}`);
      continue;
    }
    const actual = await sha256File(filePath);
    if (actual.sha256 !== item.sha256 || actual.bytes !== item.bytes) {
      errors.push(`Checksum or size mismatch for ${item.name}`);
    }
  }
  return { valid: errors.length === 0, manifest, errors };
}

export async function restoreDatabaseBackup(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig;
  secrets: StgSecrets;
  manifest: BackupManifest;
}): Promise<{ restoredDatabases: string[] }> {
  const dir = join(backupsRootDir(params.paths), validateBackupId(params.manifest.id));
  const staging = await mkdtemp(join(dir, ".restore-"));
  const restoredDatabases: string[] = [];
  try {
    for (const item of params.manifest.files) {
      const filePath = validateBackupFilename(item.name, dir);
      const exportSql = await params.host.exec(
        "pg_restore",
        [
          "--schema=public",
          "--strict-names",
          "--file",
          join(staging, item.name + ".sql"),
          filePath,
        ],
        { timeoutMs: 900_000 },
      );
      if (exportSql.exitCode !== 0)
        throw internalError(
          "backup_restore_failed",
          `pg_restore failed for ${item.name}: ${exportSql.stderr.trim()}`,
        );
    }
    for (const item of params.manifest.files) {
      const ledger = item.name === "ledger.dump";
      const database = ledger
        ? params.config.postgres.ledger_db
        : params.config.postgres.console_db;
      const conn = adminPgConnection(params.config, params.secrets, database);
      const migrationTable = ledger ? "schema_migrations" : "console_schema_migrations";
      const expected = ledger ? params.manifest.gatewaySchema : params.manifest.consoleSchema;
      const restore = await params.host.exec(
        "psql",
        [
          "-X",
          "--quiet",
          "--single-transaction",
          "--set",
          "ON_ERROR_STOP=1",
          "--dbname",
          conn.url,
          "--command",
          `SET client_min_messages=warning;
          LOCK TABLE public.${migrationTable} IN ACCESS EXCLUSIVE MODE;
          DO $guard$ BEGIN
            IF EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_')
              OR EXISTS (SELECT FROM pg_extension WHERE extnamespace = 'public'::regnamespace) THEN
              RAISE EXCEPTION 'STG restore requires a dedicated database with only the public application schema and no extensions in public';
            END IF;
          END $guard$;
          DROP SCHEMA public CASCADE;
          CREATE SCHEMA public AUTHORIZATION pg_database_owner;`,
          "--file",
          join(staging, item.name + ".sql"),
          "--command",
          `DO $check$ BEGIN IF (SELECT MAX(version) FROM public.${migrationTable}) IS DISTINCT FROM ${expected} THEN RAISE EXCEPTION 'Restored schema version mismatch'; END IF; END $check$;`,
        ],
        { env: conn.env, timeoutMs: 900_000 },
      );
      if (restore.exitCode !== 0)
        throw internalError(
          "backup_restore_failed",
          `Transactional restore failed for ${database}: ${restore.stderr.trim()}`,
        );
      restoredDatabases.push(database);
    }
    return { restoredDatabases };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function runMonthlyLedgerArchive(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig;
  secrets: StgSecrets;
  action: "export" | "verify";
  month?: string;
  targetPath: string;
}): Promise<Record<string, unknown>> {
  const gwBin = join(params.paths.optDir, "active", "gateway", "bin", "stg-gateway");
  const args =
    params.action === "export"
      ? ["archive", "export", params.month ?? "", params.targetPath]
      : ["archive", "verify", params.targetPath];
  const auditUrl = encodePgUrl({
    user: "stg_audit_login",
    password: params.secrets.postgres_audit_password,
    host: params.config.postgres.host,
    port: params.config.postgres.port,
    database: params.config.postgres.ledger_db,
    sslmode: params.config.postgres.sslmode,
    ...(params.config.postgres.ca_cert ? { caCert: params.config.postgres.ca_cert } : {}),
  });
  const res = await params.host.exec(gwBin, args, {
    env: {
      NODE_ENV: params.config.profile === "production" ? "production" : "development",
      ...(params.action === "export" ? { DATABASE_URL: auditUrl } : {}),
    },
    timeoutMs: 600_000,
  });
  if (res.exitCode !== 0) {
    throw internalError(
      "archive_failed",
      `Ledger archive ${params.action} failed: ${res.stderr.trim()}`,
    );
  }
  return JSON.parse(res.stdout.trim()) as Record<string, unknown>;
}
