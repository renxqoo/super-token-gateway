import { effectiveChargeLotAllocationsSql } from "./charge-lot-allocations.ts";
import { recordedChargeSettlementBasisSelect } from "./charge-settlement-basis.ts";
import { SQL } from "bun";
import { and, asc, getTableColumns, gte, lt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createGzip } from "node:zlib";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import manifest from "./migrations/manifest.json";
import { repairProviderRevisionDigests } from "./migrations/0020_provider_revision_digests.ts";
import { migrateRouteTimeoutDigests } from "./migrations/0053_route_first_content_timeout_digests.ts";
import { migrateRouteAllowlistDigests } from "./migrations/0055_route_operation_allowlist_digests.ts";
import { repairDeclarativeProviderSpecializations } from "./migrations/0076_declarative_provider_specializations.ts";
import { migrateProviderImageBounds } from "./migrations/0082_provider_image_bounds.ts";
import { migrateEffectiveImageBounds } from "./migrations/0084_effective_image_bounds.ts";
import { migrateNativeImageBounds } from "./migrations/0083_native_image_bounds.ts";
import { billingCharges, createDrizzle, ledgerEntries } from "./schema.ts";

const databases = new WeakMap<SQL, string>();

export const SCHEMA_VERSION = manifest.migrations.at(-1)!.version;

export function assertProductionPostgresTransport(
  url: string,
  tlsVerification: string | undefined,
): void {
  const parsed = new URL(url);
  const params = parsed.searchParams;
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.hostname ||
    ["host", "port", "path", "socket", "ssl", "tls", "ssl-mode"].some((name) => params.has(name))
  ) {
    throw new Error("Production PostgreSQL requires an explicit server in the connection URL");
  }
  const modes = params.getAll("sslmode");
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
  const verified = modes.length === 1 && modes[0] === "verify-full" && tlsVerification !== "0";
  if (!verified && !(isLoopback && modes.length === 0)) {
    throw new Error(
      "Production PostgreSQL requires sslmode=verify-full and certificate verification",
    );
  }
}

export function createDatabase(url: string, max = 32): SQL {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!name) throw new Error("An explicit PostgreSQL database name is required");
  const db = new SQL(url, {
    max,
    connectionTimeout: 5,
    idleTimeout: 30,
    maxLifetime: 1800,
    connection: {
      statement_timeout: 8000,
      lock_timeout: 5000,
      application_name: "super-token-gateway",
    },
  });
  databases.set(db, name);
  return db;
}

type Migration = (typeof manifest.migrations)[number];
type AppliedMigration = { version: number; checksum: string; manifest: Migration | null };

function migrationDigest(migration: Migration): string {
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(migration)).digest("hex");
}

function validateAppliedMigrations(rows: AppliedMigration[]): number {
  if (!rows.length || rows.length > manifest.migrations.length) {
    throw new Error("Incompatible database schema migration history");
  }
  for (const [index, row] of rows.entries()) {
    const expected = manifest.migrations[index]!;
    const stored = row.manifest;
    if (
      row.version !== expected.version ||
      row.checksum !== migrationDigest(expected) ||
      stored?.version !== expected.version ||
      !Array.isArray(stored.files) ||
      stored.files.length !== expected.files.length ||
      expected.files.some(
        (entry, i) =>
          stored.files[i]?.path !== entry.path || stored.files[i]?.checksum !== entry.checksum,
      )
    ) {
      throw new Error("Schema migration manifest checksum mismatch");
    }
  }
  return rows.length;
}

export async function assertSchemaVersion(db: SQL): Promise<number> {
  const rows = await db<AppliedMigration[]>`
    SELECT version, checksum, manifest FROM public.schema_migrations ORDER BY version
  `;
  const applied = validateAppliedMigrations(rows);
  const current = rows[applied - 1]?.version ?? 0;
  if (applied !== manifest.migrations.length || current !== SCHEMA_VERSION) {
    throw new Error(`Schema version mismatch: expected ${SCHEMA_VERSION}, got ${current}`);
  }
  return current;
}

