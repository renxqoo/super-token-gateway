import { catalogApi } from '@/api'
import { type CatalogModel } from '@/api/catalog'
import { atomsToDecimal } from '@/lib/money'
import { ratesToRows } from '@/lib/pricing'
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
import { CurrencyField } from '@/features/shared/currency-select'
import { usePricingTemplates } from '@/features/shared/entity-options'
import { ModelFields } from './model-fields'
import { modelFormDefaults, modelFormSchema, toModelInput } from './model-form'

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

const routingProfiles = [
  { value: 'balanced', label: '均衡模式（balanced）' },
  { value: 'cost_first', label: '成本优先（cost_first）' },
  { value: 'experience_first', label: '体验优先（experience_first）' },
  { value: 'availability_first', label: '高可用优先（availability_first）' },
]

const fallbackMarginModes = [
  { value: 'no_loss', label: '不亏损底线（no_loss，默认）' },
  { value: 'budgeted_subsidy', label: '有界补贴（budgeted_subsidy）' },
  { value: 'availability_first', label: '保活兜底（availability_first）' },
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
              label: '路由目标',
              value:
                routingProfiles.find((p) => p.value === adaptive.profile)
                  ?.label ?? '均衡模式（balanced）',
            },
            {
              label: '切流毛利保护',
              value:
                fallbackMarginModes.find(
                  (m) =>
                    m.value ===
                    (adaptive.fallback_margin_policy?.default_mode ?? 'no_loss')
                )?.label ?? '不亏损底线（no_loss，默认）',
            },
            ...(adaptive.fallback_margin_policy?.max_loss_per_request_atoms
              ? [
                  {
                    label: '单次补贴上限',
                    value: atomsToDecimal(
                      adaptive.fallback_margin_policy.max_loss_per_request_atoms
                    ),
                  },
                ]
              : []),
            ...(adaptive.fallback_margin_policy?.max_loss_per_hour_atoms
              ? [
                  {
                    label: '每小时补贴上限',
                    value: atomsToDecimal(
                      adaptive.fallback_margin_policy.max_loss_per_hour_atoms
                    ),
                  },
                ]
              : []),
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
  const defaults = modelFormDefaults(model)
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
      defaultValues={defaults}
      successText='模型已保存'
      refresh={['models']}
      onSubmit={(values) => catalogApi.saveModel(toModelInput(values, model))}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const priceMode = watch('price_mode')
        const adaptiveMode = watch('adaptive_mode')
        const fallbackMarginMode = watch('fallback_margin_mode')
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
            {(priceMode === 'RATES' || priceMode === 'CLEAR') && (
              <CurrencyField
                control={control}
                name='currency'
                label='展示价币种'
                existingCodes={[defaults.currency]}
              />
            )}
            {priceMode === 'RATES' && (
              <div className='full'>
                <RatesField
                  control={control}
                  name='list_rates'
                  label='展示价'
                />
              </div>
            )}
            <SelectField
              control={control}
              name='adaptive_mode'
              label='自适应路由'
              description='支持 chat、responses、messages、gemini 多协议自适应与智能切流。'
              options={adaptiveModes}
            />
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
                  name='routing_profile'
                  label='智能路由目标'
                  options={routingProfiles}
                />
                <SelectField
                  control={control}
                  name='fallback_margin_mode'
                  label='切流毛利保护'
                  options={fallbackMarginModes}
                />
                {fallbackMarginMode === 'budgeted_subsidy' && (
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
                <CurrencyField
                  control={control}
                  name='reserve_currency'
                  label='上游预留币种（选填）'
                  emptyLabel='不指定'
                  existingCodes={[defaults.reserve_currency]}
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
