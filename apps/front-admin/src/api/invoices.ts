import { http } from './client'
import { segment, type JsonObject } from './shared'

export type AdminInvoiceRecord = {
  id: string
  organization_id: string
  organization_name: string
  organization_slug: string
  payment_order_id: string
  invoice_number: string
  currency: string
  amount_cents: number
  status: 'ISSUED' | 'VOID'
  billing_profile: JsonObject
  external_pdf_url: string | null
  issued_at: string
}

export type AdminPaymentRefundRecord = {
  id: string
  payment_order_id: string
  provider: string
  external_refund_id: string | null
  kind: 'REFUND' | 'CHARGEBACK'
  fiat_cents: number
  credit_atoms: string
  bonus_clawback_atoms: string
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED'
  created_at: string
}

export const invoicesApi = {
  listInvoices: (query?: {
    organization_id?: string
    status?: 'ISSUED' | 'VOID'
    limit?: number
  }) => http.get<{ items: AdminInvoiceRecord[] }>('/invoices', query),
  voidInvoice: (invoiceId: string, body: { reason: string }) =>
    http.post<{ invoice: AdminInvoiceRecord }>(
      `/invoices/${segment(invoiceId)}/void`,
      body
    ),
  exportInvoicesCsv: (query?: {
    organization_id?: string
    status?: 'ISSUED' | 'VOID'
    from?: string
    to?: string
  }) => http.getText('/invoices/export.csv', query),
  listOrderRefunds: (orderId: string) =>
    http.get<{ items: AdminPaymentRefundRecord[] }>(
      `/orders/${segment(orderId)}/refunds`
    ),
}
