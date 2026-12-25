import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { and, asc, eq, getTableColumns, gte, lt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { SCHEMA_VERSION, getSchemaVersion } from "./migrate.ts";
import {
  type MutableCurrencyAggregate,
  type UsageChargesArchiveManifest,
  type UsageChargesArchiveManifestBody,
  type UsageChargesCurrencyAggregate,
  addRowToAggregates,
  computeManifestSha256,
  fileSha256,
  finalizeAggregates,
  privateArchiveDirectory,
  scanArchivedChargesFile,
  stringifyArchiveRow,
} from "./partitions-archive-io.ts";
import { MONTH_PATTERN, addUtcMonths } from "./partitions-lifecycle.ts";
import {
  type PricingSnapshotSummary,
  createDrizzle,
  pricingSnapshots,
  usageCharges,
} from "./schema/index.ts";

export type { UsageChargesArchiveManifest, UsageChargesCurrencyAggregate };

const ARCHIVE_FILE_PATTERN = /^usage-charges-[0-9a-f-]+\.ndjson\.gz$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ARCHIVE_PAGE_SIZE = 1000;
const POST_CLOSE_GRACE_MS = 60_000;

export type DropArchivedUsageChargesMonthResult = {
  dropped: boolean;
  partition: string;
  month: string;
  reason?: string | undefined;
  charge_rows?: number | undefined;
  currencies?: UsageChargesCurrencyAggregate[] | undefined;
};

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
      await tx`SET LOCAL statement_timeout = '15min'`;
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

      const hasher = createHash("sha256");
      const hashTransform = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          hasher.update(chunk);
          callback(null, chunk);
        },
      });

      await pipeline(
        Readable.from(streamRows()),
        createGzip(),
        hashTransform,
        createWriteStream(dataFilePath, { flags: "wx", mode: 0o600 }),
      );

      const digest = hasher.digest("hex");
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
