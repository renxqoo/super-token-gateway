import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView } from '@/api/pricing'
import { useAuthStore } from '@/stores/auth-store'
import { DEFAULT_CURRENCY_REGISTRY, resetCurrencyRegistry } from '@/lib/money'
import {
  createInitialCostPlusState,
  createInitialFormulaState,
} from '../pricing-formula-helpers'
import { PricingVersionDialog } from '../pricing-version-dialog'
import {
  buildPriceVersionPayload,
  createInitialCliffRows,
  createInitialTextFields,
} from '../pricing-version-payload'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const MODEL_ID = '91000000-0000-4000-8000-000000000001'

const videoModel: AdminModel = {
  id: MODEL_ID,
  public_id: 'veo-ms-pro',
  display_name: 'Veo MS Pro',
  provider_family: 'google',
  capabilities: ['video'],
  context_window: 0,
  max_output_tokens: 0,
  enabled: true,
  created_at: '2026-12-01T00:00:00.000Z',
}

describe('PricingVersionDialog & payload preservation regressions', () => {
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

  it('symptom: PricingVersionDialog initializes mediaBaseRate from default operation dimension instead of detected mediaDim', async () => {
    const initialVideoMsVersion: PriceVersionView = {
      id: '92000000-0000-4000-8000-000000000001',
      model_id: MODEL_ID,
      operation: 'videos',
      side: 'CUSTOMER',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        video_ms: { numerator: '500000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {},
      version: 1,
      effective_from: '2026-12-01T00:00:00.000Z',
      lifecycle_status: 'ACTIVE',
      source: 'MANUAL',
      source_digest: 'a'.repeat(64),
      created_at: '2026-12-01T00:00:00.000Z',
    }

    const submittedBodies: Record<string, unknown>[] = []
    adminServer.on('POST /pricing/versions', ({ body }) => {
      submittedBodies.push(body as Record<string, unknown>)
      return {
        status: 201,
        body: {
          price_version: {
            ...initialVideoMsVersion,
            id: '92000000-0000-4000-8000-000000000002',
            version: 2,
          },
        },
      }
    })

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const onClose = vi.fn()
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <PricingVersionDialog
          open
          onClose={onClose}
          models={[videoModel]}
          initialVersion={initialVideoMsVersion}
          mode='adjust'
        />
      </QueryClientProvider>
    )

    const baseRateInput = screen.getByLabelText(/默认单价/)
    await expect.element(baseRateInput).toHaveValue('0.0005')

    await userEvent.click(screen.getByRole('button', { name: '发布新版本' }))
    await vi.waitFor(() => expect(submittedBodies).toHaveLength(1))
    expect(submittedBodies[0]?.rates).toEqual({
      video_ms: { numerator: '500000', denominator: '1' },
    })
  })

  it('symptom: buildPriceVersionPayload wipes cliff.driver, cliff cache_write tier rates, and progressive bands', () => {
    const advancedVersion: PriceVersionView = {
      id: '92000000-0000-4000-8000-000000000009',
      model_id: MODEL_ID,
      operation: 'chat',
      side: 'CUSTOMER',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '3000', denominator: '1' },
        output_tokens: { numerator: '15000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {
        cliff: {
          driver: [
            'input_tokens',
            'cached_input_tokens',
            'cache_write_5m_tokens',
            'cache_write_1h_tokens',
          ],
          tiers: [
            {
              min_driver: '0',
              rates: {
                input_tokens: { numerator: '3000', denominator: '1' },
                output_tokens: { numerator: '15000', denominator: '1' },
                cache_write_5m_tokens: { numerator: '3750', denominator: '1' },
                cache_write_1h_tokens: { numerator: '6000', denominator: '1' },
              },
            },
            {
              min_driver: '200000',
              rates: {
                input_tokens: { numerator: '6000', denominator: '1' },
                output_tokens: { numerator: '22500', denominator: '1' },
                cache_write_tokens: { numerator: '7500', denominator: '1' },
              },
            },
          ],
        },
        progressive: {
          audio_input_tokens: [
            { up_to: '50000', rate: { numerator: '1000', denominator: '1' } },
            { up_to: null, rate: { numerator: '2000', denominator: '1' } },
          ],
        },
      },
      version: 1,
      effective_from: '2026-12-01T00:00:00.000Z',
      lifecycle_status: 'ACTIVE',
      source: 'MANUAL',
      source_digest: 'b'.repeat(64),
      created_at: '2026-12-01T00:00:00.000Z',
    }

    const payload = buildPriceVersionPayload(
      {
        editorMode: 'simple',
        modelId: MODEL_ID,
        operation: 'chat',
        side: 'CUSTOMER',
        currency: 'USD',
        effectiveFrom: '',
        textFields: createInitialTextFields(
          advancedVersion,
          'USD',
          DEFAULT_CURRENCY_REGISTRY
        ),
        extraRates: [],
        cliffEnabled: true,
        cliffRows: createInitialCliffRows(
          advancedVersion,
          'USD',
          DEFAULT_CURRENCY_REGISTRY
        ),
        imageBillingMode: 'per_image',
        imageBaseRate: '',
        imageInputTokenRate: '',
        imageOutputTokenRate: '',
        imageMatrix: [],
        mediaDim: 'video_seconds',
        mediaBaseRate: '',
        quantizerMinUnits: '',
        quantizerStep: '',
        mediaMatrix: [],
        formulaState: createInitialFormulaState(advancedVersion),
        costPlusState: createInitialCostPlusState(advancedVersion),
        initialVersion: advancedVersion,
      },
      DEFAULT_CURRENCY_REGISTRY,
      false
    )

    expect(payload.pricing_spec?.cliff?.driver).toEqual([
      'input_tokens',
      'cached_input_tokens',
      'cache_write_5m_tokens',
      'cache_write_1h_tokens',
    ])
    expect(payload.pricing_spec?.cliff?.tiers[0]?.rates).toMatchObject({
      cache_write_5m_tokens: { numerator: '3750', denominator: '1' },
      cache_write_1h_tokens: { numerator: '6000', denominator: '1' },
    })
    expect(payload.pricing_spec?.cliff?.tiers[1]?.rates).toMatchObject({
      cache_write_tokens: { numerator: '7500', denominator: '1' },
    })
    expect(payload.pricing_spec?.progressive).toEqual(
      advancedVersion.pricing_spec.progressive
    )
  })
})
