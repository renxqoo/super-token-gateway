import type { InvoiceView } from "@gateway/contracts";
import type { FiatCurrency, InvoiceStatus } from "@gateway/db";
import type { SQL } from "bun";
import type { StrRow } from "./db-locks.ts";
import { failPayment } from "./types.ts";

const FORMULA_RE = /^[=+\-@\t\r]/;
const CSV_QUOTE_RE = /[,"\r\n]/;
const INV_HEADERS =
  "invoice_number,payment_order_id,status,currency,amount_cents,amount_formatted,issued_at,legal_name,tax_id,email,country,external_pdf_url".split(
    ",",
  );
const USAGE_COLS =
  "id,request_id,created_at,model_id,api_key_id,operation,status,input_tokens,output_tokens,cache_read_tokens,reasoning_tokens,customer_currency,customer_cost_atoms,sub_deducted_atoms,grant_deducted_atoms,cash_deducted_atoms,refunded_atoms,latency_ms,error_code".split(
    ",",
  );
const INV_SELECT = `id, organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url, to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS issued_at`;

export type CsvCellValue = string | number | bigint | null | undefined;
export function sanitizeCsvCell(v: CsvCellValue): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  const safe = FORMULA_RE.test(s) ? `'${s}` : s;
  return CSV_QUOTE_RE.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export function formatCsvDocument(
  headers: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
): string {
  return `${[headers, ...rows].map((r) => r.map(sanitizeCsvCell).join(",")).join("\r\n")}\r\n`;
}

function validateWindow(from?: string, to?: string, maxDays = 366, required = false) {
  if (required && (!from || !to))
    failPayment("INVALID_DATE_RANGE", "from and to timestamps required");
  const fMs = from ? Date.parse(from) : null;
  const tMs = to ? Date.parse(to) : null;
  if ((from && !Number.isFinite(fMs)) || (to && !Number.isFinite(tMs)))
    failPayment("INVALID_DATE_RANGE", "Invalid ISO timestamp");
  if (fMs !== null && tMs !== null) {
    if (fMs > tMs) failPayment("INVALID_DATE_RANGE", "from must not exceed to");
    if (tMs - fMs > maxDays * 86_400_000)
      failPayment("INVALID_DATE_RANGE", `Range exceeds ${maxDays} days`);
  }
  return {
    fromIso: fMs !== null ? new Date(fMs).toISOString() : null,
    toIso: tMs !== null ? new Date(tMs).toISOString() : null,
  };
}

type InvR = StrRow<
  "id" | "organization_id" | "payment_order_id" | "invoice_number" | "issued_at"
> & {
  currency: FiatCurrency;
  amount_cents: number;
  status: InvoiceStatus;
  billing_profile: Record<string, unknown> | string;
  external_pdf_url: string | null;
};

const mapInv = (r: InvR): InvoiceView => ({
  ...r,
  billing_profile:
    typeof r.billing_profile === "string"
      ? (JSON.parse(r.billing_profile) as Record<string, unknown>)
      : r.billing_profile,
});
const fmtCents = (c: number) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;
const pStr = (p: Record<string, unknown>, k: string) => (typeof p[k] === "string" ? p[k] : "");

export type ListInvoicesParams = {
  organizationId?: string | undefined;
  status?: InvoiceStatus | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  beforeIssuedAt?: string | undefined;
  beforeId?: string | undefined;
};
export type ExportInvoicesCsvParams = Pick<ListInvoicesParams, "organizationId" | "from" | "to"> & {
  maxRows?: number | undefined;
};
export type ExportUsageChargesCsvParams = {
  organizationId: string;
  from: string;
  to: string;
  maxRows?: number | undefined;
};

async function queryInvoices(
  db: SQL,
  p: ListInvoicesParams,
  maxLimit: number,
): Promise<InvoiceView[]> {
  if ((p.beforeIssuedAt === undefined) !== (p.beforeId === undefined))
    failPayment("INVALID_CURSOR", "beforeIssuedAt and beforeId must be provided together");
  const { fromIso, toIso } = validateWindow(p.from, p.to, 366, false);
  const lim = Math.min(maxLimit, Math.max(1, Math.trunc(p.limit ?? 50)));
  const rows: InvR[] = await db.unsafe(
    `SELECT ${INV_SELECT} FROM public.invoices WHERE ($1::uuid IS NULL OR organization_id = $1::uuid) AND ($2::text IS NULL OR status = $2::text) AND ($3::timestamptz IS NULL OR issued_at >= $3::timestamptz) AND ($4::timestamptz IS NULL OR issued_at <= $4::timestamptz) AND ($5::timestamptz IS NULL OR (issued_at, id) < ($5::timestamptz, $6::uuid)) ORDER BY issued_at DESC, id DESC LIMIT $7`,
    [
      p.organizationId ?? null,
      p.status ?? null,
      fromIso,
      toIso,
      p.beforeIssuedAt ?? null,
      p.beforeId ?? null,
      lim,
    ],
  );
  return rows.map(mapInv);
}

export async function getInvoice(
  db: SQL,
  p: { invoiceId: string; organizationId?: string | undefined },
): Promise<InvoiceView> {
  const rows: InvR[] = await db.unsafe(
    `SELECT ${INV_SELECT} FROM public.invoices WHERE id = $1::uuid AND ($2::uuid IS NULL OR organization_id = $2::uuid)`,
    [p.invoiceId, p.organizationId ?? null],
  );
  if (!rows[0]) failPayment("INVOICE_NOT_FOUND", "Invoice not found", 404);
  return mapInv(rows[0]);
}

export const listInvoices = (db: SQL, p: ListInvoicesParams = {}) => queryInvoices(db, p, 200);

export async function exportInvoicesCsv(db: SQL, p: ExportInvoicesCsvParams = {}): Promise<string> {
  const list = await queryInvoices(db, { ...p, limit: p.maxRows ?? 5_000 }, 10_000);
  const profKeys = ["legal_name", "tax_id", "email", "country"] as const;
  return formatCsvDocument(
    INV_HEADERS,
    list.map((v) => [
      v.invoice_number,
      v.payment_order_id,
      v.status,
      v.currency,
      v.amount_cents,
      fmtCents(v.amount_cents),
      v.issued_at,
      ...profKeys.map((k) => pStr(v.billing_profile, k)),
      v.external_pdf_url ?? "",
    ]),
  );
}

export async function exportUsageChargesCsv(
  db: SQL,
  p: ExportUsageChargesCsvParams,
): Promise<string> {
  const { fromIso, toIso } = validateWindow(p.from, p.to, 93, true);
  const lim = Math.min(50_000, Math.max(1, Math.trunc(p.maxRows ?? 10_000)));
  const rows: Record<string, CsvCellValue>[] =
    await db`SELECT id, request_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at, model_id, api_key_id, operation, status, input_tokens::text, output_tokens::text, cache_read_tokens::text, reasoning_tokens::text, customer_currency, customer_cost_atoms::text, sub_deducted_atoms::text, grant_deducted_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, latency_ms, error_code FROM public.usage_charges WHERE organization_id = ${p.organizationId}::uuid AND created_at >= ${fromIso!}::timestamptz AND created_at <= ${toIso!}::timestamptz ORDER BY created_at DESC, id DESC LIMIT ${lim}`;
  return formatCsvDocument(
    USAGE_COLS,
    rows.map((r) => USAGE_COLS.map((k) => r[k] ?? "")),
  );
}
