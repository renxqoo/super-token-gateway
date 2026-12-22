import type { InvoiceView } from "@gateway/contracts";
import type { InvoiceStatus } from "@gateway/db";
import type { SQL } from "bun";
import { sanitizeHttpUrl } from "./adapters/http.ts";
import { type StrRow, UUID_RE } from "./db-locks.ts";
import { type PR, type R, failPayment as fail } from "./types.ts";

const CSV_QUOTE_RE = /[,"\r\n]/;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const INV_HEADERS =
  "invoice_number,payment_order_id,status,currency,amount_cents,amount_formatted,issued_at,legal_name,tax_id,email,country,external_pdf_url".split(
    ",",
  );
const USAGE_COLS =
  "id,request_id,created_at,model_id,api_key_id,operation,status,input_tokens,output_tokens,cache_read_tokens,reasoning_tokens,customer_currency,customer_cost_atoms,sub_deducted_atoms,grant_deducted_atoms,cash_deducted_atoms,refunded_atoms,latency_ms,error_code".split(
    ",",
  );
const INV_SELECT = `id, organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url, to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS issued_at`;

function isFormulaCell(s: string): boolean {
  if (!s.length) return false;
  if (s[0] === "\t" || s[0] === "\n" || s[0] === "\r") return true;
  let i = 0;
  while (i < s.length && (s.charCodeAt(i) <= 32 || s.charCodeAt(i) === 127 || /\s/.test(s[i]!)))
    i++;
  return "=+-@".includes(s[i] ?? "\0");
}

export type CsvCellValue = string | number | bigint | null | undefined;
export function sanitizeCsvCell(v: CsvCellValue): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  const safe = isFormulaCell(s) ? `'${s}` : s;
  return CSV_QUOTE_RE.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export const formatCsvDocument = (
  h: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
) => `${[h, ...rows].map((r) => r.map(sanitizeCsvCell).join(",")).join("\r\n")}\r\n`;

function validateWindow(from?: string, to?: string, maxDays = 366, required = false) {
  if (required && (!from || !to)) fail("INVALID_DATE_RANGE", "from and to required");
  const [f, t] = [from ? Date.parse(from) : null, to ? Date.parse(to) : null];
  if ((from && !Number.isFinite(f)) || (to && !Number.isFinite(t)))
    fail("INVALID_DATE_RANGE", "Invalid ISO timestamp");
  if (f !== null && t !== null && (f > t || t - f > maxDays * 86_400_000))
    fail("INVALID_DATE_RANGE", f > t ? "from must not exceed to" : `Range exceeds ${maxDays} days`);
  const iso = (m: number | null) => (m !== null ? new Date(m).toISOString() : null);
  return [iso(f), iso(t)] as const;
}

type InvR = Omit<InvoiceView, "billing_profile"> & {
  billing_profile: Record<string, unknown> | string;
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

export type ListInvoicesParams = PR<
  "organizationId" | "from" | "to" | "beforeIssuedAt" | "beforeId",
  string
> & {
  status?: InvoiceStatus | undefined;
  limit?: number | undefined;
};
export type ExportInvoicesCsvParams = Pick<
  ListInvoicesParams,
  "organizationId" | "status" | "from" | "to"
> & {
  maxRows?: number | undefined;
};
export type ExportUsageChargesCsvParams = R<"organizationId" | "from" | "to", string> & {
  maxRows?: number | undefined;
};

async function queryInvoices(db: SQL, p: ListInvoicesParams, maxLimit: number) {
  if (p.organizationId !== undefined && !UUID_RE.test(p.organizationId))
    fail("INVALID_CURSOR", "Invalid organizationId");
  if ((p.beforeIssuedAt === undefined) !== (p.beforeId === undefined))
    fail("INVALID_CURSOR", "Cursor fields must pair");
  let beforeIso: string | null = null;
  if (p.beforeIssuedAt !== undefined && p.beforeId !== undefined) {
    const ms = Date.parse(p.beforeIssuedAt);
    if (!ISO_TS_RE.test(p.beforeIssuedAt) || !Number.isFinite(ms))
      fail("INVALID_CURSOR", "Invalid beforeIssuedAt");
    if (!UUID_RE.test(p.beforeId)) fail("INVALID_CURSOR", "Invalid beforeId");
    beforeIso = new Date(ms).toISOString();
  }
  const [fromIso, toIso] = validateWindow(p.from, p.to, 366, false);
  const lim = Math.min(maxLimit, Math.max(1, Math.trunc(p.limit ?? 50)));
  const args = [
    p.organizationId ?? null,
    p.status ?? null,
    fromIso,
    toIso,
    beforeIso,
    p.beforeId ?? null,
    lim,
  ];
  const q = `SELECT ${INV_SELECT} FROM public.invoices WHERE ($1::uuid IS NULL OR organization_id = $1::uuid) AND ($2::text IS NULL OR status = $2::text) AND ($3::timestamptz IS NULL OR issued_at >= $3::timestamptz) AND ($4::timestamptz IS NULL OR issued_at <= $4::timestamptz) AND ($5::timestamptz IS NULL OR (issued_at, id) < ($5::timestamptz, $6::uuid)) ORDER BY issued_at DESC, id DESC LIMIT $7`;
  return (await db.unsafe<InvR[]>(q, args)).map(mapInv);
}

export async function getInvoice(
  db: SQL,
  p: { invoiceId: string; organizationId?: string | undefined },
) {
  if (!UUID_RE.test(p.invoiceId) || (p.organizationId && !UUID_RE.test(p.organizationId)))
    fail("INVALID_UUID", "Invalid UUID");
  const q = `SELECT ${INV_SELECT} FROM public.invoices WHERE id = $1::uuid AND ($2::uuid IS NULL OR organization_id = $2::uuid)`;
  const [row] = await db.unsafe<InvR[]>(q, [p.invoiceId, p.organizationId ?? null]);
  return row ? mapInv(row) : fail("INVOICE_NOT_FOUND", "Invoice not found", 404);
}

export const listInvoices = (db: SQL, p: ListInvoicesParams = {}) => queryInvoices(db, p, 200);

type OrgBillingProfileRow = {
  legal_name: string;
  tax_id: string | null;
  billing_email: string | null;
  address_line1: string | null;
  city: string | null;
  country: string | null;
};

export async function loadOrgBillingProfileSnapshotInTx(
  tx: SQL,
  organizationId: string,
): Promise<Record<string, unknown>> {
  const [row] = await tx<OrgBillingProfileRow[]>`
    SELECT legal_name, tax_id, billing_email, address_line1, city, country
    FROM public.org_billing_profiles
    WHERE organization_id = ${organizationId}::uuid
  `;
  if (!row) return {};
  return {
    ...(row.legal_name ? { legal_name: row.legal_name } : {}),
    ...(row.tax_id ? { tax_id: row.tax_id } : {}),
    ...(row.billing_email ? { billing_email: row.billing_email, email: row.billing_email } : {}),
    ...(row.address_line1 ? { address_line1: row.address_line1 } : {}),
    ...(row.city ? { city: row.city } : {}),
    ...(row.country ? { country: row.country } : {}),
  };
}

export async function issueInvoiceInTx(
  tx: SQL,
  o: {
    readonly id: string;
    readonly organization_id: string;
    readonly fiat_currency: string;
    readonly fiat_amount_cents: number;
  },
  ym: string,
  explicitProfile?: Record<string, unknown> | undefined,
  pdfUrl?: string | undefined,
): Promise<string> {
  const stored = await loadOrgBillingProfileSnapshotInTx(tx, o.organization_id);
  const profile: Record<string, unknown> = explicitProfile
    ? { ...stored, ...explicitProfile }
    : { ...stored };
  const hex = o.id.replace(/-/g, "").toUpperCase();
  let invNo = `INV-${ym}-${hex.slice(0, 8)}`;
  const [col]: StrRow<"payment_order_id">[] =
    await tx`SELECT payment_order_id FROM public.invoices WHERE invoice_number = ${invNo}`;
  if (col && col.payment_order_id !== o.id) invNo = `INV-${ym}-${hex.slice(-12)}`;
  const [ins]: StrRow<"id">[] =
    await tx`INSERT INTO public.invoices (organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url) VALUES (${o.organization_id}::uuid, ${o.id}::uuid, ${invNo}, ${o.fiat_currency}, ${o.fiat_amount_cents}, 'ISSUED', ${tx.json(profile)}, ${sanitizeHttpUrl(pdfUrl) ?? null}) ON CONFLICT (payment_order_id) DO NOTHING RETURNING id`;
  if (ins) return ins.id;
  const [ex]: StrRow<"id">[] =
    await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${o.id}::uuid`;
  return ex!.id;
}

export async function exportInvoicesCsv(db: SQL, p: ExportInvoicesCsvParams = {}): Promise<string> {
  const list = await queryInvoices(db, { ...p, limit: p.maxRows ?? 5_000 }, 10_000);
  const rows = list.map((v) => [
    v.invoice_number,
    v.payment_order_id,
    v.status,
    v.currency,
    v.amount_cents,
    fmtCents(v.amount_cents),
    v.issued_at,
    pStr(v.billing_profile, "legal_name"),
    pStr(v.billing_profile, "tax_id"),
    pStr(v.billing_profile, "email") || pStr(v.billing_profile, "billing_email"),
    pStr(v.billing_profile, "country"),
    v.external_pdf_url ?? "",
  ]);
  return formatCsvDocument(INV_HEADERS, rows);
}

export async function exportUsageChargesCsv(
  db: SQL,
  p: ExportUsageChargesCsvParams,
): Promise<string> {
  if (!UUID_RE.test(p.organizationId)) fail("INVALID_UUID", "Invalid organizationId");
  const [fromIso, toIso] = validateWindow(p.from, p.to, 93, true);
  const lim = Math.min(50_000, Math.max(1, Math.trunc(p.maxRows ?? 10_000)));
  const rows: Record<string, CsvCellValue>[] =
    await db`SELECT id, request_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at, model_id, api_key_id, operation, status, input_tokens::text, output_tokens::text, cache_read_tokens::text, reasoning_tokens::text, customer_currency, customer_cost_atoms::text, sub_deducted_atoms::text, grant_deducted_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, latency_ms, error_code FROM public.usage_charges WHERE organization_id = ${p.organizationId}::uuid AND created_at >= ${fromIso!}::timestamptz AND created_at <= ${toIso!}::timestamptz ORDER BY created_at DESC, id DESC LIMIT ${lim}`;
  return formatCsvDocument(
    USAGE_COLS,
    rows.map((r) => USAGE_COLS.map((k) => r[k] ?? "")),
  );
}