export async function assertServiceRole(
  db: SQL,
  role: "stg_data" | "stg_control" | "stg_worker" | "stg_audit",
): Promise<void> {
  const [record] = await db`SELECT
    current_user = session_user
    AND NOT (u.rolsuper OR u.rolcreaterole OR u.rolcreatedb OR u.rolreplication OR u.rolbypassrls)
    AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
    AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname = current_database()
      AND pg_has_role(current_user, d.datdba, 'MEMBER'))
    AND EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = ${role}
      AND pg_has_role(current_user, r.oid, 'USAGE'))
    AND NOT EXISTS (SELECT 1 FROM pg_roles r
      WHERE r.rolname NOT IN (${role}, current_user) AND pg_has_role(current_user, r.oid, 'MEMBER'))
    AND NOT EXISTS (SELECT 1 FROM pg_class o JOIN pg_namespace n ON n.oid = o.relnamespace
      WHERE n.nspname = 'public' AND (pg_has_role(current_user, o.relowner, 'MEMBER') OR EXISTS (
        SELECT FROM aclexplode(o.relacl) acl WHERE acl.grantee = u.oid
      ) OR EXISTS (
        SELECT FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
        WHERE a.attrelid = o.oid AND acl.grantee = u.oid
      )))
    AS allowed FROM pg_roles u WHERE u.rolname = current_user`;
  if (!record?.allowed) throw new Error(`PostgreSQL login must have isolated ${role} privileges`);
}

