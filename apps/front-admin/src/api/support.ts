import { http } from './client'

export type SupportTicketStatus =
  'open' | 'pending_customer' | 'resolved' | 'closed'

export type AdminSupportTicket = {
  id: string
  ticket_no: string
  user_id: string
  user_email?: string
  user_display_name?: string
  org_id: string | null
  billing_account_id: string | null
  category: string
  priority: string
  subject: string
  status: SupportTicketStatus
  version: number
  reference_type: string | null
  reference_id: string | null
  last_message_at: string
  created_at: string
  updated_at: string
}

export type SupportAttachment = {
  id: string
  filename: string
  content_type: string
  byte_size: number
  created_at: string
}

export type SupportMessage = {
  id: string
  ticket_id: string
  author_user_id: string
  author_role: 'customer' | 'staff'
  body: string
  created_at: string
  attachments: SupportAttachment[]
}

export const supportApi = {
  listTickets: (params?: {
    status?: string
    category?: string
    search?: string
    limit?: number
    offset?: number
  }) => {
    const sp = new URLSearchParams()
    if (params?.status) sp.set('status', params.status)
    if (params?.category) sp.set('category', params.category)
    if (params?.search) sp.set('search', params.search)
    if (params?.limit !== undefined) sp.set('limit', String(params.limit))
    if (params?.offset !== undefined) sp.set('offset', String(params.offset))
    const qs = sp.toString() ? `?${sp.toString()}` : ''
    return http.get<{
      items: AdminSupportTicket[]
      total: number
      limit: number
      offset: number
    }>(`/support/tickets${qs}`)
  },
  getTicket: (id: string) =>
    http.get<AdminSupportTicket>(`/support/tickets/${encodeURIComponent(id)}`),
  listMessages: (id: string, limit = 100, offset = 0) =>
    http.get<{
      items: SupportMessage[]
      total: number
      limit: number
      offset: number
    }>(
      `/support/tickets/${encodeURIComponent(id)}/messages?limit=${limit}&offset=${offset}`
    ),
  reply: (id: string, body: string) =>
    http.post<{ ticket: AdminSupportTicket; message_id: string }>(
      `/support/tickets/${encodeURIComponent(id)}/messages`,
      { body, attachment_ids: [] }
    ),
  updateStatus: (id: string, status: SupportTicketStatus, version: number) =>
    http.patch<AdminSupportTicket>(
      `/support/tickets/${encodeURIComponent(id)}/status`,
      { status, version }
    ),
}
