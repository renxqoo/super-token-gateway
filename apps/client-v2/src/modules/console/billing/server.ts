import 'server-only';
export { createPaymentService } from './create-payment-service.server';
export { createTopupPreviewService } from './create-topup-preview-service.server';
export { createStripeService } from './create-stripe-service.server';
import { asText, atomsToMicroCredits, safeBigInt } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import {
  readConsoleAccountContext,
  runConsoleQuery,
  type ConsoleOwner,
  type ConsoleRequest,
} from '../service/server';
import type { ConsoleQueryInitial } from '../account/query';
import { isRecord, isSafeIntegerInRange } from '../../../lib/validation';
import type {
  WalletBalance,
  WalletLedgerEntry,
  WalletLedgerInput,
  WalletLedgerPage,
} from './wallet-contract';
export type {
  WalletBalance,
  WalletLedgerEntry,
  WalletLedgerInput,
  WalletLedgerPage,
} from './wallet-contract';

export interface ConsoleInvoiceItem {
  id: string;
  invoiceNumber: string | null;
  company: string;
  taxId: string;
  billingEmail: string;
  orderId: string;
  amountMinor: string;
  currency: string;
  createdAt: string | null;
  state: string | null;
  pdfUrl: string | null;
  rejectionReason: string | null;
}

export interface CreateInvoiceInput {
  legalName: string;
  taxId?: string;
  billingEmail?: string;
  orderId?: string;
  amountMinor?: number;
  currency?: string;
}

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapTransactionEvent(kind: unknown): WalletLedgerEntry['event'] {
  const k = asText(kind).toUpperCase();
  if (k === 'CREDIT' || k === 'REFUND') return 'credit';
  if (k === 'HOLD' || k === 'RESERVE') return 'reserve';
  if (k === 'RELEASE') return 'release';
  return 'settle';
}

function readDataArray(raw: unknown): unknown[] {
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.items)) return raw.items;
  return Array.isArray(raw.data) ? raw.data : [];
}

function mapInvoiceRow(
  row: Record<string, unknown>,
  defaults?: { legalName?: string; createdAt?: string; state?: string; amountMinor?: string },
): ConsoleInvoiceItem {
  const id = asText(row.id);
  return {
    id,
    invoiceNumber: typeof row.invoice_number === 'string' ? row.invoice_number : null,
    company: asText(row.legal_name, defaults?.legalName ?? ''),
    taxId: asText(row.tax_id),
    billingEmail: asText(row.billing_email),
    orderId: typeof row.point_order_id === 'string' ? row.point_order_id : id,
    amountMinor: asText(row.amount_minor, defaults?.amountMinor ?? '0'),
    currency: asText(row.currency, 'USD'),
    createdAt: typeof row.created_at === 'string' ? row.created_at : (defaults?.createdAt ?? null),
    state: typeof row.status === 'string' ? row.status : (defaults?.state ?? null),
    pdfUrl: typeof row.pdf_url === 'string' ? row.pdf_url : null,
    rejectionReason: typeof row.rejection_reason === 'string' ? row.rejection_reason : null,
  };
}

async function fetchWallet(request: ConsoleRequest): Promise<AuthResult<WalletBalance>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/wallet`,
  });
  if (!res.ok) return res;
  if (!isRecord(res.data)) return { ok: false, error: { kind: 'invalid-response' } };
  const availableAtoms = asText(
    res.data.available_atoms ?? res.data.balance_atoms ?? res.data.cash_atoms,
    '0',
  );
  return {
    ok: true,
    data: {
      userId: ctx.data.userId,
      balanceMicro: atomsToMicroCredits(availableAtoms, ctx.data.currency),
    },
  };
}

function mapLedgerRow(row: unknown, currency: string): WalletLedgerEntry | null {
  if (!isRecord(row) || typeof row.id !== 'string') return null;
  const deltaMicro = atomsToMicroCredits(asText(row.amount_atoms, '0'), currency);
  return {
    id: row.id,
    requestId: typeof row.request_id === 'string' ? row.request_id : null,
    event: mapTransactionEvent(row.kind),
    balanceDeltaMicro: deltaMicro,
    reservedDeltaMicro: '0',
    reference: asText(row.reason ?? row.external_ref ?? row.kind),
    createdAt: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
  };
}

async function fetchLedger(
  request: ConsoleRequest,
  input: unknown,
): Promise<AuthResult<WalletLedgerPage>> {
  if (
    !isRecord(input) ||
    !isSafeIntegerInRange(input.page, 1, 1_000_000) ||
    !isSafeIntegerInRange(input.size, 1, 100)
  ) {
    return { ok: false, error: { kind: 'validation' } };
  }
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const offset = (input.page - 1) * input.size;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/transactions`,
    query: { limit: String(input.size), offset: String(offset) },
  });
  if (!res.ok) return res;
  const items = readDataArray(res.data)
    .map((row) => mapLedgerRow(row, ctx.data.currency))
    .filter((item): item is WalletLedgerEntry => item !== null);
  const total =
    isRecord(res.data) && res.data.total != null
      ? safeBigInt(res.data.total).toString()
      : String(items.length);
  return { ok: true, data: { page: input.page, size: input.size, items, total } };
}

