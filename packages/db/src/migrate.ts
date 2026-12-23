import type { SQL } from "bun";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getExpectedDatabaseName } from "./connection.ts";
import manifest from "./migrations/manifest.json";

export type MigrationFileEntry = {
  readonly path: string;
  readonly checksum: string;
};

export type MigrationManifestEntry = {
  readonly version: number;
  readonly files: readonly MigrationFileEntry[];
};

export type MigrationManifest = {
  readonly migrations: readonly MigrationManifestEntry[];
};

export type VerifiedMigration = {
  readonly migration: MigrationManifestEntry;
  readonly checksum: string;
  readonly files: readonly (MigrationFileEntry & { readonly source: string })[];
};

type AppliedMigrationRow = {
  version: number;
  checksum: string;
  manifest: MigrationManifestEntry | string | null;
};

const MIGRATE_ADVISORY_LOCK_KEY = 81442591;

export const MIGRATION_MANIFEST: MigrationManifest = manifest;
export const SCHEMA_VERSION = 2026122302;

if (MIGRATION_MANIFEST.migrations.at(-1)?.version !== SCHEMA_VERSION) {
  throw new Error("SCHEMA_VERSION does not match the latest migration in manifest.json");
}

function migrationDigest(entry: MigrationManifestEntry): string {
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(entry)).digest("hex");
}

async function readMigrationFile(entryPath: string): Promise<string> {
  const normalized = entryPath.replace(/^\.\/migrations\//, "");
  const envDir = process.env.STG_DB_MIGRATIONS_DIR;
  if (envDir) {
    const candidate = resolve(envDir, normalized);
    if (existsSync(candidate)) return Bun.file(candidate).text();
  }
  const urlCandidate = new URL(entryPath, import.meta.url);
  if (existsSync(urlCandidate)) return Bun.file(urlCandidate).text();
  const execDir = dirname(process.execPath);
  for (const candidate of [
    resolve(execDir, "../migrations", normalized),
    resolve(execDir, "migrations", normalized),
  ]) {
    if (existsSync(candidate)) return Bun.file(candidate).text();
  }
  return Bun.file(urlCandidate).text();
}

export async function verifyMigrationChecksums(
  throughVersion = SCHEMA_VERSION,
): Promise<VerifiedMigration[]> {
  const target =
    MIGRATION_MANIFEST.migrations.findIndex((entry) => entry.version === throughVersion) + 1;
  if (!target) {
    throw new Error(`Unknown database migration version: ${throughVersion}`);
  }
  const verified: VerifiedMigration[] = [];
  for (const migration of MIGRATION_MANIFEST.migrations.slice(0, target)) {
    const files: (MigrationFileEntry & { readonly source: string })[] = [];
    for (const fileEntry of migration.files) {
      const source = await readMigrationFile(fileEntry.path);
      const actualChecksum = new Bun.CryptoHasher("sha256").update(source).digest("hex");
      if (actualChecksum !== fileEntry.checksum) {
        throw new Error(`Migration checksum mismatch: ${fileEntry.path}`);
      }
      files.push({ ...fileEntry, source });
    }
    verified.push({
      migration,
      checksum: migrationDigest(migration),
      files,
    });
  }
  return verified;
}

function parseStoredManifest(
  raw: MigrationManifestEntry | string | null,
): MigrationManifestEntry | null {
  if (raw === null) return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as MigrationManifestEntry)
        : null;
    } catch {
      return null;
    }
  }
  return raw;
}

function validateAppliedMigrations(rows: AppliedMigrationRow[]): number {
  if (rows.length > MIGRATION_MANIFEST.migrations.length) {
    throw new Error("Incompatible database schema migration history");
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const expected = MIGRATION_MANIFEST.migrations[i]!;
    const stored = parseStoredManifest(row.manifest);
    if (
      Number(row.version) !== expected.version ||
      row.checksum !== migrationDigest(expected) ||
      stored?.version !== expected.version ||
      !Array.isArray(stored.files) ||
      stored.files.length !== expected.files.length ||
      expected.files.some(
        (entry, index) =>
          stored.files[index]?.path !== entry.path ||
          stored.files[index]?.checksum !== entry.checksum,
      )
    ) {
      throw new Error("Schema migration manifest checksum mismatch");
    }
  }
  return rows.length;
}

export async function getSchemaVersion(db: SQL): Promise<number | null> {
  const [existsRow] = await db<{ relation: string | null }[]>`
    SELECT to_regclass('public.schema_migrations')::text AS relation
  `;
  if (!existsRow?.relation) {
    return null;
  }
  const rows = await db<AppliedMigrationRow[]>`
    SELECT version::integer AS version, checksum, manifest
    FROM public.schema_migrations
    ORDER BY version ASC
  `;
  if (rows.length === 0) {
    return null;
  }
  validateAppliedMigrations(rows);
  return Number(rows.at(-1)!.version);
}

export async function migrateDatabase(db: SQL, throughVersion = SCHEMA_VERSION): Promise<number> {
  const plan = await verifyMigrationChecksums(throughVersion);
  const expectedDbName = getExpectedDatabaseName(db);

  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${MIGRATE_ADVISORY_LOCK_KEY})`;
    if (expectedDbName) {
      const [identity] = await tx<{ name: string }[]>`SELECT current_database() AS name`;
      if (identity?.name !== expectedDbName) {
        throw new Error("Migration target database identity mismatch");
      }
    }

    const [existing] = await tx<{ relation: string | null }[]>`
      SELECT to_regclass('public.schema_migrations')::text AS relation
    `;
    let applied = 0;
    if (existing?.relation) {
      await tx`LOCK TABLE public.schema_migrations IN ACCESS EXCLUSIVE MODE`;
      const rows = await tx<AppliedMigrationRow[]>`
        SELECT version::integer AS version, checksum, manifest
        FROM public.schema_migrations
        ORDER BY version ASC
      `;
      applied = validateAppliedMigrations(rows);
    } else {
      const objects = await tx<{ present: number }[]>`
        SELECT 1 AS present
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
        UNION ALL
        SELECT 1 AS present
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
        UNION ALL
        SELECT 1 AS present
        FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
        UNION ALL
        SELECT 1 AS present
        FROM pg_catalog.pg_extension
        WHERE extname <> 'plpgsql'
        UNION ALL
        SELECT 1 AS present
        FROM pg_catalog.pg_namespace
        WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_'
        LIMIT 1
      `;
      if (objects.length > 0) {
        throw new Error("Refusing to initialize a nonempty database");
      }
    }

    if (applied > plan.length) {
      throw new Error("Database schema version has already passed the requested version");
    }

    if (applied < plan.length) {
      await tx`SET LOCAL statement_timeout = '15min'`;
    }

    for (const entry of plan.slice(applied)) {
      for (const file of entry.files) {
        await tx.unsafe(file.source);
      }
      await tx`
        INSERT INTO public.schema_migrations (version, checksum, manifest)
        VALUES (${entry.migration.version}, ${entry.checksum}, ${entry.migration}::jsonb)
      `;
    }
  });

  return throughVersion;
}