async function readLedgerMigrationFile(entryPath: string): Promise<string> {
  const normalized = entryPath.replace(/^\.\/migrations\//, "");
  const envDir = process.env.STG_LEDGER_MIGRATIONS_DIR;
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

export async function migrate(db: SQL, throughVersion = SCHEMA_VERSION): Promise<void> {
  const target = manifest.migrations.findIndex((entry) => entry.version === throughVersion) + 1;
  if (!target) throw new Error("Unknown Gateway migration version");
  const plan = await Promise.all(
    manifest.migrations.slice(0, target).map(async (migration) => ({
      migration,
      checksum: migrationDigest(migration),
      files: await Promise.all(
        migration.files.map(async (entry) => {
          const source = await readLedgerMigrationFile(entry.path);
          const checksum = new Bun.CryptoHasher("sha256").update(source).digest("hex");
          if (checksum !== entry.checksum)
            throw new Error(`Migration checksum mismatch: ${entry.path}`);
          return { ...entry, source };
        }),
      ),
    })),
  );
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(81442591)`;
    const identity = (await tx`SELECT current_database() AS name`)[0]?.name;
    if (!databases.get(db) || identity !== databases.get(db))
      throw new Error("Migration target database identity mismatch");
    const existing = await tx`SELECT to_regclass('public.schema_migrations') AS relation`;
    let applied = 0;
    if (existing[0]?.relation) {
      await tx`LOCK TABLE public.schema_migrations IN ACCESS EXCLUSIVE MODE`;
      const columns =
        await tx`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='schema_migrations'`;
      if (!columns.some((row: { column_name: string }) => row.column_name === "checksum"))
        throw new Error("Incompatible Gateway schema; initialize an empty database");
      const versions = await tx<AppliedMigration[]>`
        SELECT version, checksum, manifest FROM public.schema_migrations ORDER BY version
      `;
      applied = validateAppliedMigrations(versions);
    } else {
      const objects =
        await tx`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' UNION ALL SELECT 1 FROM pg_extension WHERE extname<>'plpgsql' UNION ALL SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_' LIMIT 1`;
      if (objects.length) throw new Error("Refusing to initialize a nonempty database");
    }
    if (applied > target)
      throw new Error("Gateway database has already passed the requested version");
    const consolidatedImageBounds = throughVersion >= 2026121409;
    for (const entry of plan.slice(applied)) {
      for (const file of entry.files) {
        if (file.path === "./migrations/0020_provider_revision_digests.ts")
          await repairProviderRevisionDigests(tx);
        else if (file.path === "./migrations/0053_route_first_content_timeout_digests.ts")
          await migrateRouteTimeoutDigests(tx);
        else if (file.path === "./migrations/0055_route_operation_allowlist_digests.ts")
          await migrateRouteAllowlistDigests(tx);
        else if (file.path === "./migrations/0076_declarative_provider_specializations.ts")
          await repairDeclarativeProviderSpecializations(tx);
        else if (file.path === "./migrations/0082_provider_image_bounds.ts") {
          if (!consolidatedImageBounds) await migrateProviderImageBounds(tx);
        } else if (file.path === "./migrations/0083_native_image_bounds.ts") {
          if (!consolidatedImageBounds) await migrateNativeImageBounds(tx);
        } else if (file.path === "./migrations/0084_effective_image_bounds.ts")
          await migrateEffectiveImageBounds(tx);
        else await tx.unsafe(file.source);
      }
      await tx`INSERT INTO public.schema_migrations(version,checksum,manifest) VALUES(${entry.migration.version},${entry.checksum},${entry.migration}::jsonb)`;
    }
  });
}

export async function prepareLedgerMonth(db: SQL, month: string): Promise<void> {
  if (!archiveMonth.test(month)) throw new Error("Expected YYYY-MM month");
  await db`SELECT public.prepare_ledger_month(${month + "-01"}::date)`;
}

type ArchiveManifest = {
  month: string;
  schema_version: number;
  exported_at: string;
  database?: string;
  files: { kind: string; file: string; rows: number; sha256: string }[];
};

const archivePageSize = 1000;
const archiveMonth = /^\d{4}-(0[1-9]|1[0-2])$/;

async function* archivePages<T>(load: (cursor?: T) => Promise<T[]>): AsyncGenerator<T> {
  let cursor: T | undefined;
  for (;;) {
    const rows = await load(cursor);
    yield* rows;
    if (rows.length < archivePageSize) return;
    cursor = rows.at(-1);
  }
}

async function fileDigest(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function privateArchiveDirectory(directory: string): Promise<string> {
  const requestedPath = resolve(directory);
  await mkdir(requestedPath, { recursive: true, mode: 0o700 });
  const owner = process.geteuid?.();
  const info = await lstat(requestedPath);
  if (
    !info.isDirectory() ||
    owner === undefined ||
    info.uid !== owner ||
    (info.mode & 0o077) !== 0
  ) {
    throw new Error("Archive directory must be private and owned by the running user");
  }

  const target = await realpath(requestedPath);
  const chain: string[] = [];
  for (let path = target; ; path = dirname(path)) {
    chain.push(path);
    if (path === dirname(path)) break;
  }
  for (const path of chain.reverse()) {
    const entry = await lstat(path);
    if (path === target) {
      if (!entry.isDirectory() || entry.uid !== owner || (entry.mode & 0o077) !== 0) {
        throw new Error("Archive directory must be private and owned by the running user");
      }
      continue;
    }
    const writable = (entry.mode & 0o022) !== 0;
    const sticky = (entry.mode & 0o1000) !== 0;
    if (!entry.isDirectory() || (entry.uid !== 0 && entry.uid !== owner) || (writable && !sticky)) {
      throw new Error("Archive directory has an untrusted parent directory");
    }
  }
  return target;
}

export async function exportLedgerArchive(
  db: SQL,
  month: string,
  directory: string,
): Promise<string> {
  if (!archiveMonth.test(month)) throw new Error("Expected YYYY-MM month");
  const startIso = `${month}-01T00:00:00.000Z`;
  const next = new Date(startIso);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const endIso = next.toISOString();
  const outputDirectory = await privateArchiveDirectory(directory);
  const generation = crypto.randomUUID();
  const generated: string[] = [];
  const writeGzip = async (
    kind: string,
    rows: AsyncIterable<Record<string, unknown>>,
  ): Promise<ArchiveManifest["files"][number]> => {
    const file = `${kind}-${generation}.ndjson.gz`;
    const path = join(outputDirectory, file);
    generated.push(path);
    let count = 0;
    async function* ndjson() {
      for await (const row of rows) {
        count++;
        yield `${JSON.stringify(row)}\n`;
      }
    }
    await pipeline(
      Readable.from(ndjson()),
      createGzip(),
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
    );
    return { kind, file, rows: count, sha256: await fileDigest(path) };
  };

  const manifestPath = join(outputDirectory, "manifest.json");
  const temporaryManifest = join(outputDirectory, `.manifest-${generation}.json`);
  generated.push(temporaryManifest);
  try {
    const doc = await db.begin("isolation level repeatable read read only", async (tx) => {
      const version = await assertSchemaVersion(tx);
      const [snapshot] = await tx<{ exported_at: string; database_name: string }[]>`
        SELECT
          to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exported_at,
          current_database() AS database_name
      `;
      const orm = createDrizzle(tx);
      const { primaryLotId: _primaryLotId, ...chargeColumns } = getTableColumns(billingCharges);
      const charges = archivePages((cursor?: { id: string; createdAt: string }) =>
        orm
          .select({
            ...chargeColumns,
            lotAllocations: effectiveChargeLotAllocationsSql(),
            settlementBasis: recordedChargeSettlementBasisSelect(),
            createdAt: sql<string>`to_char(${billingCharges.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          })
          .from(billingCharges)
          .where(
            and(
              gte(billingCharges.createdAt, startIso),
              lt(billingCharges.createdAt, endIso),
              cursor
                ? sql`(${billingCharges.createdAt}, ${billingCharges.id})
              > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(asc(billingCharges.createdAt), asc(billingCharges.id))
          .limit(archivePageSize),
      );
      const entries = archivePages((cursor?: typeof ledgerEntries.$inferSelect) =>
        orm
          .select({
            ...getTableColumns(ledgerEntries),
            createdAt: sql<string>`to_char(${ledgerEntries.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          })
          .from(ledgerEntries)
          .where(
            and(
              gte(ledgerEntries.createdAt, startIso),
              lt(ledgerEntries.createdAt, endIso),
              cursor
                ? sql`(${ledgerEntries.createdAt}, ${ledgerEntries.journalId}, ${ledgerEntries.ordinal})
              > (${cursor.createdAt}::timestamptz, ${cursor.journalId}::uuid, ${cursor.ordinal}::int)`
                : undefined,
            ),
          )
          .orderBy(
            asc(ledgerEntries.createdAt),
            asc(ledgerEntries.journalId),
            asc(ledgerEntries.ordinal),
          )
          .limit(archivePageSize),
      );
      return {
        month,
        schema_version: version,
        exported_at: snapshot!.exported_at,
        database: snapshot!.database_name,
        files: [await writeGzip("charges", charges), await writeGzip("entries", entries)],
      } satisfies ArchiveManifest;
    });
    await writeFile(temporaryManifest, `${JSON.stringify(doc, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporaryManifest, manifestPath);
    return manifestPath;
  } catch (error) {
    await Promise.allSettled(generated.map((path) => rm(path, { force: true })));
    throw error;
  }
}

async function countArchiveRows(path: string, month: string): Promise<number> {
  const text = Bun.file(path)
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TextDecoderStream());
  let count = 0;
  let pieces: string[] = [];
  function consume(line: string) {
    if (!line.trim()) return;
    const row = JSON.parse(line);
    const timestamp = row?.createdAt ?? row?.created_at;
    const instant = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 7) !== month) {
      throw new Error(`Record outside archive month in ${path}`);
    }
    count++;
  }
  for await (const chunk of text) {
    const lines = chunk.split("\n");
    const tail = lines.pop()!;
    for (const line of lines) {
      pieces.push(line);
      consume(pieces.join(""));
      pieces = [];
    }
    if (tail) pieces.push(tail);
  }
  if (pieces.length) consume(pieces.join(""));
  return count;
}

export async function verifyLedgerArchive(manifestPath: string): Promise<ArchiveManifest> {
  const doc = (await Bun.file(manifestPath).json()) as ArchiveManifest;
  if (typeof doc?.month !== "string" || !archiveMonth.test(doc.month)) {
    throw new Error("Invalid archive month");
  }
  const files = Array.isArray(doc.files) ? doc.files : [];
  const charges = files.find((entry) => entry?.kind === "charges")?.file;
  const entries = files.find((entry) => entry?.kind === "entries")?.file;
  if (
    files.length !== 2 ||
    typeof charges !== "string" ||
    !/^charges(?:-[\w-]+)?\.ndjson\.gz$/.test(charges) ||
    entries !== `entries${charges.slice("charges".length)}`
  ) {
    throw new Error("Archive evidence must contain charges and entries from the same export");
  }
  const directory = dirname(manifestPath);
  for (const entry of files) {
    const filePath = join(directory, entry.file);
    if ((await fileDigest(filePath)) !== entry.sha256) {
      throw new Error(`Archive checksum mismatch: ${entry.file}`);
    }
    const count = await countArchiveRows(filePath, doc.month);
    if (count !== entry.rows) throw new Error(`Archive row count mismatch: ${entry.file}`);
  }
  return doc;
}

export type DropArchivedBillingChargesMonthResult = {
  dropped: boolean;
  partition: string;
  month: string;
  reason?: "partition_not_attached" | "rows_in_default_partition";
  charge_rows?: number;
  deleted_settlement_bases?: number;
};

type ArchivedChargesSummary = {
  rows: number;
  customer_atoms: bigint;
  funded_atoms: bigint;
  debt_atoms: bigint;
  refunded_atoms: bigint;
  debt_refunded_atoms: bigint;
  supplier_cost_atoms: bigint;
};

function parseArchiveAtoms(row: Record<string, unknown>, camel: string, snake: string): bigint {
  const raw = row[camel] ?? row[snake];
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid archive charge amount for ${camel}`);
  }
  return BigInt(raw);
}

