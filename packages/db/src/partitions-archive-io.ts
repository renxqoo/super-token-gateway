import { type SettlementCurrency, isSettlementCurrency } from "@gateway/kernel";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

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

export type UsageChargesArchiveManifestBody = {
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

export type MutableCurrencyAggregate = {
  charge_rows: number;
  total_customer_cost_atoms: bigint;
  total_sub_deducted_atoms: bigint;
  total_grant_deducted_atoms: bigint;
  total_cash_deducted_atoms: bigint;
  total_refunded_atoms: bigint;
  total_supplier_cost_usd_atoms: bigint;
};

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

export function finalizeAggregates(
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

export function computeManifestSha256(body: UsageChargesArchiveManifestBody): string {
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

export function stringifyArchiveRow(row: Record<string, unknown>): string {
  return JSON.stringify(row, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

export async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function privateArchiveDirectory(directory: string): Promise<string> {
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

export function addRowToAggregates(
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

export async function scanArchivedChargesFile(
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
