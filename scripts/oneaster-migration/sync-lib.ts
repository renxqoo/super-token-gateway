import { existsSync } from "node:fs";
import { join } from "node:path";

export type SyncOneAsterOptions = {
  help: boolean;
  dryRun: boolean;
  pullSsh: string | null;
  remoteDb: string;
  remotePgDump: string;
  remoteSudoUser: string | null;
  includeBodies: boolean;
  dumpFile: string;
  restoreDump: string | null;
  backupDir: string | null;
  resetTarget: boolean;
  confirmReset: string | null;
  skipSchema: boolean;
  allowBalanceDrift: boolean;
  checkLive: boolean;
  restoreJobs: number;
};

const SAFE_PG_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/;
const SAFE_SSH_HOST = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,126}$/;
const SAFE_UNIX_PATH = /^\/[A-Za-z0-9._/@+-]{1,255}$/;
const SAFE_UNIX_USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const PROTECTED_DB_NAMES = new Set(["postgres", "template0", "template1"]);

export function parseSyncArgs(argv: readonly string[]): SyncOneAsterOptions {
  const options: SyncOneAsterOptions = {
    help: false,
    dryRun: false,
    pullSsh: null,
    remoteDb: "oneaster_gateway",
    remotePgDump: "/opt/pgsql-17/bin/pg_dump",
    remoteSudoUser: "postgres",
    includeBodies: false,
    dumpFile: ".local/oneaster_gateway_prod.dump",
    restoreDump: null,
    backupDir: null,
    resetTarget: false,
    confirmReset: null,
    skipSchema: false,
    allowBalanceDrift: false,
    checkLive: false,
    restoreJobs: 4,
  };

  function nextValue(index: number, flag: string): string {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return value;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--pull-ssh") {
      options.pullSsh = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--pull-ssh=")) {
      options.pullSsh = arg.slice("--pull-ssh=".length);
    } else if (arg === "--remote-db") {
      options.remoteDb = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--remote-db=")) {
      options.remoteDb = arg.slice("--remote-db=".length);
    } else if (arg === "--remote-pg-dump") {
      options.remotePgDump = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--remote-pg-dump=")) {
      options.remotePgDump = arg.slice("--remote-pg-dump=".length);
    } else if (arg === "--remote-sudo-user") {
      const value = nextValue(i, arg);
      options.remoteSudoUser = value === "none" ? null : value;
      i++;
    } else if (arg.startsWith("--remote-sudo-user=")) {
      const value = arg.slice("--remote-sudo-user=".length);
      options.remoteSudoUser = value === "none" ? null : value;
    } else if (arg === "--include-bodies") {
      options.includeBodies = true;
    } else if (arg === "--dump-file") {
      options.dumpFile = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--dump-file=")) {
      options.dumpFile = arg.slice("--dump-file=".length);
    } else if (arg === "--restore-dump") {
      options.restoreDump = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--restore-dump=")) {
      options.restoreDump = arg.slice("--restore-dump=".length);
    } else if (arg === "--backup-dir") {
      options.backupDir = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--backup-dir=")) {
      options.backupDir = arg.slice("--backup-dir=".length);
    } else if (arg === "--reset-target") {
      options.resetTarget = true;
    } else if (arg === "--confirm-reset") {
      options.confirmReset = nextValue(i, arg);
      i++;
    } else if (arg.startsWith("--confirm-reset=")) {
      options.confirmReset = arg.slice("--confirm-reset=".length);
    } else if (arg === "--skip-schema") {
      options.skipSchema = true;
    } else if (arg === "--allow-balance-drift") {
      options.allowBalanceDrift = true;
    } else if (arg === "--check-live") {
      options.checkLive = true;
    } else if (arg === "--jobs") {
      const parsed = Number(nextValue(i, arg));
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 16) {
        throw new Error(`Invalid --jobs value: ${argv[i + 1]}`);
      }
      options.restoreJobs = parsed;
      i++;
    } else if (arg.startsWith("--jobs=")) {
      const raw = arg.slice("--jobs=".length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 16) {
        throw new Error(`Invalid --jobs value: ${raw}`);
      }
      options.restoreJobs = parsed;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (options.pullSsh !== null && options.restoreDump !== null) {
    throw new Error("Use either --pull-ssh or --restore-dump, not both");
  }
  if (options.pullSsh !== null && !SAFE_SSH_HOST.test(options.pullSsh)) {
    throw new Error(`Unsafe SSH host: ${options.pullSsh}`);
  }
  if (!SAFE_PG_IDENTIFIER.test(options.remoteDb)) {
    throw new Error(`Unsafe remote database name: ${options.remoteDb}`);
  }
  if (!SAFE_UNIX_PATH.test(options.remotePgDump)) {
    throw new Error(`Unsafe remote pg_dump path: ${options.remotePgDump}`);
  }
  if (options.remoteSudoUser !== null && !SAFE_UNIX_USER.test(options.remoteSudoUser)) {
    throw new Error(`Unsafe remote sudo user: ${options.remoteSudoUser}`);
  }

  return options;
}

