import { describe, expect, it } from 'vitest'
import {
  ROUTING_PRESETS,
  applyRoutingPreset,
  matchRoutingPreset,
  modelFormDefaults,
  modelFormSchema,
  toModelInput,
  type ModelFormValues,
} from '../model-form'

const templateId = '22222222-2222-4222-8222-222222222222'

const valid: ModelFormValues = {
  ...modelFormDefaults(),
  name: 'demo',
  display_name: 'Demo',
  provider_brand: 'Brand',
}

const submit = (values: Partial<ModelFormValues>) =>
  toModelInput(modelFormSchema.parse({ ...valid, ...values }))

describe('model form', () => {
  it('leaves saved price and adaptive routing unchanged by default', () => {
    const input = submit({})

    expect(input).not.toHaveProperty('list_price_template_id')
    expect(input).not.toHaveProperty('list_rates')
    expect(input).not.toHaveProperty('currency')
    expect(input).not.toHaveProperty('adaptive_routing')
  })

  it('keeps the existing currency when it clears the list price', () => {
    expect(submit({ price_mode: 'CLEAR', currency: 'CNY' })).toMatchObject({
      list_price_template_id: null,
      currency: 'CNY',
    })
  })

  it.each([
    ['DEFAULT' as const, null],
    ['OFF' as const, false],
  ])('sends adaptive mode %s as %s', (adaptive_mode, expected) => {
    expect(submit({ adaptive_mode }).adaptive_routing).toBe(expected)
  })

  it('sends the supplier reserve limit and subsidy caps in exact atoms', () => {
    expect(
      submit({
        adaptive_mode: 'active',
        margin_guard_mode: 'budgeted_subsidy',
        max_loss_per_request: '0.05',
        max_loss_per_hour: '20',
        reserve_currency: 'USD',
        reserve_limit: '1.000000000000000001',
      }).adaptive_routing
    ).toMatchObject({
      mode: 'active',
      margin_guard: {
        default_mode: 'budgeted_subsidy',
        max_loss_per_request_atoms: '50000000000000000',
        max_loss_per_hour_atoms: '20000000000000000000',
      },
      supplier_reserve_limit: { currency: 'USD', atoms: '1000000000000000001' },
    })
  })

  it('omits the margin guard and cache affinity for a new custom config left at defaults', () => {
    const adaptive = submit({ adaptive_mode: 'active' }).adaptive_routing
    expect(adaptive).toMatchObject({ operations: ['chat'], mode: 'active' })
    expect(adaptive).not.toHaveProperty('margin_guard')
    expect(adaptive).not.toHaveProperty('cache_affinity_min_tokens')
  })

  it.each([
    ['4096', true],
    ['0', true],
    ['1.5', false],
    ['-1', false],
    ['1000001', false],
  ])('cache affinity threshold %s is valid=%s', (value, accepted) => {
    expect(
      modelFormSchema.safeParse({
        ...valid,
        adaptive_mode: 'active',
        cache_affinity_min_tokens: value,
      }).success
    ).toBe(accepted)
  })

  it('sends a filled cache affinity threshold as an integer', () => {
    expect(
      submit({ adaptive_mode: 'active', cache_affinity_min_tokens: '4096' })
        .adaptive_routing
    ).toMatchObject({ cache_affinity_min_tokens: 4096 })
  })

  const existing = {
    name: 'demo',
    displayName: 'Demo',
    providerBrand: 'Brand',
    description: '',
    category: 'chat',
    contextLength: 128000,
    maxOutputTokens: 8192,
    operations: ['chat'],
    routingStrategy: 'WEIGHTED' as const,
    adaptiveRouting: {
      operations: ['chat', 'messages'],
      mode: 'active' as const,
      execution_policy: 'protected' as const,
      first_content_target_ms: 1500,
      cache_affinity_min_tokens: 4096,
      margin_guard: {
        default_mode: 'budgeted_subsidy' as const,
        currency: 'USD',
        max_loss_bps: 100,
        max_loss_per_hour_atoms: '5000000000000000000',
        customer_group_overrides: { vip: { mode: 'availability_first' } },
      },
    },
    tags: [],
    listPriceVersionId: null,
    listRates: null,
    currency: 'USD',
    isPublic: true,
    enabled: true,
    pendingReleaseId: null,
    desiredRevision: 1,
    syncedRevision: 1,
    syncStatus: 'SYNCED' as const,
    lastSyncError: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }

  it('requires at least one subsidy cap for budgeted_subsidy and preserves fields the form does not edit', () => {
    expect(
      modelFormSchema.safeParse({
        ...valid,
        adaptive_mode: 'active',
        margin_guard_mode: 'budgeted_subsidy',
      }).success
    ).toBe(false)

    const parsed = modelFormSchema.parse({
      ...modelFormDefaults(existing),
      adaptive_mode: 'active',
    })
    expect(toModelInput(parsed, existing).adaptive_routing).toEqual({
      operations: ['chat', 'messages'],
      mode: 'active',
      execution_policy: 'protected',
      first_content_target_ms: 1500,
      cache_affinity_min_tokens: 4096,
      margin_guard: {
        default_mode: 'budgeted_subsidy',
        currency: 'USD',
        max_loss_bps: 100,
        max_loss_per_hour_atoms: '5000000000000000000',
        customer_group_overrides: { vip: { mode: 'availability_first' } },
      },
    })
  })

  it('clearing the threshold and turning the margin guard off removes both from the saved config', () => {
    const parsed = modelFormSchema.parse({
      ...modelFormDefaults(existing),
      adaptive_mode: 'active',
      margin_guard_mode: 'OFF',
      cache_affinity_min_tokens: '',
    })
    const adaptive = toModelInput(parsed, existing).adaptive_routing
    expect(adaptive).toMatchObject({ operations: ['chat', 'messages'] })
    expect(adaptive).not.toHaveProperty('margin_guard')
    expect(adaptive).not.toHaveProperty('cache_affinity_min_tokens')
  })

  it('requires a template only when a template sets the price', () => {
    const parse = (values: Partial<ModelFormValues>) =>
      modelFormSchema.safeParse({ ...valid, ...values }).success

    expect(parse({ price_mode: 'TEMPLATE' })).toBe(false)
    expect(
      parse({ price_mode: 'TEMPLATE', list_price_template_id: templateId })
    ).toBe(true)
  })

  it.each(ROUTING_PRESETS.map((preset) => preset.id))(
    'routing preset %s produces a schema-valid model payload and matches itself',
    (presetId) => {
      const applied = applyRoutingPreset(
        { ...valid, reserve_currency: 'USD', reserve_limit: '2.5' },
        presetId
      )
      const parsed = modelFormSchema.parse(applied)
      expect(matchRoutingPreset(parsed)).toBe(presetId)
      const payload = toModelInput(parsed)
      expect(payload.adaptive_routing).toMatchObject({
        mode: presetId === 'observe_pilot' ? 'observe' : 'active',
        execution_policy: 'protected',
        supplier_reserve_limit: {
          currency: 'USD',
          atoms: '2500000000000000000',
        },
      })
      if (presetId === 'agent_cache_shield') {
        expect(payload.adaptive_routing).toMatchObject({
          cache_affinity_min_tokens: 4096,
          margin_guard: {
            default_mode: 'budgeted_subsidy',
            max_loss_per_request_atoms: '50000000000000000',
            max_loss_per_hour_atoms: '20000000000000000000',
          },
        })
      }
      if (presetId === 'strict_margin') {
        expect(payload.adaptive_routing).toMatchObject({
          margin_guard: { default_mode: 'no_loss' },
        })
      }
      if (presetId === 'vip_availability') {
        expect(payload.adaptive_routing).toMatchObject({
          cache_affinity_min_tokens: 4096,
          margin_guard: { default_mode: 'availability_first' },
        })
      }
    }
  )
})
