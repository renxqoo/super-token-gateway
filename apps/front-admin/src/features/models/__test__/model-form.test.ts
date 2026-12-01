import { describe, expect, it } from 'vitest'
import {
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

  it('sends the supplier reserve limit in exact atoms', () => {
    expect(
      submit({
        adaptive_mode: 'active',
        reserve_currency: 'USD',
        reserve_limit: '1.000000000000000001',
      }).adaptive_routing
    ).toMatchObject({
      mode: 'active',
      supplier_reserve_limit: { currency: 'USD', atoms: '1000000000000000001' },
    })
  })

  it('requires a template only when a template sets the price', () => {
    const parse = (values: Partial<ModelFormValues>) =>
      modelFormSchema.safeParse({ ...valid, ...values }).success

    expect(parse({ price_mode: 'TEMPLATE' })).toBe(false)
    expect(
      parse({ price_mode: 'TEMPLATE', list_price_template_id: templateId })
    ).toBe(true)
  })
})
