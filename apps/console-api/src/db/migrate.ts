import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { SQL } from "bun";
import manifest from "./migrations/manifest.json";

export const CONSOLE_SCHEMA_VERSION = manifest.migrations.at(-1)!.version;
const CONSOLE_MIGRATE_LOCK_KEY = 72194031;
const LEGACY_PLAYGROUND_LEASE_VERSION = 2026120303;
const PLAYGROUND_LEASE_VERSION = 2026120402;

const databases = new WeakMap<SQL, string>();

export function createConsoleDatabase(url: string, maxConnections = 16): SQL {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!name) throw new Error("An explicit PostgreSQL database name is required");
  const db = new SQL(url, {
    max: maxConnections,
    idleTimeout: 30,
    maxLifetime: 1800,
    connectionTimeout: 5,
    connection: {
      statement_timeout: 10_000,
      lock_timeout: 5_000,
      application_name: "super-token-gateway-console",
    },
  });
  databases.set(db, name);
  return db;
}

async function readMigrationSql(relativePath: string): Promise<string> {
  const normalized = relativePath.replace(/^\.\/migrations\//, "");
  const envDir = process.env.STG_CONSOLE_MIGRATIONS_DIR;
  if (envDir) {
    const candidate = resolve(envDir, normalized);
    if (existsSync(candidate)) return Bun.file(candidate).text();
  }
  const path = import.meta.path.endsWith(".ts")
    ? relativePath
    : relativePath.replace("./migrations/", "./console-migrations/");
  const urlCandidate = new URL(path, import.meta.url);
  if (existsSync(urlCandidate)) return Bun.file(urlCandidate).text();
  const execDir = dirname(process.execPath);
  for (const candidate of [
    resolve(execDir, "../console-migrations", normalized),
    resolve(execDir, "console-migrations", normalized),
    resolve(execDir, "../migrations", normalized),
  ]) {
    if (existsSync(candidate)) return Bun.file(candidate).text();
  }
  return Bun.file(urlCandidate).text();
}

type AppliedRow = { version: number; checksum: string };

function validateAppliedHistory(rows: AppliedRow[]): number {
  if (!rows.length || rows.length > manifest.migrations.length) {
    throw new Error("Incompatible console database schema migration history");
  }
  for (let i = 0; i < rows.length; i++) {
    const expected = manifest.migrations[i]!;
    const actual = rows[i]!;
    if (
      Number(actual.version) !== expected.version ||
      String(actual.checksum) !== expected.checksum
    ) {
      throw new Error(
        `Console migration checksum mismatch for version ${actual.version} (expected ${expected.version})`,
      );
    }
  }
  return rows.length;
}

export async function migrateConsoleDb(
  db: SQL,
  throughVersion = CONSOLE_SCHEMA_VERSION,
): Promise<number> {
  const target = manifest.migrations.findIndex((entry) => entry.version === throughVersion) + 1;
  if (!target) throw new Error("Unknown Console migration version");
  const prepared: { version: number; sqlText: string; checksum: string }[] = [];
  for (const mig of manifest.migrations.slice(0, target)) {
    const sqlText = await readMigrationSql(mig.path);
    const checksum = new Bun.CryptoHasher("sha256").update(sqlText).digest("hex");
    if (checksum !== mig.checksum) {
      throw new Error(`Console migration file checksum mismatch: ${mig.path}`);
    }
    prepared.push({ version: mig.version, sqlText, checksum });
  }
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${CONSOLE_MIGRATE_LOCK_KEY})`;
    const expectedDbName = databases.get(db);
    if (expectedDbName) {
      const identity = (await tx`SELECT current_database() AS name`)[0]?.name;
      if (identity !== expectedDbName) {
        throw new Error("Console migration target database identity mismatch");
      }
    }
    const existing = await tx`SELECT to_regclass('public.console_schema_migrations') AS relation`;
    let appliedCount = 0;
    let appliedLeaseVersion: number | undefined;
    if (existing[0]?.relation) {
      await tx`LOCK TABLE public.console_schema_migrations IN ACCESS EXCLUSIVE MODE`;
      const rows = await tx<AppliedRow[]>`
        SELECT version::int AS version, checksum
        FROM public.console_schema_migrations
        ORDER BY version ASC
      `;
      const last = rows.at(-1);
      const leaseMigration = prepared.find(
        (migration) => migration.version === PLAYGROUND_LEASE_VERSION,
      );
      if (
        last?.version === LEGACY_PLAYGROUND_LEASE_VERSION &&
        leaseMigration &&
        last.checksum === leaseMigration.checksum
      ) {
        const prefix = rows.slice(0, -1);
        appliedCount = validateAppliedHistory(prefix);
        if (prepared[appliedCount]?.version !== LEGACY_PLAYGROUND_LEASE_VERSION) {
          throw new Error("Incompatible Playground lease migration history");
        }
        await tx`
          UPDATE public.console_schema_migrations
          SET version = ${leaseMigration.version}
          WHERE version = ${last.version} AND checksum = ${last.checksum}
        `;
        appliedLeaseVersion = leaseMigration.version;
      } else {
        appliedCount = validateAppliedHistory(rows);
      }
    } else {
      const objects = await tx`
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
        UNION ALL
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
        UNION ALL
        SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public'
        UNION ALL
        SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql'
        UNION ALL
        SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_'
        LIMIT 1
      `;
      if (objects.length > 0) {
        throw new Error("Refusing to initialize console schema in a nonempty database");
      }
      await tx`
        CREATE TABLE IF NOT EXISTS public.console_schema_migrations (
          version INTEGER PRIMARY KEY,
          checksum TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
    }
    if (appliedCount > target)
      throw new Error("Console database has already passed the requested version");
    if (appliedCount < prepared.length) await tx`SET LOCAL statement_timeout = '15min'`;
    for (const mig of prepared.slice(appliedCount)) {
      if (mig.version === appliedLeaseVersion) continue;
      await tx.unsafe(mig.sqlText);
      await tx`
        INSERT INTO public.console_schema_migrations (version, checksum)
        VALUES (${mig.version}, ${mig.checksum})
      `;
    }
  });
  return throughVersion;
}

export async function assertConsoleSchemaVersion(db: SQL): Promise<number> {
  const rows = await db<AppliedRow[]>`
    SELECT version::int AS version, checksum
    FROM public.console_schema_migrations
    ORDER BY version ASC
  `;
  const applied = validateAppliedHistory(rows);
  const current = applied > 0 ? Number(rows[applied - 1]!.version) : 0;
  if (applied !== manifest.migrations.length || current !== CONSOLE_SCHEMA_VERSION) {
    throw new Error(
      `Console schema version mismatch: expected ${CONSOLE_SCHEMA_VERSION}, got ${current}`,
    );
  }
  return current;
}
