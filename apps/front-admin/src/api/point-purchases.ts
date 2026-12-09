import { http } from './client'
import { type PageQuery } from './pagination'
import { segment } from './shared'

export type PointAnchor = {
  cancelled_at?: string
  id: string
  base_currency: string
  rate_numerator: string
  rate_denominator: string
  effective_from: string
  effective_to: string | null
  active: boolean
}

type PointPackageBase = {
  id: string
  name: string
  payment_currency: string
  enabled: boolean
}

export type PointPackageInput =
  | (PointPackageBase & {
      amount_mode: 'FIXED'
      payment_minor: string
      bonus_points_atoms: string
      bonus_valid_days: number | null
    })
  | (PointPackageBase & {
      amount_mode: 'CUSTOM'
      min_payment_minor: string
      max_payment_minor: string
    })

export type PointPackage = PointPackageBase & {
  payment_minor_digits: number
  amount_mode: PointPackageInput['amount_mode']
  payment_minor: string | null
  min_payment_minor: string | null
  max_payment_minor: string | null
  bonus_points_atoms: string
  bonus_valid_days: number | null
  points_atoms: string | null
  anchor: {
    fx_rate_id: string
    points_numerator: string
    points_denominator: string
  } | null
  updated_at: string
}

export type PointSettlement = {
  reference: string
  currency: string
  net_minor: string
  fee_minor: string
  settled_at: string
}

export type RecordedSettlement = PointSettlement & { minor_digits: number }

export type PointRefund = {
  provider_ref?: string | null
  refunded_at?: string | null
  id: string
  refund_minor: string
  points_atoms: string
  bonus_points_atoms: string | null
  state:
    'DEBITING' | 'READY' | 'REFUNDED' | 'RESTORING' | 'CANCELED' | 'REJECTED'
  created_at: string
}

export type RefundReceipt = {
  provider_ref: string
  payment_currency: string
  refund_minor: string
  refunded_at: string
}

type PointOrderState =
  'PENDING' | 'EXPIRED' | 'PAID' | 'CREDITED' | 'PAYMENT_REVIEW' | 'REFUNDED'

export type PointOrder = {
  id: string
  billing_account_id: string
  billing_account_name?: string | null
  org_name?: string | null
  owner_email?: string | null
  package_id: string
  package_name: string
  payment_currency: string
  payment_minor_digits: number
  payment_minor: string
  points_atoms: string
  bonus_points_atoms: string
  bonus_valid_days: number | null
  bonus_expires_at: string | null
  bonus_credited: boolean
  state: PointOrderState
  created_at: string
  expires_at: string
  paid_at: string | null
  credited_at: string | null
  refunded_minor: string
  refund_in_progress: boolean
  refundable_minor: string
  refund_limit_reason?: 'enterprise_bonus_allocated'
  refund_deadline: string | null
  anchor: {
    fx_rate_id: string
    points_numerator: string
    points_denominator: string
  }
  payment_ref: string | null
  bonus_credit_error: string | null
  credit_hold_reason: string | null
  settlement: RecordedSettlement | null
}

export type PointOrderDetails = PointOrder & {
  uncredited_refund?: RefundReceipt | null
  refunds: PointRefund[]
  payment_exceptions: Array<{
    payment_ref: string
    reason: string
    receipt: { payment_currency: string; payment_minor: string }
    refund_receipt: RefundReceipt | null
    minor_digits: number | null
    created_at: string
  }>
}

export type PointOrderQueue = {
  items: PointOrder[]
  total?: number
  attention: {
    awaiting_credit: number
    payment_review: number
    bonus_failures: number
    payment_exceptions: number
    refunds_in_progress: number
  }
  limit: number
  offset: number
}

export type SalesMetric =
  | 'paid_minor'
  | 'refunded_minor'
  | 'refunding_minor'
  | 'deferred_minor'
  | 'recognized_minor'
export type PointSalesSummary = {
  breakdown?: {
    items: {
      order_id: string
      package_name: string
      paid_at: string
      amount_minor: string
    }[]
    total: number
  }
  from: string | null
  to: string | null
  items: Array<{
    payment_currency: string
    payment_minor_digits: number
    order_count: number
    paid_minor: string
    refunded_minor: string
    refunding_minor: string
    deferred_minor: string
    recognized_minor: string
    bonus: {
      issued_atoms: string
      remaining_atoms: string
      expired_atoms: string
      clawed_back_atoms: string
      other_adjusted_atoms: string
      consumed_atoms: string
      consumed_minor: string
    }
  }>
}

type Filters = { [key: string]: string | number | undefined }

const orderPath = (id: string) => `/finance/point-orders/${segment(id)}`

export const pointPurchasesApi = {
  anchors: () => http.get<{ items: PointAnchor[] }>('/finance/point-anchors'),
  cancelAnchor: (id: string) =>
    http.post<PointAnchor>(`/finance/point-anchors/${segment(id)}/cancel`, {}),
  createAnchor: (body: {
    id: string
    base_currency: string
    points_numerator: string
    points_denominator: string
    effective_from?: string
  }) => http.post<PointAnchor>('/finance/point-anchors', body),
  packages: () =>
    http.get<{ items: PointPackage[] }>('/finance/point-packages'),
  savePackage: (body: PointPackageInput) =>
    http.put<PointPackage>('/finance/point-packages', body),
  queue: (query: PageQuery & Filters) =>
    http.get<PointOrderQueue>('/finance/point-orders', query),
  summary: (params: {
    from?: string
    to?: string
    metric?: SalesMetric
    currency?: string
    digits?: string
    limit?: number
    offset?: number
  }) => http.get<PointSalesSummary>('/finance/points-summary', params),
  order: (id: string) => http.get<PointOrderDetails>(orderPath(id)),
  confirm: (
    id: string,
    body: {
      payment_ref: string
      payment_currency: string
      payment_minor: string
      paid_at: string
    }
  ) => http.post<PointOrder>(`${orderPath(id)}/payment`, body),
  settle: (id: string, body: PointSettlement) =>
    http.put<PointOrder>(`${orderPath(id)}/settlement`, body),
  beginRefund: (id: string, body: { id: string; refund_minor: string }) =>
    http.post<PointRefund>(`${orderPath(id)}/refunds`, body),
  resolveRefund: (
    id: string,
    refundId: string,
    body:
      | ({ action: 'REFUND' } & RefundReceipt)
      | { action: 'CANCEL'; provider_ref: string }
  ) =>
    http.put<PointRefund>(
      `${orderPath(id)}/refunds/${segment(refundId)}`,
      body
    ),
  retryCredit: (id: string) =>
    http.post<PointOrderDetails>(`${orderPath(id)}/credit-retry`),
  prepareUncreditedRefund: (id: string, payment_ref: string) =>
    http.post<
      Pick<RefundReceipt, 'payment_currency' | 'refund_minor'> & {
        id: string
        payment_ref: string
        payment_minor_digits: number
      }
    >(`${orderPath(id)}/uncredited-refund`, { payment_ref }),
  refundUncredited: (
    id: string,
    body: RefundReceipt & { payment_ref: string }
  ) => http.put<RefundReceipt>(`${orderPath(id)}/uncredited-refund`, body),
}
