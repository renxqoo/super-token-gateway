import { http } from './client'
import { segment } from './shared'

type PointPackageBase = {
  id: string
  name: string
  payment_currency: string
  payment_minor_digits: number
  bonus_points_atoms: string
  bonus_valid_days: number | null
  anchor: { points_numerator: string; points_denominator: string }
}

export type PointPackage =
  | (PointPackageBase & {
      amount_mode: 'FIXED'
      payment_minor: string
      points_atoms: string
    })
  | (PointPackageBase & {
      amount_mode: 'CUSTOM'
      min_payment_minor: string
      max_payment_minor: string
    })

export type CustomPointPackage = Extract<
  PointPackage,
  { amount_mode: 'CUSTOM' }
>

export type PointOrder = {
  id: string
  package_id: string
  package_name: string
  payment_currency: string
  payment_minor_digits: number
  payment_minor: string
  points_atoms: string
  bonus_points_atoms: string
  bonus_valid_days: number | null
  state:
    'PENDING' | 'EXPIRED' | 'PAID' | 'CREDITED' | 'PAYMENT_REVIEW' | 'REFUNDED'
  bonus_expires_at: string | null
  bonus_credited: boolean
  created_at: string
  expires_at: string
  paid_at: string | null
  credited_at: string | null
  refunded_minor: string
  refund_in_progress: boolean
  refundable_minor: string
  refund_limit_reason?: 'enterprise_bonus_allocated'
  refund_deadline: string | null
  checkout_url: string | null
}

const accountOrders = (id: string) =>
  `/billing-accounts/${segment(id)}/point-orders`

export const pointPurchasesApi = {
  packages: () => http.get<{ items: PointPackage[] }>('/point-packages'),
  orders: (accountId: string, page: { limit: number; offset: number }) =>
    http.get<{ items: PointOrder[] }>(accountOrders(accountId), page),
  purchase: (
    accountId: string,
    body: { id: string; package_id: string; payment_minor?: string }
  ) => http.post<PointOrder>(accountOrders(accountId), body),
}
