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
    routing_profile: z.enum([
      'balanced',
      'cost_first',
      'experience_first',
      'availability_first',
    ]),
    fallback_margin_mode: z.enum([
      'no_loss',
      'budgeted_subsidy',
      'availability_first',
    ]),
    max_loss_per_request: z.string().trim(),
    max_loss_per_hour: z.string().trim(),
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
    if (custom && value.fallback_margin_mode === 'budgeted_subsidy') {
      if (!value.max_loss_per_request && !value.max_loss_per_hour) {
        ctx.addIssue({
          code: 'custom',
          path: ['max_loss_per_request'],
          message: '有界补贴模式需至少配置单次或每小时补贴上限',
        })
      }
      if (value.max_loss_per_request) {
        check(
          'max_loss_per_request',
          amount('单次补贴上限', { allowZero: true }),
          value.max_loss_per_request
        )
      }
      if (value.max_loss_per_hour) {
        check(
          'max_loss_per_hour',
          amount('每小时补贴上限', { allowZero: true }),
          value.max_loss_per_hour
        )
      }
    }
  })

export type ModelFormValues = z.output<typeof modelFormSchema>

export function modelFormDefaults(model?: CatalogModel): ModelFormValues {
  const adaptive = model?.adaptiveRouting || null
  const reserve = adaptive?.supplier_reserve_limit
  const marginPolicy = adaptive?.fallback_margin_policy
  const rawMarginMode = marginPolicy?.default_mode
  const fallbackMarginMode =
    rawMarginMode === 'budgeted_subsidy' ||
    rawMarginMode === 'availability_first'
      ? rawMarginMode
      : 'no_loss'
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
    routing_profile: adaptive?.profile ?? 'balanced',
    fallback_margin_mode: fallbackMarginMode,
    max_loss_per_request: marginPolicy?.max_loss_per_request_atoms
      ? atomsToDecimal(marginPolicy.max_loss_per_request_atoms)
      : '',
    max_loss_per_hour: marginPolicy?.max_loss_per_hour_atoms
      ? atomsToDecimal(marginPolicy.max_loss_per_hour_atoms)
      : '',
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

function adaptiveInput(
  values: ModelFormValues,
  existing?: CatalogModel
): Partial<ModelInput> {
  switch (values.adaptive_mode) {
    case 'KEEP':
      return {}
    case 'DEFAULT':
      return { adaptive_routing: null }
    case 'OFF':
      return { adaptive_routing: false }
    case 'observe':
    case 'active': {
      const prev =
        existing?.adaptiveRouting &&
        typeof existing.adaptiveRouting === 'object'
          ? existing.adaptiveRouting
          : undefined
      const prevMargin = prev?.fallback_margin_policy
      const marginPolicy: NonNullable<
        Extract<
          ModelInput['adaptive_routing'],
          { mode: string }
        >['fallback_margin_policy']
      > = {
        default_mode: values.fallback_margin_mode,
        ...(prevMargin?.currency ? { currency: prevMargin.currency } : {}),
        ...(prevMargin?.max_loss_bps !== undefined
          ? { max_loss_bps: prevMargin.max_loss_bps }
          : {}),
        ...(prevMargin?.customer_group_overrides
          ? { customer_group_overrides: prevMargin.customer_group_overrides }
          : {}),
        ...(values.fallback_margin_mode === 'budgeted_subsidy' &&
        values.max_loss_per_request
          ? {
              max_loss_per_request_atoms: decimalToAtoms(
                values.max_loss_per_request,
                { allowZero: true }
              ),
            }
          : {}),
        ...(values.fallback_margin_mode === 'budgeted_subsidy' &&
        values.max_loss_per_hour
          ? {
              max_loss_per_hour_atoms: decimalToAtoms(
                values.max_loss_per_hour,
                {
                  allowZero: true,
                }
              ),
            }
          : {}),
      }
      return {
        adaptive_routing: {
          operations: prev?.operations?.length
            ? prev.operations
            : ['chat', 'responses', 'messages', 'gemini'],
          mode: values.adaptive_mode,
          execution_policy: values.execution_policy,
          profile: values.routing_profile,
          ...(prev?.exploration_rate !== undefined
            ? { exploration_rate: prev.exploration_rate }
            : {}),
          ...(prev?.slow_start_window_ms !== undefined
            ? { slow_start_window_ms: prev.slow_start_window_ms }
            : {}),
          ...(prev?.cache_affinity_min_tokens !== undefined
            ? { cache_affinity_min_tokens: prev.cache_affinity_min_tokens }
            : {}),
          fallback_margin_policy: marginPolicy,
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
}

export function toModelInput(
  values: ModelFormValues,
  existing?: CatalogModel
): ModelInput {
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
    ...adaptiveInput(values, existing),
  }
}
