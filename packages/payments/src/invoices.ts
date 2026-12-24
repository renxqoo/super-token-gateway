import type { InvoiceView } from "@gateway/contracts";
import type { InvoiceStatus } from "@gateway/db";
import type { SQL } from "bun";
import { formatMinorUnitsToDecimal, sanitizeHttpUrl } from "./adapters/http.ts";
import { UUID_PATTERN } from "./db-locks.ts";
import { failPayment } from "./types.ts";

const CSV_QUOTE_PATTERN = /[,"\r\n]/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const INVOICE_CSV_HEADERS = [
  "invoice_number",
  "payment_order_id",
  "status",
  "currency",
  "amount_cents",
  "amount_formatted",
  "issued_at",
  "legal_name",
  "tax_id",
  "email",
  "country",
  "external_pdf_url",
];
const USAGE_CHARGE_CSV_COLUMNS = [
  "id",
  "request_id",
  "created_at",
  "model_id",
  "api_key_id",
  "operation",
  "status",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "reasoning_tokens",
  "customer_currency",
  "customer_cost_atoms",
  "sub_deducted_atoms",
  "grant_deducted_atoms",
  "cash_deducted_atoms",
  "refunded_atoms",
  "latency_ms",
  "error_code",
];
const INVOICE_SELECT_COLUMNS = `id, organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url, to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS issued_at`;
const INVOICE_CSV_SELECT_COLUMNS = `i.id, i.organization_id, i.payment_order_id, i.invoice_number, i.currency, i.amount_cents, i.status, i.billing_profile, i.external_pdf_url, to_char(i.issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS issued_at, COALESCE(c.minor_digits, 2)::int AS minor_digits`;

function isFormulaCell(text: string): boolean {
  if (text.length === 0) return false;
  if (text[0] === "\t" || text[0] === "\n" || text[0] === "\r") return true;
  let index = 0;
  while (
    index < text.length &&
    (text.charCodeAt(index) <= 32 || text.charCodeAt(index) === 127 || /\s/.test(text[index]!))
  ) {
    index += 1;
  }
  return "=+-@".includes(text[index] ?? "\0");
}

export type CsvCellValue = string | number | bigint | null | undefined;

export function sanitizeCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  const safe = isFormulaCell(text) ? `'${text}` : text;
  return CSV_QUOTE_PATTERN.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function formatCsvDocument(
  headers: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
): string {
  return `${[headers, ...rows].map((row) => row.map(sanitizeCsvCell).join(",")).join("\r\n")}\r\n`;
}

function validateDateWindow(
  from?: string,
  to?: string,
  maxDays = 366,
  required = false,
): readonly [string | null, string | null] {
  if (required && (!from || !to)) failPayment("INVALID_DATE_RANGE", "from and to required");
  const fromMs = from ? Date.parse(from) : null;
  const toMs = to ? Date.parse(to) : null;
  if ((from && !Number.isFinite(fromMs)) || (to && !Number.isFinite(toMs))) {
    failPayment("INVALID_DATE_RANGE", "Invalid ISO timestamp");
  }
  if (fromMs !== null && toMs !== null && (fromMs > toMs || toMs - fromMs > maxDays * 86_400_000)) {
    failPayment(
      "INVALID_DATE_RANGE",
      fromMs > toMs ? "from must not exceed to" : `Range exceeds ${maxDays} days`,
    );
  }
  const toNormalizedIso = (raw: string | undefined, ms: number | null) =>
    ms !== null
      ? raw && ISO_TIMESTAMP_PATTERN.test(raw)
        ? raw
        : new Date(ms).toISOString()
      : null;
  return [toNormalizedIso(from, fromMs), toNormalizedIso(to, toMs)] as const;
}

type InvoiceRow = Omit<InvoiceView, "billing_profile"> & {
  billing_profile: Record<string, unknown> | string;
};
type InvoiceCsvRow = InvoiceRow & { minor_digits?: number | string | null | undefined };

function mapInvoiceRow(row: InvoiceRow): InvoiceView {
  return {
    id: row.id,
    organization_id: row.organization_id,
    payment_order_id: row.payment_order_id,
    invoice_number: row.invoice_number,
    currency: row.currency,
    amount_cents: row.amount_cents,
    status: row.status,
    billing_profile:
      typeof row.billing_profile === "string"
        ? (JSON.parse(row.billing_profile) as Record<string, unknown>)
        : row.billing_profile,
    external_pdf_url: row.external_pdf_url,
    issued_at: row.issued_at,
  };
}

