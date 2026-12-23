import { type SettlementCurrency, isSettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { and, asc, eq, getTableColumns, gte, lt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { SCHEMA_VERSION, getSchemaVersion } from "./migrate.ts";
import {
  type PricingSnapshotSummary,
  createDrizzle,
  pricingSnapshots,
  usageCharges,
} from "./schema/index.ts";

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const ARCHIVE_FILE_PATTERN = /^usage-charges-[0-9a-f-]+\.ndjson\.gz$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ARCHIVE_PAGE_SIZE = 1000;
const POST_CLOSE_GRACE_MS = 60_000;

export type UsageChargesCurrencyAggregate = {
  currency: SettlementCurrency;
  charge_rows: number;
  total_customer_cost_atoms: string;
  total_sub_deducted_atoms: string;
  total_grant_deducted_atoms: string;
  total_cash_deducted_atoms: string;
  total_refunded_atoms: string;
  total_supplier_cost_usd_atoms: string;
};

type UsageChargesArchiveManifestBody = {
  month: string;
  schema_version: number;
  exported_at: string;
  database: string;
  file: string;
  rows: number;
  file_sha256: string;
  currency_aggregates: UsageChargesCurrencyAggregate[];
};

export type UsageChargesArchiveManifest = UsageChargesArchiveManifestBody & {
  manifest_sha256: string;
};

export type DropArchivedUsageChargesMonthResult = {
  dropped: boolean;
  partition: string;
  month: string;
  reason?: string | undefined;
  charge_rows?: number | undefined;
  currencies?: UsageChargesCurrencyAggregate[] | undefined;
};

type MutableCurrencyAggregate = {
  charge_rows: number;
  total_customer_cost_atoms: bigint;
  total_sub_deducted_atoms: bigint;
  total_grant_deducted_atoms: bigint;
  total_cash_deducted_atoms: bigint;
  total_refunded_atoms: bigint;
  total_supplier_cost_usd_atoms: bigint;
};

function addUtcMonths(month: string, offset: number): string {
  const [yearPart, monthPart] = month.split("-");
  const date = new Date(Date.UTC(Number(yearPart), Number(monthPart) - 1 + offset, 1));
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const mon = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${mon}`;
}

function monthToPartitionName(month: string): string {
  return `usage_charges_${month.replace("-", "")}`;
}

function createEmptyAggregate(): MutableCurrencyAggregate {
  return {
    charge_rows: 0,
    total_customer_cost_atoms: 0n,
    total_sub_deducted_atoms: 0n,
    total_grant_deducted_atoms: 0n,
    total_cash_deducted_atoms: 0n,
    total_refunded_atoms: 0n,
    total_supplier_cost_usd_atoms: 0n,
  };
}

function finalizeAggregates(
  totals: Map<SettlementCurrency, MutableCurrencyAggregate>,
): UsageChargesCurrencyAggregate[] {
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, agg]) => ({
      currency,
      charge_rows: agg.charge_rows,
      total_customer_cost_atoms: agg.total_customer_cost_atoms.toString(),
      total_sub_deducted_atoms: agg.total_sub_deducted_atoms.toString(),
      total_grant_deducted_atoms: agg.total_grant_deducted_atoms.toString(),
      total_cash_deducted_atoms: agg.total_cash_deducted_atoms.toString(),
      total_refunded_atoms: agg.total_refunded_atoms.toString(),
      total_supplier_cost_usd_atoms: agg.total_supplier_cost_usd_atoms.toString(),
    }));
}

function computeManifestSha256(body: UsageChargesArchiveManifestBody): string {
  const canonical = JSON.stringify({
    month: body.month,
    schema_version: body.schema_version,
    exported_at: body.exported_at,
    database: body.database,
    file: body.file,
    rows: body.rows,
    file_sha256: body.file_sha256,
    currency_aggregates: body.currency_aggregates,
  });
  return new Bun.CryptoHasher("sha256").update(canonical).digest("hex");
}

function stringifyArchiveRow(row: Record<string, unknown>): string {
  return JSON.stringify(row, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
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
  for (let current = target; ; current = dirname(current)) {
    chain.push(current);
    if (current === dirname(current)) break;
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

function parseNonNegativeAtoms(row: Record<string, unknown>, camel: string, snake: string): bigint {
  const raw = row[camel] ?? row[snake];
  if (typeof raw === "bigint") {
    if (raw < 0n) throw new Error(`Negative archive charge amount for ${camel}`);
    return raw;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    return BigInt(raw);
  }
  throw new Error(`Invalid archive charge amount for ${camel}`);
}

function parseRowCurrency(row: Record<string, unknown>): SettlementCurrency {
  const raw = row.customerCurrency ?? row.customer_currency;
  if (!isSettlementCurrency(raw)) {
    throw new Error(`Invalid archive charge currency: ${String(raw)}`);
  }
  return raw;
}

function addRowToAggregates(
  totals: Map<SettlementCurrency, MutableCurrencyAggregate>,
  row: Record<string, unknown>,
): void {
  const currency = parseRowCurrency(row);
  let bucket = totals.get(currency);
  if (!bucket) {
    bucket = createEmptyAggregate();
    totals.set(currency, bucket);
  }
  bucket.charge_rows += 1;
  bucket.total_customer_cost_atoms += parseNonNegativeAtoms(
    row,
    "customerCostAtoms",
    "customer_cost_atoms",
  );
  bucket.total_sub_deducted_atoms += parseNonNegativeAtoms(
    row,
    "subDeductedAtoms",
    "sub_deducted_atoms",
  );
  bucket.total_grant_deducted_atoms += parseNonNegativeAtoms(
    row,
    "grantDeductedAtoms",
    "grant_deducted_atoms",
  );
  bucket.total_cash_deducted_atoms += parseNonNegativeAtoms(
    row,
    "cashDeductedAtoms",
    "cash_deducted_atoms",
  );
  bucket.total_refunded_atoms += parseNonNegativeAtoms(row, "refundedAtoms", "refunded_atoms");
  bucket.total_supplier_cost_usd_atoms += parseNonNegativeAtoms(
    row,
    "supplierCostUsdAtoms",
    "supplier_cost_usd_atoms",
  );
}

async function scanArchivedChargesFile(
  path: string,
  expectedMonth: string,
): Promise<{ rows: number; currency_aggregates: UsageChargesCurrencyAggregate[] }> {
  const textStream = Bun.file(path)
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TextDecoderStream());
  const totals = new Map<SettlementCurrency, MutableCurrencyAggregate>();
  let rowCount = 0;
  let pieces: string[] = [];

  function consumeLine(line: string) {
    if (!line.trim()) return;
    const parsed = JSON.parse(line) as Record<string, unknown>;
    const timestamp = parsed.createdAt ?? parsed.created_at;
    const instant = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
    if (
      !Number.isFinite(instant) ||
      new Date(instant).toISOString().slice(0, 7) !== expectedMonth
    ) {
      throw new Error(`Archive record timestamp falls outside ${expectedMonth}`);
    }
    addRowToAggregates(totals, parsed);
    rowCount += 1;
  }

  for await (const chunk of textStream) {
    const lines = chunk.split("\n");
    const tail = lines.pop()!;
    for (const line of lines) {
      pieces.push(line);
      consumeLine(pieces.join(""));
      pieces = [];
    }
    if (tail) pieces.push(tail);
  }
  if (pieces.length > 0) {
    consumeLine(pieces.join(""));
  }
  return {
    rows: rowCount,
    currency_aggregates: finalizeAggregates(totals),
  };
}

export async function prepareUsageChargesMonth(db: SQL, month: string): Promise<boolean> {
  if (!MONTH_PATTERN.test(month)) {
    throw new Error("Expected YYYY-MM month");
  }
  const [row] = await db<{ created: boolean }[]>`
    SELECT public.prepare_usage_charges_month(${`${month}-01`}::date) AS created
  `;
  return row?.created === true;
}

export async function ensureUsageChargesPartitionRunway(
  db: SQL,
  monthsAhead = 3,
): Promise<string[]> {
  if (!Number.isInteger(monthsAhead) || monthsAhead < 0 || monthsAhead > 24) {
    throw new RangeError("monthsAhead must be an integer between 0 and 24");
  }
  const [row] = await db<{ current_month: string }[]>`
    SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS current_month
  `;
  const currentMonth = row?.current_month;
  if (!currentMonth || !MONTH_PATTERN.test(currentMonth)) {
    throw new Error("Failed to determine current UTC month from PostgreSQL");
  }
  const ensured: string[] = [];
  for (let offset = 0; offset <= monthsAhead; offset++) {
    const month = addUtcMonths(currentMonth, offset);
    await prepareUsageChargesMonth(db, month);
    ensured.push(month);
  }
  return ensured;
}

export async function getPartitionRunwayMonths(db: SQL): Promise<number> {
  const [curRow] = await db<{ current_month: string }[]>`
    SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS current_month
  `;
  const currentMonth = curRow?.current_month;
  if (!currentMonth || !MONTH_PATTERN.test(currentMonth)) {
    throw new Error("Failed to determine current UTC month from PostgreSQL");
  }
  const rows = await db<{ relname: string }[]>`
    SELECT c.relname
    FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = to_regclass('public.usage_charges')
      AND n.nspname = 'public'
      AND c.relname ~ '^usage_charges_[0-9]{6}$'
  `;
  const existing = new Set(rows.map((entry) => entry.relname));
  if (!existing.has(monthToPartitionName(currentMonth))) {
    return 0;
  }
  let futureMonths = 0;
  for (let offset = 1; offset <= 120; offset++) {
    const nextMonth = addUtcMonths(currentMonth, offset);
    if (!existing.has(monthToPartitionName(nextMonth))) {
      break;
    }
    futureMonths += 1;
  }
  return futureMonths;
}

export async function exportUsageChargesMonth(
  db: SQL,
  month: string,
  outputDir: string,
): Promise<string> {
  if (!MONTH_PATTERN.test(month)) {
    throw new Error("Expected YYYY-MM month");
  }
  const startIso = `${month}-01T00:00:00.000Z`;
  const nextMonth = addUtcMonths(month, 1);
  const endIso = `${nextMonth}-01T00:00:00.000Z`;
  const targetDir = await privateArchiveDirectory(outputDir);
  const generation = crypto.randomUUID();
  const dataFileName = `usage-charges-${generation}.ndjson.gz`;
  const dataFilePath = join(targetDir, dataFileName);
  const manifestPath = join(targetDir, "manifest.json");
  const tempManifestPath = join(targetDir, `.manifest-${generation}.json`);
  const generated = [dataFilePath, tempManifestPath];

  try {
    const manifestDoc = await db.begin("isolation level repeatable read read only", async (tx) => {
      const schemaVersion = await getSchemaVersion(tx);
      if (schemaVersion !== SCHEMA_VERSION) {
        throw new Error(
          `Schema version mismatch: expected ${SCHEMA_VERSION}, got ${String(schemaVersion)}`,
        );
      }
      const [snapshot] = await tx<{ exported_at: string; database_name: string }[]>`
        SELECT
          to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exported_at,
          current_database() AS database_name
      `;
      if (!snapshot) {
        throw new Error("Failed to read archive export snapshot metadata");
      }

      const orm = createDrizzle(tx);
      const chargeColumns = getTableColumns(usageCharges);
      const totals = new Map<SettlementCurrency, MutableCurrencyAggregate>();
      let rowCount = 0;

      async function* streamRows(): AsyncGenerator<string> {
        let cursor: { createdAt: string; id: string } | undefined;
        for (;;) {
          const rows = await orm
            .select({
              ...chargeColumns,
              pricingSnapshot: sql<PricingSnapshotSummary | null>`COALESCE(${pricingSnapshots.snapshot}, ${usageCharges.pricingSnapshot})`,
              createdAt: sql<string>`to_char(${usageCharges.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            })
            .from(usageCharges)
            .leftJoin(pricingSnapshots, eq(pricingSnapshots.id, usageCharges.pricingSnapshotId))
            .where(
              and(
                gte(usageCharges.createdAt, startIso),
                lt(usageCharges.createdAt, endIso),
                cursor
                  ? sql`(${usageCharges.createdAt}, ${usageCharges.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
                  : undefined,
              ),
            )
            .orderBy(asc(usageCharges.createdAt), asc(usageCharges.id))
            .limit(ARCHIVE_PAGE_SIZE);

          for (const row of rows) {
            const record = row as unknown as Record<string, unknown>;
            addRowToAggregates(totals, record);
            rowCount += 1;
            yield `${stringifyArchiveRow(record)}\n`;
          }

          if (rows.length < ARCHIVE_PAGE_SIZE) {
            return;
          }
          const last = rows.at(-1)!;
          cursor = { createdAt: last.createdAt, id: last.id };
        }
      }

      await pipeline(
        Readable.from(streamRows()),
        createGzip(),
        createWriteStream(dataFilePath, { flags: "wx", mode: 0o600 }),
      );

      const digest = await fileSha256(dataFilePath);
      const body: UsageChargesArchiveManifestBody = {
        month,
        schema_version: schemaVersion,
        exported_at: snapshot.exported_at,
        database: snapshot.database_name,
        file: dataFileName,
        rows: rowCount,
        file_sha256: digest,
        currency_aggregates: finalizeAggregates(totals),
      };
      return {
        ...body,
        manifest_sha256: computeManifestSha256(body),
      } satisfies UsageChargesArchiveManifest;
    });

    await writeFile(tempManifestPath, `${JSON.stringify(manifestDoc, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(tempManifestPath, manifestPath);
    return manifestPath;
  } catch (error) {
    await Promise.allSettled(generated.map((path) => rm(path, { force: true })));
    throw error;
  }
}

export async function verifyUsageChargesArchive(
  manifestPath: string,
): Promise<UsageChargesArchiveManifest> {
  const doc = (await Bun.file(manifestPath).json()) as Partial<UsageChargesArchiveManifest>;
  if (typeof doc.month !== "string" || !MONTH_PATTERN.test(doc.month)) {
    throw new Error("Invalid archive manifest month");
  }
  if (typeof doc.schema_version !== "number" || !Number.isInteger(doc.schema_version)) {
    throw new Error("Invalid archive manifest schema_version");
  }
  if (typeof doc.exported_at !== "string" || !Number.isFinite(Date.parse(doc.exported_at))) {
    throw new Error("Invalid archive manifest exported_at");
  }
  if (typeof doc.database !== "string" || doc.database.length === 0) {
    throw new Error("Archive manifest is missing database identity");
  }
  if (typeof doc.file !== "string" || !ARCHIVE_FILE_PATTERN.test(doc.file)) {
    throw new Error("Invalid archive manifest data filename");
  }
  if (typeof doc.rows !== "number" || !Number.isInteger(doc.rows) || doc.rows < 0) {
    throw new Error("Invalid archive manifest row count");
  }
  if (typeof doc.file_sha256 !== "string" || !SHA256_PATTERN.test(doc.file_sha256)) {
    throw new Error("Invalid archive manifest file_sha256");
  }
  if (typeof doc.manifest_sha256 !== "string" || !SHA256_PATTERN.test(doc.manifest_sha256)) {
    throw new Error("Invalid archive manifest manifest_sha256");
  }
  if (!Array.isArray(doc.currency_aggregates)) {
    throw new Error("Invalid archive manifest currency_aggregates");
  }

  const body: UsageChargesArchiveManifestBody = {
    month: doc.month,
    schema_version: doc.schema_version,
    exported_at: doc.exported_at,
    database: doc.database,
    file: doc.file,
    rows: doc.rows,
    file_sha256: doc.file_sha256,
    currency_aggregates: doc.currency_aggregates,
  };
  const expectedManifestSha = computeManifestSha256(body);
  if (expectedManifestSha !== doc.manifest_sha256) {
    throw new Error("Archive manifest SHA-256 mismatch");
  }

  const dataPath = join(dirname(manifestPath), doc.file);
  const actualFileSha = await fileSha256(dataPath);
  if (actualFileSha !== doc.file_sha256) {
    throw new Error("Archive data file SHA-256 mismatch");
  }

  const scanned = await scanArchivedChargesFile(dataPath, doc.month);
  if (scanned.rows !== doc.rows) {
    throw new Error("Archive data file row count mismatch");
  }
  if (JSON.stringify(scanned.currency_aggregates) !== JSON.stringify(doc.currency_aggregates)) {
    throw new Error("Archive per-currency aggregates mismatch");
  }

  return {
    ...body,
    manifest_sha256: doc.manifest_sha256,
  };
}

export async function dropArchivedUsageChargesMonth(
  db: SQL,
  manifestPath: string,
): Promise<DropArchivedUsageChargesMonthResult> {
  const verified = await verifyUsageChargesArchive(manifestPath);
  const nextMonth = addUtcMonths(verified.month, 1);
  const monthEndMs = Date.parse(`${nextMonth}-01T00:00:00.000Z`);
  const exportedAtMs = Date.parse(verified.exported_at);
  if (!Number.isFinite(exportedAtMs) || exportedAtMs < monthEndMs + POST_CLOSE_GRACE_MS) {
    throw new Error("Archive manifest was exported before the UTC month closed cleanly");
  }

  const invokeDrop = async (conn: SQL): Promise<DropArchivedUsageChargesMonthResult> => {
    await conn`SET LOCAL statement_timeout = '15min'`;
    const [row] = await conn<{ result: DropArchivedUsageChargesMonthResult | string }[]>`
      SELECT public.drop_archived_usage_charges_month(
        ${`${verified.month}-01`}::date,
        ${verified.database}::text,
        ${verified.exported_at}::timestamptz,
        ${verified.manifest_sha256}::text,
        ${verified.currency_aggregates}::jsonb
      ) AS result
    `;
    if (!row?.result) {
      throw new Error("drop_archived_usage_charges_month returned no result");
    }
    return typeof row.result === "string"
      ? (JSON.parse(row.result) as DropArchivedUsageChargesMonthResult)
      : row.result;
  };

  const inTransaction = typeof (db as { savepoint?: unknown }).savepoint === "function";
  return inTransaction ? invokeDrop(db) : db.begin(invokeDrop);
}

export async function prepareInferenceRequestLogsMonth(db: SQL, month: string): Promise<boolean> {
  if (!MONTH_PATTERN.test(month)) {
    throw new Error("Expected YYYY-MM month");
  }
  const [row] = await db<{ created: boolean }[]>`
    SELECT public.prepare_inference_request_logs_month(${`${month}-01`}::date) AS created
  `;
  return row?.created === true;
}

export async function ensureInferenceRequestLogPartitions(
  db: SQL,
  monthsAhead = 3,
): Promise<string[]> {
  if (!Number.isInteger(monthsAhead) || monthsAhead < 0 || monthsAhead > 24) {
    throw new RangeError("monthsAhead must be an integer between 0 and 24");
  }
  const [row] = await db<{ current_month: string }[]>`
    SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS current_month
  `;
  const currentMonth = row?.current_month;
  if (!currentMonth || !MONTH_PATTERN.test(currentMonth)) {
    throw new Error("Failed to determine current UTC month from PostgreSQL");
  }
  const ensured: string[] = [];
  for (let offset = 0; offset <= monthsAhead; offset++) {
    const month = addUtcMonths(currentMonth, offset);
    await prepareInferenceRequestLogsMonth(db, month);
    ensured.push(month);
  }
  return ensured;
}

export async function dropExpiredInferenceRequestLogPartitions(
  db: SQL,
  retentionDays = 30,
): Promise<string[]> {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new RangeError("retentionDays must be an integer between 1 and 3650");
  }
  const [row] = await db<{ dropped: string[] | null }[]>`
    SELECT public.drop_expired_inference_request_logs_partitions(${retentionDays}::integer) AS dropped
  `;
  return Array.isArray(row?.dropped) ? row.dropped : [];
}
