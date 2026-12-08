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
        routing_profile: 'experience_first',
        fallback_margin_mode: 'budgeted_subsidy',
        max_loss_per_request: '0.05',
        max_loss_per_hour: '20',
        reserve_currency: 'USD',
        reserve_limit: '1.000000000000000001',
      }).adaptive_routing
    ).toMatchObject({
      mode: 'active',
      profile: 'experience_first',
      fallback_margin_policy: {
        default_mode: 'budgeted_subsidy',
        max_loss_per_request_atoms: '50000000000000000',
        max_loss_per_hour_atoms: '20000000000000000000',
      },
      supplier_reserve_limit: { currency: 'USD', atoms: '1000000000000000001' },
    })
  })

  it('requires both subsidy caps for budgeted_subsidy and preserves advanced adaptive fields', () => {
    for (const limits of [
      {},
      { max_loss_per_request: '1' },
      { max_loss_per_hour: '1' },
    ]) {
      expect(
        modelFormSchema.safeParse({
          ...valid,
          adaptive_mode: 'active',
          fallback_margin_mode: 'budgeted_subsidy',
          ...limits,
        }).success
      ).toBe(false)
    }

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
        profile: 'balanced' as const,
        first_content_target_ms: 1500,
        exploration_rate: 0.05,
        slow_start_window_ms: 45_000,
        cache_affinity_min_tokens: 4096,
        fallback_margin_policy: {
          default_mode: 'budgeted_subsidy' as const,
          currency: 'USD',
          max_loss_bps: 100,
          max_loss_per_request_atoms: '1000000000000000000',
          max_loss_per_hour_atoms: '5000000000000000000',
          customer_group_overrides: { vip: { mode: 'availability_first' } },
        },
        context_window_fallbacks: ['gpt-4o-long'],
        content_policy_fallbacks: ['claude-sonnet-4-6'],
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
    const parsed = modelFormSchema.parse({
      ...modelFormDefaults(existing),
      adaptive_mode: 'active',
      routing_profile: 'cost_first',
    })
    expect(toModelInput(parsed, existing).adaptive_routing).toMatchObject({
      operations: ['chat', 'messages'],
      profile: 'cost_first',
      exploration_rate: 0.05,
      slow_start_window_ms: 45_000,
      cache_affinity_min_tokens: 4096,
      fallback_margin_policy: {
        default_mode: 'budgeted_subsidy',
        currency: 'USD',
        max_loss_bps: 100,
        max_loss_per_request_atoms: '1000000000000000000',
        max_loss_per_hour_atoms: '5000000000000000000',
        customer_group_overrides: { vip: { mode: 'availability_first' } },
      },
      context_window_fallbacks: ['gpt-4o-long'],
      content_policy_fallbacks: ['claude-sonnet-4-6'],
    })
  })

  it.each(ROUTING_PRESETS.map((preset) => preset.id))(
    'applies routing preset %s as valid form state matching matchRoutingPreset',
    (presetId) => {
      const applied = applyRoutingPreset(valid, presetId)
      const parsed = modelFormSchema.parse(applied)
      expect(matchRoutingPreset(parsed)).toBe(presetId)
      const payload = toModelInput(parsed)
      expect(payload.adaptive_routing).toMatchObject({
        mode: parsed.adaptive_mode,
        execution_policy: parsed.execution_policy,
        profile: parsed.routing_profile,
        first_content_target_ms: parsed.first_content_target_ms,
      })
    }
  )

  it('requires a template only when a template sets the price', () => {
    const parse = (values: Partial<ModelFormValues>) =>
      modelFormSchema.safeParse({ ...valid, ...values }).success

    expect(parse({ price_mode: 'TEMPLATE' })).toBe(false)
    expect(
      parse({ price_mode: 'TEMPLATE', list_price_template_id: templateId })
    ).toBe(true)
  })
})
