import { catalogApi } from '@/api'
import { type CatalogModel } from '@/api/catalog'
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

type ModelDialogProps = { model?: CatalogModel; onClose: () => void }

export function ModelDialog({ model, onClose }: ModelDialogProps) {
  const templates = usePricingTemplates('CUSTOMER')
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
      onSubmit={(values) => catalogApi.saveModel(toModelInput(values))}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const priceMode = watch('price_mode')
        const adaptiveMode = watch('adaptive_mode')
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
              description='仅对 chat 操作生效。'
              options={adaptiveModes}
            />
            {(adaptiveMode === 'observe' || adaptiveMode === 'active') && (
              <>
                <SelectField
                  control={control}
                  name='execution_policy'
                  label='执行策略'
                  options={executionPolicies}
                />
                <NumberField
                  control={control}
                  name='first_content_target_ms'
                  label='首字延迟目标（毫秒）'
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
