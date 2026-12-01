import { type PricingTemplate } from '@/api/catalog'

export function pricingTemplate(
  template: Pick<PricingTemplate, 'id' | 'name' | 'side'> &
    Partial<PricingTemplate>
): PricingTemplate {
  return {
    currency: 'USD',
    basis: 'PROVIDER_USAGE',
    rates: {},
    ceilings: {},
    currentPriceVersionId: null,
    pendingPriceVersionId: null,
    pendingPriceRevision: null,
    desiredRevision: 1,
    syncedRevision: 1,
    syncStatus: 'SYNCED',
    lastSyncError: null,
    createdAt: '2026-05-06T07:08:09.000Z',
    updatedAt: '2026-05-06T07:08:09.000Z',
    ...template,
  }
}
