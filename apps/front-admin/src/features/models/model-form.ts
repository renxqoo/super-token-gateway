import { z } from 'zod'
import { type CatalogModel, type ModelInput } from '@/api/catalog'
import { atomsToDecimal, decimalToAtoms } from '@/lib/money'
import { rateRowsSchema, ratesToRows, rowsToRates } from '@/lib/pricing'
import { amount, currencySchema, integer } from '@/lib/validation'
import { emptyModel, modelShape } from './model-shape'

const rateRow = z.object({
  dimension: z.string(),
  price: z.string(),
  per: z.string(),
})

export const modelFormSchema = z
  .object({
    ...modelShape,
    enabled: z.boolean(),
    price_mode: z.enum(['KEEP', 'TEMPLATE', 'RATES', 'CLEAR']),
    list_price_template_id: z.string(),
    currency: z.string().trim(),
    list_rates: z.array(rateRow),
    adaptive_mode: z.enum(['KEEP', 'DEFAULT', 'OFF', 'observe', 'active']),
    execution_policy: z.enum(['route', 'protected']),
    first_content_target_ms: integer('首字延迟目标', 1, 300_000),
    reserve_currency: z.string().trim(),
    reserve_limit: z.string().trim(),
  })
  .superRefine((value, ctx) => {
    const check = (path: string, schema: z.ZodType, input: unknown) => {
      for (const issue of schema.safeParse(input).error?.issues ?? [])
        ctx.addIssue({
          code: 'custom',
          path: [path, ...issue.path],
          message: issue.message,
        })
    }
    if (value.price_mode === 'TEMPLATE')
      check(
        'list_price_template_id',
        z.uuid('请选择价格模板'),
        value.list_price_template_id
      )
    if (value.price_mode === 'RATES') {
      check('currency', currencySchema, value.currency)
      check('list_rates', rateRowsSchema, value.list_rates)
    }
    if (value.price_mode === 'CLEAR') {
      check('currency', currencySchema, value.currency)
    }
    const custom =
      value.adaptive_mode === 'observe' || value.adaptive_mode === 'active'
    if (custom && (value.reserve_currency || value.reserve_limit)) {
      check('reserve_currency', currencySchema, value.reserve_currency)
      check(
        'reserve_limit',
        amount('预留上限', { allowZero: true }),
        value.reserve_limit
      )
    }
  })

export type ModelFormValues = z.output<typeof modelFormSchema>

export function modelFormDefaults(model?: CatalogModel): ModelFormValues {
  const adaptive = model?.adaptiveRouting || null
  const reserve = adaptive?.supplier_reserve_limit
  return {
    ...emptyModel,
    ...(model
      ? {
          name: model.name,
          display_name: model.displayName,
          provider_brand: model.providerBrand,
          description: model.description,
          category: model.category,
          context_length: model.contextLength,
          max_output_tokens: model.maxOutputTokens,
          operations: model.operations,
          routing_strategy: model.routingStrategy,
          tags: model.tags,
          is_public: model.isPublic,
        }
      : {}),
    enabled: model?.enabled ?? true,
    price_mode: 'KEEP',
    list_price_template_id: '',
    currency: model?.currency ?? 'USD',
    list_rates: ratesToRows(model?.listRates),
    adaptive_mode: 'KEEP',
    execution_policy: adaptive?.execution_policy ?? 'protected',
    first_content_target_ms: adaptive?.first_content_target_ms ?? 1500,
    reserve_currency: reserve?.currency ?? '',
    reserve_limit: reserve ? atomsToDecimal(reserve.atoms) : '',
  }
}

function listPriceInput(values: ModelFormValues): Partial<ModelInput> {
  switch (values.price_mode) {
    case 'KEEP':
      return {}
    case 'TEMPLATE':
      return { list_price_template_id: values.list_price_template_id }
    case 'RATES':
      return {
        currency: values.currency,
        list_rates: rowsToRates(values.list_rates),
      }
    case 'CLEAR':
      return { list_price_template_id: null, currency: values.currency }
  }
}

function adaptiveInput(values: ModelFormValues): Partial<ModelInput> {
  switch (values.adaptive_mode) {
    case 'KEEP':
      return {}
    case 'DEFAULT':
      return { adaptive_routing: null }
    case 'OFF':
      return { adaptive_routing: false }
    case 'observe':
    case 'active':
      return {
        adaptive_routing: {
          operations: ['chat'],
          mode: values.adaptive_mode,
          execution_policy: values.execution_policy,
          first_content_target_ms: values.first_content_target_ms,
          ...(values.reserve_limit
            ? {
                supplier_reserve_limit: {
                  currency: values.reserve_currency,
                  atoms: decimalToAtoms(values.reserve_limit, {
                    allowZero: true,
                  }),
                },
              }
            : {}),
        },
      }
  }
}

export function toModelInput(values: ModelFormValues): ModelInput {
  return {
    name: values.name,
    display_name: values.display_name,
    provider_brand: values.provider_brand,
    description: values.description,
    category: values.category,
    context_length: values.context_length,
    max_output_tokens: values.max_output_tokens,
    operations: values.operations,
    routing_strategy: values.routing_strategy,
    tags: values.tags,
    is_public: values.is_public,
    enabled: values.enabled,
    ...listPriceInput(values),
    ...adaptiveInput(values),
  }
}
