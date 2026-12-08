import { z } from 'zod'
import {
  ADAPTIVE_ROUTING_PRESET_POLICIES,
  type AdaptiveRoutingPresetId,
} from '@gateway/kernel'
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
    cache_affinity_min_tokens: z.string().trim(),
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
    if (custom && value.cache_affinity_min_tokens) {
      check(
        'cache_affinity_min_tokens',
        z
          .string()
          .regex(/^\d+$/, '缓存亲和阈值须为非负整数')
          .refine(
            (raw) => Number(raw) <= 1_000_000,
            '缓存亲和阈值不能超过 1000000'
          ),
        value.cache_affinity_min_tokens
      )
    }
    if (custom && value.fallback_margin_mode === 'budgeted_subsidy') {
      check(
        'max_loss_per_request',
        amount('单次补贴上限', { allowZero: true }),
        value.max_loss_per_request
      )
      check(
        'max_loss_per_hour',
        amount('每小时补贴上限', { allowZero: true }),
        value.max_loss_per_hour
      )
    }
  })

export type ModelFormValues = z.output<typeof modelFormSchema>

export type RoutingPresetId = AdaptiveRoutingPresetId

export type RoutingPresetPatch = Pick<
  ModelFormValues,
  | 'adaptive_mode'
  | 'execution_policy'
  | 'routing_profile'
  | 'fallback_margin_mode'
  | 'max_loss_per_request'
  | 'max_loss_per_hour'
  | 'cache_affinity_min_tokens'
  | 'first_content_target_ms'
>

export type RoutingPreset = {
  id: RoutingPresetId
  label: string
  description: string
  patch: RoutingPresetPatch
}

function presetPatchFromPolicy(id: RoutingPresetId): RoutingPresetPatch {
  const policy = ADAPTIVE_ROUTING_PRESET_POLICIES[id]
  const margin = policy.fallback_margin_policy
  return {
    adaptive_mode: policy.mode,
    execution_policy: policy.execution_policy,
    routing_profile: policy.profile ?? 'balanced',
    fallback_margin_mode: margin?.default_mode ?? 'no_loss',
    max_loss_per_request: margin?.max_loss_per_request_atoms
      ? atomsToDecimal(margin.max_loss_per_request_atoms)
      : '',
    max_loss_per_hour: margin?.max_loss_per_hour_atoms
      ? atomsToDecimal(margin.max_loss_per_hour_atoms)
      : '',
    cache_affinity_min_tokens:
      policy.cache_affinity_min_tokens !== undefined
        ? String(policy.cache_affinity_min_tokens)
        : '',
    first_content_target_ms: policy.first_content_target_ms,
  }
}

export const ROUTING_PRESETS: readonly RoutingPreset[] = [
  {
    id: 'agent_cache_shield',
    label: 'Agent 缓存护航',
    description: '保护长上下文 Prompt Cache 命中，并允许有界补贴容灾。',
    patch: presetPatchFromPolicy('agent_cache_shield'),
  },
  {
    id: 'strict_margin',
    label: '严格毛利优先',
    description: '启用 no_loss 毛利护栏，拒绝任何预计成本倒挂的切流。',
    patch: presetPatchFromPolicy('strict_margin'),
  },
  {
    id: 'vip_availability',
    label: 'VIP 高可用优先',
    description: '极端故障时优先保障可用性，仅记录实际补贴损耗不拦截。',
    patch: presetPatchFromPolicy('vip_availability'),
  },
  {
    id: 'observe_pilot',
    label: '灰度观察',
    description: '仅采集自适应排序对照指标，不改变线上主路由权重。',
    patch: presetPatchFromPolicy('observe_pilot'),
  },
] as const

function routingPresetPatch(id: RoutingPresetId): RoutingPresetPatch {
  return ROUTING_PRESETS.find((preset) => preset.id === id)!.patch
}

export function applyRoutingPreset(
  values: ModelFormValues,
  id: RoutingPresetId
): ModelFormValues {
  return { ...values, ...routingPresetPatch(id) }
}

export function matchRoutingPreset(
  values: RoutingPresetPatch
): RoutingPresetId | undefined {
  return ROUTING_PRESETS.find(
    ({ patch }) =>
      values.adaptive_mode === patch.adaptive_mode &&
      values.execution_policy === patch.execution_policy &&
      values.routing_profile === patch.routing_profile &&
      values.fallback_margin_mode === patch.fallback_margin_mode &&
      values.max_loss_per_request === patch.max_loss_per_request &&
      values.max_loss_per_hour === patch.max_loss_per_hour &&
      values.cache_affinity_min_tokens === patch.cache_affinity_min_tokens &&
      Number(values.first_content_target_ms) === patch.first_content_target_ms
  )?.id
}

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
    currency: model?.currency ?? '',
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
    cache_affinity_min_tokens:
      adaptive?.cache_affinity_min_tokens !== undefined
        ? String(adaptive.cache_affinity_min_tokens)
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
          ...(values.cache_affinity_min_tokens
            ? {
                cache_affinity_min_tokens: Number(
                  values.cache_affinity_min_tokens
                ),
              }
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
          ...(prev?.context_window_fallbacks?.length
            ? { context_window_fallbacks: prev.context_window_fallbacks }
            : {}),
          ...(prev?.content_policy_fallbacks?.length
            ? { content_policy_fallbacks: prev.content_policy_fallbacks }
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