function readProfileString(profile: Record<string, unknown>, key: string): string {
  const value = profile[key];
  return typeof value === "string" ? value : "";
}

export type ListInvoicesParams = {
  organizationId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  beforeIssuedAt?: string | undefined;
  beforeId?: string | undefined;
  status?: InvoiceStatus | undefined;
  limit?: number | undefined;
};

export type ExportInvoicesCsvParams = Pick<
  ListInvoicesParams,
  "organizationId" | "status" | "from" | "to"
> & {
  maxRows?: number | undefined;
};

export type ExportUsageChargesCsvParams = {
  organizationId: string;
  from: string;
  to: string;
  maxRows?: number | undefined;
};

function buildInvoiceQueryArgs(params: ListInvoicesParams, maxLimit: number): unknown[] {
  if (params.organizationId !== undefined && !UUID_PATTERN.test(params.organizationId)) {
    failPayment("INVALID_CURSOR", "Invalid organizationId");
  }
  if ((params.beforeIssuedAt === undefined) !== (params.beforeId === undefined)) {
    failPayment("INVALID_CURSOR", "Cursor fields must pair");
  }
  let beforeIso: string | null = null;
  if (params.beforeIssuedAt !== undefined && params.beforeId !== undefined) {
    const parsedMs = Date.parse(params.beforeIssuedAt);
    if (!ISO_TIMESTAMP_PATTERN.test(params.beforeIssuedAt) || !Number.isFinite(parsedMs)) {
      failPayment("INVALID_CURSOR", "Invalid beforeIssuedAt");
    }
    if (!UUID_PATTERN.test(params.beforeId)) failPayment("INVALID_CURSOR", "Invalid beforeId");
    beforeIso = params.beforeIssuedAt;
  }
  const [fromIso, toIso] = validateDateWindow(params.from, params.to, 366, false);
  const limit = Math.min(maxLimit, Math.max(1, Math.trunc(params.limit ?? 50)));
  return [
    params.organizationId ?? null,
    params.status ?? null,
    fromIso,
    toIso,
    beforeIso,
    params.beforeId ?? null,
    limit,
  ];
}

async function queryInvoices(
  db: SQL,
  params: ListInvoicesParams,
  maxLimit: number,
): Promise<InvoiceView[]> {
  const args = buildInvoiceQueryArgs(params, maxLimit);
  const query = `SELECT ${INVOICE_SELECT_COLUMNS} FROM public.invoices WHERE ($1::uuid IS NULL OR organization_id = $1::uuid) AND ($2::text IS NULL OR status = $2::text) AND ($3::timestamptz IS NULL OR issued_at >= $3::timestamptz) AND ($4::timestamptz IS NULL OR issued_at <= $4::timestamptz) AND ($5::timestamptz IS NULL OR (issued_at, id) < ($5::timestamptz, $6::uuid)) ORDER BY issued_at DESC, id DESC LIMIT $7`;
  return (await db.unsafe<InvoiceRow[]>(query, args)).map(mapInvoiceRow);
}

export async function getInvoice(
  db: SQL,
  params: { invoiceId: string; organizationId?: string | undefined },
): Promise<InvoiceView> {
  if (
    !UUID_PATTERN.test(params.invoiceId) ||
    (params.organizationId && !UUID_PATTERN.test(params.organizationId))
  ) {
    failPayment("INVALID_UUID", "Invalid UUID");
  }
  const query = `SELECT ${INVOICE_SELECT_COLUMNS} FROM public.invoices WHERE id = $1::uuid AND ($2::uuid IS NULL OR organization_id = $2::uuid)`;
  const [row] = await db.unsafe<InvoiceRow[]>(query, [
    params.invoiceId,
    params.organizationId ?? null,
  ]);
  return row ? mapInvoiceRow(row) : failPayment("INVOICE_NOT_FOUND", "Invoice not found", 404);
}