async function fetchInvoices(request: ConsoleRequest): Promise<AuthResult<ConsoleInvoiceItem[]>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/orgs/${ctx.data.personalOrg.org_id}/invoices`,
    query: { limit: '100' },
  });
  if (!res.ok) return res;
  const raw = isRecord(res.data) && Array.isArray(res.data.items) ? res.data.items : [];
  return { ok: true, data: raw.filter(isRecord).map((row) => mapInvoiceRow(row)) };
}

async function submitInvoice(
  request: ConsoleRequest,
  input: CreateInvoiceInput,
): Promise<AuthResult<ConsoleInvoiceItem>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const legalName = input.legalName.trim();
  if (!legalName) return { ok: false, error: { kind: 'validation' } };
  const trimmedOrder = typeof input.orderId === 'string' ? input.orderId.trim() : '';
  const trimmedEmail = input.billingEmail?.trim();
  const billingEmail = trimmedEmail && trimmedEmail.length > 0 ? trimmedEmail : ctx.data.email;
  const res = await request({
    path: `/api/v1/orgs/${ctx.data.personalOrg.org_id}/invoices`,
    method: 'POST',
    body: {
      billing_account_id: ctx.data.personalBillingAccountId,
      point_order_id: uuidRe.test(trimmedOrder) ? trimmedOrder : null,
      legal_name: legalName,
      tax_id: input.taxId?.trim() ?? '',
      billing_email: billingEmail,
      amount_minor: Math.max(100, Math.round(input.amountMinor ?? 1000)),
      currency: (input.currency ?? 'USD').toUpperCase(),
      idempotency_key: crypto.randomUUID(),
    },
  });
  if (!res.ok) return res;
  const row = isRecord(res.data) ? res.data : {};
  return {
    ok: true,
    data: mapInvoiceRow(row, {
      legalName,
      createdAt: new Date().toISOString(),
      state: 'PENDING',
      amountMinor: '1000',
    }),
  };
}

export function createBillingService(request: ConsoleRequest) {
  return {
    wallet: () => fetchWallet(request),
    ledger: (input: unknown) => fetchLedger(request, input),
    listInvoices: () => fetchInvoices(request),
    requestInvoice: (input: CreateInvoiceInput) => submitInvoice(request, input),
  };
}

export async function readWallet(owner: ConsoleOwner): Promise<ConsoleQueryInitial<WalletBalance>> {
  const result = await runConsoleQuery(
    async (request) => {
      const wallet = await createBillingService(request).wallet();
      return wallet.ok && wallet.data.userId !== owner.id
        ? { ok: false, error: { kind: 'session-changed' } }
        : wallet;
    },
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}

export { parseLedgerParameters } from './ledger-query-contract';

export async function readLedger(
  owner: ConsoleOwner,
  input: WalletLedgerInput,
): Promise<ConsoleQueryInitial<WalletLedgerPage>> {
  const result = await runConsoleQuery(
    (request) => createBillingService(request).ledger(input),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}

export async function readInvoices(owner: ConsoleOwner): Promise<AuthResult<ConsoleInvoiceItem[]>> {
  return runConsoleQuery((request) => createBillingService(request).listInvoices(), false, owner);
}

export { readPaymentCapabilities, readStripeCapabilities } from './capabilities.server';

export {
  readPaymentOrder,
  readTopupOrders,
  paymentOrderRead,
  topupOrdersRead,
} from './orders.server';
export { parseOrderParameters } from './order-query-contract';