export function parsePostgresUrl(rawUrl: string): {
  host: string;
  port: string;
  dbName: string;
  adminUrl: string;
  isLoopback: boolean;
} {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Expected PostgreSQL URL, received protocol ${parsed.protocol}`);
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (!dbName || !SAFE_PG_IDENTIFIER.test(dbName)) {
    throw new Error(`Invalid PostgreSQL database name in URL: ${dbName || "(empty)"}`);
  }
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || "5432";
  const admin = new URL(parsed.toString());
  admin.pathname = "/postgres";
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  return { host, port, dbName, adminUrl: admin.toString(), isLoopback };
}

export function splitPostgresPassword(rawUrl: string): {
  safeUrl: string;
  password: string | null;
} {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Expected PostgreSQL URL, received protocol ${parsed.protocol}`);
  }
  const password = parsed.password ? decodeURIComponent(parsed.password) : null;
  parsed.password = "";
  return { safeUrl: parsed.toString(), password };
}

export function redactSecrets(
  text: string,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  let out = text.replace(/(postgres(?:ql)?:\/\/[^:\s/@]+):[^@\s/]+@/gi, "$1:[REDACTED]@");
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export function formatDatabaseSummary(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const auth = parsed.username ? `${parsed.username}@` : "";
  const port = parsed.port ? `:${parsed.port}` : "";
  return `${parsed.protocol}//${auth}${parsed.hostname}${port}${parsed.pathname}`;
}

export function assertDistinctDatabases(
  sourceUrl: string,
  ledgerUrl: string,
  consoleUrl: string,
): void {
  const src = parsePostgresUrl(sourceUrl);
  const ledger = parsePostgresUrl(ledgerUrl);
  const consoleDb = parsePostgresUrl(consoleUrl);
  const key = (d: ReturnType<typeof parsePostgresUrl>) => `${d.host}:${d.port}/${d.dbName}`;
  if (key(ledger) === key(consoleDb)) {
    throw new Error("MIGRATION_DATABASE_URL and MIGRATION_CONSOLE_DATABASE_URL must be distinct");
  }
  if (key(src) === key(ledger) || key(src) === key(consoleDb)) {
    throw new Error("SOURCE_ONEASTER_DATABASE_URL cannot match a target STG database");
  }
}

export function assertSafeSourceRestore(
  sourceUrl: string,
  ledgerUrl: string,
  consoleUrl: string,
): ReturnType<typeof parsePostgresUrl> {
  assertDistinctDatabases(sourceUrl, ledgerUrl, consoleUrl);
  const src = parsePostgresUrl(sourceUrl);
  if (PROTECTED_DB_NAMES.has(src.dbName)) {
    throw new Error(`Refusing to restore into protected database ${src.dbName}`);
  }
  if (!src.isLoopback) {
    throw new Error(
      `Refusing to drop/restore non-loopback source database ${src.host}/${src.dbName}`,
    );
  }
  return src;
}

export function assertSafeTargetReset(
  sourceUrl: string,
  ledgerUrl: string,
  consoleUrl: string,
  confirmReset: string | null,
): {
  ledger: ReturnType<typeof parsePostgresUrl>;
  consoleDb: ReturnType<typeof parsePostgresUrl>;
} {
  assertDistinctDatabases(sourceUrl, ledgerUrl, consoleUrl);
  const ledger = parsePostgresUrl(ledgerUrl);
  const consoleDb = parsePostgresUrl(consoleUrl);
  if (PROTECTED_DB_NAMES.has(ledger.dbName) || PROTECTED_DB_NAMES.has(consoleDb.dbName)) {
    throw new Error("Refusing to reset protected PostgreSQL system database");
  }
  const expectedToken = `${ledger.dbName},${consoleDb.dbName}`;
  if (confirmReset !== null && confirmReset !== expectedToken) {
    throw new Error(`--confirm-reset mismatch: expected ${expectedToken}, got ${confirmReset}`);
  }
  if ((!ledger.isLoopback || !consoleDb.isLoopback) && confirmReset !== expectedToken) {
    throw new Error(
      `Resetting non-loopback target databases requires --confirm-reset=${expectedToken}`,
    );
  }
  return { ledger, consoleDb };
}

const REMOTE_PULL_EXCLUDED_DATA_TABLES = [
  "public.oneaster_team_text_bodies",
  "public.system_tasks",
] as const;

export function buildRemoteDumpCommand(
  remoteDb: string,
  remotePgDump: string,
  remoteSudoUser: string | null,
  includeBodies = false,
): string {
  if (!SAFE_PG_IDENTIFIER.test(remoteDb)) {
    throw new Error(`Unsafe remote database name: ${remoteDb}`);
  }
  if (!SAFE_UNIX_PATH.test(remotePgDump)) {
    throw new Error(`Unsafe remote pg_dump path: ${remotePgDump}`);
  }
  const exclusions = includeBodies
    ? ""
    : REMOTE_PULL_EXCLUDED_DATA_TABLES.map((t) => ` --exclude-table-data=${t}`).join("");
  const dumpCmd = `${remotePgDump} -Fc -Z 6 --no-owner --no-acl${exclusions} ${remoteDb}`;
  if (!remoteSudoUser) return dumpCmd;
  if (!SAFE_UNIX_USER.test(remoteSudoUser)) {
    throw new Error(`Unsafe remote sudo user: ${remoteSudoUser}`);
  }
  return `sudo -u ${remoteSudoUser} ${dumpCmd}`;
}

export function resolvePgBin(
  tool: "psql" | "pg_dump" | "pg_restore",
  pgToolsDirectory?: string,
): string {
  const candidates = [
    pgToolsDirectory?.trim(),
    "/opt/homebrew/opt/postgresql@17/bin",
    "/opt/pgsql-17/bin",
    "/usr/lib/postgresql/17/bin",
  ].filter((dir): dir is string => Boolean(dir));
  for (const dir of candidates) {
    const candidate = join(dir, tool);
    if (existsSync(candidate)) return candidate;
  }
  return tool;
}

export function syncUsageText(): string {
  return [
    "Usage: bun --env-file=<env> scripts/oneaster-migration/sync.ts [options]",
    "",
    "Workflows:",
    "  1) Local mirror full refresh from remote SSH host:",
    "     bun --env-file=.env.prod scripts/oneaster-migration/sync.ts --pull-ssh <ssh-host> --reset-target",
    "",
    "  2) Local/staging incremental sync (keeps live wallets intact):",
    "     bun --env-file=.env.prod scripts/oneaster-migration/sync.ts --pull-ssh <ssh-host> --allow-balance-drift",
    "",
    "  3) Production cutover dry-run (0 writes):",
    "     bun --env-file=.env.production scripts/oneaster-migration/sync.ts --dry-run",
    "",
    "  4) Production final cutover (local source DB + pre-cutover backup + verify):",
    "     bun --env-file=.env.production scripts/oneaster-migration/sync.ts --backup-dir /var/backups/oneaster-cutover",
    "",
    "Options:",
    "  --dry-run                       Preflight and print migration counts without writing target DBs",
    "  --pull-ssh <host>               Pull read-only pg_dump from remote SSH host and restore SOURCE_ONEASTER_DATABASE_URL",
    "  --remote-db <name>              Remote PostgreSQL database name (default: oneaster_gateway)",
    "  --remote-pg-dump <path>         Remote pg_dump absolute path (default: /opt/pgsql-17/bin/pg_dump)",
    "  --remote-sudo-user <user|none>  Remote sudo user for pg_dump (default: postgres; pass none to skip sudo)",
    "  --include-bodies                Include raw prompt/response body tables (oneaster_team_text_bodies, system_tasks) in --pull-ssh",
    "  --dump-file <path>              Local dump path for --pull-ssh (default: .local/oneaster_gateway_prod.dump)",
    "  --restore-dump <path>           Restore an existing local .dump file into SOURCE_ONEASTER_DATABASE_URL",
    "  --backup-dir <dir>              Save timestamped pg_dump backup of SOURCE_ONEASTER_DATABASE_URL before migrating",
    "  --reset-target                  Drop & recreate target STG ledger and console DBs before migrating",
    "  --confirm-reset <a,b>           Required for non-loopback --reset-target (<ledger_db>,<console_db>)",
    "  --skip-schema                   Skip schema migration and roles.sql grants",
    "  --allow-balance-drift           Allow re-sync when source opening balances moved since initial seed",
    "  --check-live                    Also verify running Gateway /readyz and /internal/v1/audit/conservation",
    "  --jobs <1..16>                  Parallel pg_restore jobs (default: 4)",
    "  --help                          Show this help message",
  ].join("\n");
}