export function listInvoices(db: SQL, params: ListInvoicesParams = {}): Promise<InvoiceView[]> {
  return queryInvoices(db, params, 200);
}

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
  order: {
    readonly id: string;
    readonly organization_id: string;
    readonly fiat_currency: string;
    readonly fiat_amount_cents: number;
  },
  yearMonth: string,
  explicitProfile?: Record<string, unknown> | undefined,
  pdfUrl?: string | undefined,
): Promise<string> {
  const storedProfile = await loadOrgBillingProfileSnapshotInTx(tx, order.organization_id);
  const profile: Record<string, unknown> = explicitProfile
    ? { ...storedProfile, ...explicitProfile }
    : { ...storedProfile };
  const hexOrderId = order.id.replace(/-/g, "").toUpperCase();
  let invoiceNumber = `INV-${yearMonth}-${hexOrderId.slice(0, 8)}`;
  const [collision]: { payment_order_id: string }[] =
    await tx`SELECT payment_order_id FROM public.invoices WHERE invoice_number = ${invoiceNumber}`;
  if (collision && collision.payment_order_id !== order.id) {
    invoiceNumber = `INV-${yearMonth}-${hexOrderId.slice(-12)}`;
  }
  const [inserted]: { id: string }[] =
    await tx`INSERT INTO public.invoices (organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url) VALUES (${order.organization_id}::uuid, ${order.id}::uuid, ${invoiceNumber}, ${order.fiat_currency}, ${order.fiat_amount_cents}, 'ISSUED', ${tx.json(profile)}, ${sanitizeHttpUrl(pdfUrl) ?? null}) ON CONFLICT (payment_order_id) DO NOTHING RETURNING id`;
  if (inserted) return inserted.id;
  const [existing]: { id: string }[] =
    await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${order.id}::uuid`;
  return existing!.id;
}

export async function exportInvoicesCsv(
  db: SQL,
  params: ExportInvoicesCsvParams = {},
): Promise<string> {
  const args = buildInvoiceQueryArgs({ ...params, limit: params.maxRows ?? 5_000 }, 10_000);
  const query = `SELECT ${INVOICE_CSV_SELECT_COLUMNS} FROM public.invoices i LEFT JOIN public.currencies c ON c.code = i.currency WHERE ($1::uuid IS NULL OR i.organization_id = $1::uuid) AND ($2::text IS NULL OR i.status = $2::text) AND ($3::timestamptz IS NULL OR i.issued_at >= $3::timestamptz) AND ($4::timestamptz IS NULL OR i.issued_at <= $4::timestamptz) AND ($5::timestamptz IS NULL OR (i.issued_at, i.id) < ($5::timestamptz, $6::uuid)) ORDER BY i.issued_at DESC, i.id DESC LIMIT $7`;
  const rowsList = await db.unsafe<InvoiceCsvRow[]>(query, args);
  const csvRows = rowsList.map((rawRow) => {
    const view = mapInvoiceRow(rawRow);
    const minorDigits =
      rawRow.minor_digits !== null && rawRow.minor_digits !== undefined
        ? Number(rawRow.minor_digits)
        : 2;
    return [
      view.invoice_number,
      view.payment_order_id,
      view.status,
      view.currency,
      view.amount_cents,
      formatMinorUnitsToDecimal(view.amount_cents, minorDigits),
      view.issued_at,
      readProfileString(view.billing_profile, "legal_name"),
      readProfileString(view.billing_profile, "tax_id"),
      readProfileString(view.billing_profile, "email") ||
        readProfileString(view.billing_profile, "billing_email"),
      readProfileString(view.billing_profile, "country"),
      view.external_pdf_url ?? "",
    ];
  });
  return formatCsvDocument(INVOICE_CSV_HEADERS, csvRows);
}

export async function exportUsageChargesCsv(
  db: SQL,
  params: ExportUsageChargesCsvParams,
): Promise<string> {
  if (!UUID_PATTERN.test(params.organizationId)) {
    failPayment("INVALID_UUID", "Invalid organizationId");
  }
  const [fromIso, toIso] = validateDateWindow(params.from, params.to, 93, true);
  const limit = Math.min(50_000, Math.max(1, Math.trunc(params.maxRows ?? 10_000)));
  const rows: Record<string, CsvCellValue>[] =
    await db`SELECT id, request_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at, model_id, api_key_id, operation, status, input_tokens::text, output_tokens::text, cache_read_tokens::text, reasoning_tokens::text, customer_currency, customer_cost_atoms::text, sub_deducted_atoms::text, grant_deducted_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, latency_ms, error_code FROM public.usage_charges WHERE organization_id = ${params.organizationId}::uuid AND created_at >= ${fromIso!}::timestamptz AND created_at <= ${toIso!}::timestamptz ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
  return formatCsvDocument(
    USAGE_CHARGE_CSV_COLUMNS,
    rows.map((row) => USAGE_CHARGE_CSV_COLUMNS.map((column) => row[column] ?? "")),
  );
}