async function summarizeArchivedCharges(path: string): Promise<ArchivedChargesSummary> {
  const text = Bun.file(path)
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TextDecoderStream());
  const summary: ArchivedChargesSummary = {
    rows: 0,
    customer_atoms: 0n,
    funded_atoms: 0n,
    debt_atoms: 0n,
    refunded_atoms: 0n,
    debt_refunded_atoms: 0n,
    supplier_cost_atoms: 0n,
  };
  let pieces: string[] = [];
  function consume(line: string) {
    if (!line.trim()) return;
    const row = JSON.parse(line) as Record<string, unknown>;
    summary.rows++;
    summary.customer_atoms += parseArchiveAtoms(row, "customerAtoms", "customer_atoms");
    summary.funded_atoms += parseArchiveAtoms(row, "fundedAtoms", "funded_atoms");
    summary.debt_atoms += parseArchiveAtoms(row, "debtAtoms", "debt_atoms");
    summary.refunded_atoms += parseArchiveAtoms(row, "refundedAtoms", "refunded_atoms");
    summary.debt_refunded_atoms += parseArchiveAtoms(
      row,
      "debtRefundedAtoms",
      "debt_refunded_atoms",
    );
    summary.supplier_cost_atoms += parseArchiveAtoms(
      row,
      "supplierCostAtoms",
      "supplier_cost_atoms",
    );
  }
  for await (const chunk of text) {
    const lines = chunk.split("\n");
    const tail = lines.pop()!;
    for (const line of lines) {
      pieces.push(line);
      consume(pieces.join(""));
      pieces = [];
    }
    if (tail) pieces.push(tail);
  }
  if (pieces.length) consume(pieces.join(""));
  return summary;
}

