import { http } from './client'

export type AdminInvoiceStatus = 'PENDING' | 'ISSUED' | 'REJECTED'

export type AdminInvoiceItem = {
  id: string
  org_id: string
  billing_account_id: string
  user_id: string
  point_order_id: string | null
  legal_name: string
  tax_id: string
  billing_email: string
  address_json: Record<string, unknown>
  amount_minor: string
  currency: string
  status: AdminInvoiceStatus
  invoice_number: string | null
  pdf_url: string | null
  rejection_reason: string | null
  decided_by: string | null
  decided_at: string | null
  created_at: string
  updated_at: string
}

export type AdminInvoiceDecisionInput = {
  status: 'ISSUED' | 'REJECTED'
  invoice_number?: string
  pdf_url?: string | null
  rejection_reason?: string
}

export const invoicesApi = {
  list: (params?: { status?: string; limit?: number; offset?: number }) => {
    const sp = new URLSearchParams()
    if (params?.status) sp.set('status', params.status)
    if (params?.limit !== undefined) sp.set('limit', String(params.limit))
    if (params?.offset !== undefined) sp.set('offset', String(params.offset))
    const qs = sp.toString() ? `?${sp.toString()}` : ''
    return http.get<{
      items: AdminInvoiceItem[]
      total: number
      limit: number
      offset: number
    }>(`/invoices${qs}`)
  },
  decide: (id: string, body: AdminInvoiceDecisionInput) =>
    http.patch<AdminInvoiceItem>(`/invoices/${encodeURIComponent(id)}`, body),
}
