import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type PricingModifierView } from '@/api/pricing'
import { useAuthStore } from '@/stores/auth-store'
import { PricingModifierDialog } from '../pricing-modifier-dialog'
import { MODIFIER_ANY_VALUE } from '../pricing-modifier-match-fields'
import { buildModifierMatchPayload } from '../pricing-modifier-presets'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('PricingModifierDialog match preservation and datetime step regressions', () => {
  beforeEach(() => {
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({
      body: {
        items: [
          {
            code: 'USD',
            name: 'US Dollar',
            symbol: '$',
            decimals: 9,
            minor_digits: 2,
            kind: 'FIAT',
            settlement_enabled: true,
            fiat_payment_enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
  })

  it('symptom: editing an existing modifier wipes region, service_tier, upstream_account_id, and attrs from match', async () => {
    const existingModifier: PricingModifierView = {
      id: '88000000-0000-4000-8000-000000000001',
      name: 'Regional Priority Discount',
      layer: 'PRODUCT',
      kind: 'MULTIPLIER',
      stacking: 'MULTIPLY',
      priority: 10,
      enabled: true,
      effective_from: '2026-12-01T08:00:15.000Z',
      effective_to: '2026-12-31T23:59:59.000Z',
      time_windows: [],
      match: {
        side: 'CUSTOMER',
        region: 'us-east',
        service_tier: 'priority',
        upstream_account_id: 'acct_upstream_99',
        attrs: { quality: 'hd', has_audio: true },
      },
      multiplier_numerator: '4',
      multiplier_denominator: '5',
      rate_card_price_version_id: null,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    }

    expect(
      buildModifierMatchPayload(
        {
          matchSide: 'CUSTOMER',
          matchCurrency: MODIFIER_ANY_VALUE,
          matchModel: MODIFIER_ANY_VALUE,
          matchOperation: MODIFIER_ANY_VALUE,
          matchExecMode: MODIFIER_ANY_VALUE,
          matchOrgId: MODIFIER_ANY_VALUE,
          matchChannelId: MODIFIER_ANY_VALUE,
          matchCustomerGroup: '',
        },
        existingModifier.match
      )
    ).toEqual({
      side: 'CUSTOMER',
      region: 'us-east',
      service_tier: 'priority',
      upstream_account_id: 'acct_upstream_99',
      attrs: { quality: 'hd', has_audio: true },
    })

    const patchPayloads: Record<string, unknown>[] = []
    adminServer.on(
      `PATCH /pricing/modifiers/${existingModifier.id}`,
      ({ body }) => {
        patchPayloads.push(body as Record<string, unknown>)
        return { body: { modifier: existingModifier } }
      }
    )

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const onClose = vi.fn()
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <PricingModifierDialog
          open
          onClose={onClose}
          modifier={existingModifier}
          models={[]}
          orgs={[]}
          channels={[]}
          priceVersions={[]}
        />
      </QueryClientProvider>
    )

    await expect
      .element(screen.getByLabelText('生效开始时间（可选）'))
      .toHaveAttribute('step', '1')
    await expect
      .element(screen.getByLabelText('生效结束时间（可选）'))
      .toHaveAttribute('step', '1')

    await userEvent.click(screen.getByRole('button', { name: '保存调价规则' }))
    await vi.waitFor(() => expect(patchPayloads).toHaveLength(1))
    expect(patchPayloads[0]?.match).toEqual({
      side: 'CUSTOMER',
      region: 'us-east',
      service_tier: 'priority',
      upstream_account_id: 'acct_upstream_99',
      attrs: { quality: 'hd', has_audio: true },
    })
  })
})