export async function dropArchivedBillingChargesMonth(
  db: SQL,
  manifestPath: string,
): Promise<DropArchivedBillingChargesMonthResult> {
  const verified = await verifyLedgerArchive(manifestPath);
  if (typeof verified.database !== "string" || !verified.database) {
    throw new Error("Archive manifest is missing database identity");
  }
  const nextMonth = new Date(`${verified.month}-01T00:00:00.000Z`);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const exportedAt = Date.parse(verified.exported_at);
  if (!Number.isFinite(exportedAt) || exportedAt < nextMonth.getTime() + 60_000) {
    throw new Error("Archive manifest was exported before the UTC month closed");
  }
  const chargesEntry = verified.files.find((entry) => entry.kind === "charges")!;
  const summary = await summarizeArchivedCharges(join(dirname(manifestPath), chargesEntry.file));
  if (summary.rows !== chargesEntry.rows) {
    throw new Error("Archive charge summary row count mismatch");
  }
  const invokeDrop = async (conn: SQL) => {
    await conn`SET LOCAL statement_timeout = '15min'`;
    const [row] = await conn<{ result: DropArchivedBillingChargesMonthResult }[]>`
      SELECT public.drop_archived_billing_charges_month(
        ${verified.month + "-01"}::date,
        ${verified.database}::text,
        ${verified.exported_at}::timestamptz,
        ${summary.rows}::bigint,
        ${summary.customer_atoms.toString()}::numeric,
        ${summary.funded_atoms.toString()}::numeric,
        ${summary.debt_atoms.toString()}::numeric,
        ${summary.refunded_atoms.toString()}::numeric,
        ${summary.debt_refunded_atoms.toString()}::numeric,
        ${summary.supplier_cost_atoms.toString()}::numeric
      ) AS result
    `;
    if (!row?.result) {
      throw new Error("drop_archived_billing_charges_month returned no result");
    }
    return row.result;
  };
  const inTx = typeof (db as { savepoint?: unknown }).savepoint === "function";
  return inTx ? invokeDrop(db) : db.begin(invokeDrop);
}
