import { catalogApi } from '@/api'
import { type CatalogModel } from '@/api/catalog'
import { atomsToDecimal } from '@/lib/money'
import { ratesToRows } from '@/lib/pricing'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import {
  ComboboxField,
  FormDialog,
  NumberField,
  RatesField,
  SelectField,
  SwitchField,
  TextField,
} from '@/components/form'
import { usePricingTemplates } from '@/features/shared/entity-options'
import { ModelFields } from './model-fields'
import {
  ROUTING_PRESETS,
  matchRoutingPreset,
  modelFormDefaults,
  modelFormSchema,
  toModelInput,
  type RoutingPreset,
} from './model-form'

const priceModes = [
  { value: 'KEEP', label: '保持不变' },
  { value: 'TEMPLATE', label: '使用价格模板' },
  { value: 'RATES', label: '手动填写' },
  { value: 'CLEAR', label: '清除展示价' },
]

const adaptiveModes = [
  { value: 'KEEP', label: '保持不变' },
  { value: 'DEFAULT', label: '使用平台默认' },
  { value: 'OFF', label: '关闭' },
  { value: 'observe', label: '自定义：仅观察' },
  { value: 'active', label: '自定义：启用' },
]

const executionPolicies = [
  { value: 'route', label: '沿用路由设置（route）' },
  { value: 'protected', label: '严格切换保护（protected）' },
]

const marginGuardModes = [
  { value: 'OFF', label: '不启用（默认）' },
  { value: 'no_loss', label: '不亏损（no_loss）' },
  { value: 'budgeted_subsidy', label: '有界补贴（budgeted_subsidy）' },
  { value: 'availability_first', label: '仅记录亏损（availability_first）' },
]

type ModelDialogProps = { model?: CatalogModel; onClose: () => void }

function SavedMarketPrice({
  model,
  templateName,
}: {
  model: CatalogModel
  templateName?: string
}) {
  const rates = ratesToRows(model.listRates)
  const version = model.listPriceVersionId

  return (
    <section
      aria-label='当前市场展示价'
      className='full space-y-3 rounded-md border bg-muted/30 p-4'
    >
      <h3 className='text-sm font-medium'>当前市场展示价</h3>
      {rates.length === 0 ? (
        <p className='text-sm text-muted-foreground'>未设置市场展示价</p>
      ) : (
        <DetailList
          items={[
            {
              label: '价格来源',
              value: version ? '已保存的价格版本' : '手动填写',
            },
            ...(templateName
              ? [{ label: '关联模板', value: templateName }]
              : []),
            ...(version
              ? [{ label: '价格版本', value: <CopyableText value={version} /> }]
              : []),
            ...rates.map(({ dimension, price, per }) => ({
              label: dimension,
              value: `${price} ${model.currency} / ${per}`,
            })),
          ]}
        />
      )}
    </section>
  )
}

function SavedAdaptiveRouting({ model }: { model: CatalogModel }) {
  const adaptive = model.adaptiveRouting
  return (
    <section
      aria-label='当前自适应路由'
      className='full space-y-2 rounded-md border bg-muted/30 p-4'
    >
      <h3 className='text-sm font-medium'>当前自适应路由</h3>
      {adaptive === null ? (
        <p className='text-sm text-muted-foreground'>使用平台默认配置</p>
      ) : adaptive === false ? (
        <p className='text-sm text-muted-foreground'>已关闭</p>
      ) : (
        <DetailList
          items={[
            {
              label: '模式',
              value: adaptive.mode === 'active' ? '启用' : '仅观察',
            },
            {
              label: '执行策略',
              value:
                adaptive.execution_policy === 'route'
                  ? '沿用路由设置（route）'
                  : '严格切换保护（protected）',
            },
            {
              label: '毛利护栏',
              value:
                marginGuardModes.find(
                  (m) =>
                    m.value === (adaptive.margin_guard?.default_mode ?? 'OFF')
                )?.label ?? '不启用（默认）',
            },
            ...(adaptive.margin_guard?.max_loss_per_request_atoms
              ? [
                  {
                    label: '单次补贴上限',
                    value: atomsToDecimal(
                      adaptive.margin_guard.max_loss_per_request_atoms
                    ),
                  },
                ]
              : []),
            ...(adaptive.margin_guard?.max_loss_per_hour_atoms
              ? [
                  {
                    label: '每小时补贴上限',
                    value: atomsToDecimal(
                      adaptive.margin_guard.max_loss_per_hour_atoms
                    ),
                  },
                ]
              : []),
            {
              label: '缓存亲和阈值',
              value:
                adaptive.cache_affinity_min_tokens !== undefined
                  ? `${adaptive.cache_affinity_min_tokens} tokens`
                  : '不启用',
            },
            {
              label: '首字延迟目标',
              value: `${adaptive.first_content_target_ms} ms`,
            },
            ...(adaptive.supplier_reserve_limit
              ? [
                  {
                    label: '上游预留上限',
                    value: `${atomsToDecimal(adaptive.supplier_reserve_limit.atoms)} ${adaptive.supplier_reserve_limit.currency}`,
                  },
                ]
              : []),
          ]}
        />
      )}
    </section>
  )
}

