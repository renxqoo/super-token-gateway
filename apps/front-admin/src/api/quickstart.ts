import { type SettlementCurrency } from '@gateway/kernel'
import { type AdminUser } from '@/stores/auth-store'
import {
  type AdminModel,
  type ModelPricingRates,
  type ModelRoute,
} from './catalog'
import { type Channel, type ChannelKey } from './channels'
import { http } from './client'

export type QuickstartStatus = {
  initialized: boolean
  has_super_admin: boolean
  has_active_super_admin?: boolean
  requires_bootstrap_token?: boolean
  bootstrap_token_configured?: boolean
  bootstrap_locked?: boolean
  has_channel: boolean
  has_model: boolean
}

export type QuickstartModelSeed = {
  public_id: string
  upstream_model_id: string
  display_name?: string
  supplier_rates_usd?: ModelPricingRates
  customer_rates_usd?: ModelPricingRates
}

export type QuickstartBootstrapInput = {
  admin_email?: string
  admin_password?: string
  admin_name?: string
  default_settlement_currency?: SettlementCurrency
  channel_name: string
  provider_preset: string
  base_url?: string
  api_key: string
  key_label?: string
  models: QuickstartModelSeed[]
  create_demo_api_key?: boolean
  initial_grant_atoms?: string
}

export type QuickstartBootstrapResult = {
  channel: Channel
  channel_key: ChannelKey
  models: AdminModel[]
  routes: ModelRoute[]
  demo_api_key: {
    id: string
    key_prefix: string
    secret_key: string
  } | null
  organization_id: string
  admin_user: AdminUser
}

export const quickstartApi = {
  getStatus: () => http.get<QuickstartStatus>('/quickstart/status'),
  bootstrap: (body: QuickstartBootstrapInput, bootstrapToken?: string) =>
    http.post<QuickstartBootstrapResult>(
      '/quickstart/bootstrap',
      body,
      bootstrapToken?.trim()
        ? { headers: { 'x-admin-bootstrap-token': bootstrapToken.trim() } }
        : undefined
    ),
}