export function ModelDialog({ model, onClose }: ModelDialogProps) {
  const templates = usePricingTemplates('CUSTOMER')
  const savedVersion = model?.listPriceVersionId
  const savedTemplate = savedVersion
    ? templates.templates.find(
        (template) => template.currentPriceVersionId === savedVersion
      )
    : undefined
  return (
    <FormDialog
      title={model ? '编辑模型' : '新建模型'}
      description={
        model
          ? '展示价只影响模型市场，不会改变实际计费。实际价格由路由决定。'
          : '如果名称已存在，保存会覆盖原模型。需要同时配置路由时，请使用“模型接入”。'
      }
      wide
      schema={modelFormSchema}
      defaultValues={modelFormDefaults(model)}
      successText='模型已保存'
      refresh={['models']}
      onSubmit={(values) => catalogApi.saveModel(toModelInput(values, model))}
      onClose={onClose}
    >
      {({ control, watch, setValue }) => {
        const priceMode = watch('price_mode')
        const adaptiveMode = watch('adaptive_mode')
        const marginGuardMode = watch('margin_guard_mode')
        const activePreset = matchRoutingPreset({
          adaptive_mode: adaptiveMode,
          execution_policy: watch('execution_policy'),
          margin_guard_mode: marginGuardMode,
          max_loss_per_request: watch('max_loss_per_request'),
          max_loss_per_hour: watch('max_loss_per_hour'),
          cache_affinity_min_tokens: watch('cache_affinity_min_tokens'),
          first_content_target_ms: watch('first_content_target_ms') as number,
        })
        const applyPreset = (preset: RoutingPreset) => {
          const opts = { shouldDirty: true, shouldValidate: true }
          setValue('adaptive_mode', preset.patch.adaptive_mode, opts)
          setValue('execution_policy', preset.patch.execution_policy, opts)
          setValue('margin_guard_mode', preset.patch.margin_guard_mode, opts)
          setValue(
            'max_loss_per_request',
            preset.patch.max_loss_per_request,
            opts
          )
          setValue('max_loss_per_hour', preset.patch.max_loss_per_hour, opts)
          setValue(
            'cache_affinity_min_tokens',
            preset.patch.cache_affinity_min_tokens,
            opts
          )
          setValue(
            'first_content_target_ms',
            preset.patch.first_content_target_ms,
            opts
          )
        }
        const activePresetMeta = activePreset
          ? ROUTING_PRESETS.find((preset) => preset.id === activePreset)
          : undefined
        return (
          <>
            <ModelFields control={control} nameDisabled={!!model} />
            <SwitchField control={control} name='enabled' label='启用模型' />
            <SelectField
              control={control}
              name='price_mode'
              label='市场展示价'
              options={priceModes}
            />
            {model && priceMode === 'KEEP' && (
              <SavedMarketPrice
                model={model}
                templateName={savedTemplate?.name}
              />
            )}
            {priceMode === 'TEMPLATE' && (
              <div className='full'>
                <ComboboxField
                  control={control}
                  name='list_price_template_id'
                  label='价格模板'
                  options={templates.options}
                  loading={templates.loading}
                />
              </div>
            )}
            {priceMode === 'RATES' && (
              <>
                <TextField
                  control={control}
                  name='currency'
                  label='展示价币种'
                />
                <div className='full'>
                  <RatesField
                    control={control}
                    name='list_rates'
                    label='展示价'
                  />
                </div>
              </>
            )}
            <SelectField
              control={control}
              name='adaptive_mode'
              label='自适应路由'
              options={adaptiveModes}
            />
            <section
              aria-label='路由场景预设'
              className='full space-y-2 rounded-md border bg-muted/20 p-3'
            >
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <span className='text-xs font-medium text-muted-foreground'>
                  一键应用场景预设
                </span>
                <div className='flex flex-wrap gap-1.5'>
                  {ROUTING_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type='button'
                      size='sm'
                      variant={
                        activePreset === preset.id ? 'default' : 'outline'
                      }
                      onClick={() => applyPreset(preset)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
              </div>
              <p className='text-xs text-muted-foreground'>
                {activePresetMeta
                  ? activePresetMeta.description
                  : '选择预设可一键填充推荐的路由、缓存亲和与毛利护栏参数，并支持下方微调。'}
              </p>
            </section>
            {model && adaptiveMode === 'KEEP' && (
              <SavedAdaptiveRouting model={model} />
            )}
            {(adaptiveMode === 'observe' || adaptiveMode === 'active') && (
              <>
                <SelectField
                  control={control}
                  name='execution_policy'
                  label='执行策略'
                  options={executionPolicies}
                />
                <SelectField
                  control={control}
                  name='margin_guard_mode'
                  label='毛利护栏'
                  description='对每次尝试生效，包括首选路由。'
                  options={marginGuardModes}
                />
                {marginGuardMode === 'budgeted_subsidy' && (
                  <>
                    <TextField
                      control={control}
                      name='max_loss_per_request'
                      label='单次补贴上限（可选，与小时上限至少填一项）'
                    />
                    <TextField
                      control={control}
                      name='max_loss_per_hour'
                      label='每小时补贴上限（可选，与单次上限至少填一项）'
                    />
                  </>
                )}
                <NumberField
                  control={control}
                  name='first_content_target_ms'
                  label='首字延迟目标（毫秒）'
                />
                <TextField
                  control={control}
                  name='cache_affinity_min_tokens'
                  label='缓存亲和阈值（tokens，留空不启用）'
                />
                <TextField
                  control={control}
                  name='reserve_currency'
                  label='上游预留币种（选填）'
                />
                <TextField
                  control={control}
                  name='reserve_limit'
                  label='上游预留上限（选填）'
                />
              </>
            )}
          </>
        )
      }}
    </FormDialog>
  )
}
