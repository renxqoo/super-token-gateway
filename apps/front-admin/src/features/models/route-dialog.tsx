import { z } from 'zod'
import { catalogApi } from '@/api'
import { type ModelRoute } from '@/api/catalog'
import { prettyJson } from '@/lib/json'
import {
  integer,
  jsonObjectText,
  modelNameSchema,
  operationsSchema,
  requiredText,
  uuidSchema,
  weightSchema,
} from '@/lib/validation'
import {
  ComboboxField,
  FormDialog,
  NumberField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import {
  useChannels,
  useModels,
  usePricingTemplates,
} from '@/features/shared/entity-options'
import {
  customerPriceInput,
  priceSourceOptions,
  priceSourceSchema,
  supplierPriceInput,
} from '@/features/shared/price-source'
import { OperationAllowlistField } from './operation-allowlist-field'

const schema = z.object({
  model_name: modelNameSchema,
  channel_id: uuidSchema,
  upstream_model: requiredText('上游模型', 200),
  operation_allowlist: operationsSchema.nullable(),
  priority: integer('优先级', 0, 1000),
  weight: weightSchema,
  customer_price: priceSourceSchema,
  supplier_price: priceSourceSchema,
  request_policy: jsonObjectText,
  adapter_overrides: jsonObjectText,
  retry_policy: jsonObjectText,
  enabled: z.boolean(),
})

type RouteDialogProps = { route?: ModelRoute; onClose: () => void }

export function RouteDialog({ route, onClose }: RouteDialogProps) {
  const models = useModels()
  const channels = useChannels()
  const customerPrices = usePricingTemplates('CUSTOMER')
  const supplierPrices = usePricingTemplates('SUPPLIER')

  return (
    <FormDialog
      title={route ? '编辑路由' : '新建路由'}
      description='选择价格模板会使用模板的最新价格；如果最新价格无法同步到网关，保存会失败。模板更新后，已绑定该模板且未处于发布中的路由会自动切换到新价格版本。也可以直接填写价格版本 ID。'
      wide
      schema={schema}
      defaultValues={{
        model_name: route?.modelName ?? '',
        channel_id: route?.channelId ?? '',
        upstream_model: route?.upstreamModel ?? '',
        operation_allowlist: route?.operationAllowlist ?? null,
        priority: route?.priority ?? 0,
        weight: route?.weight ?? 1,
        customer_price: route?.billingPriceId ?? '',
        supplier_price: route?.costVersionId ?? '',
        request_policy: prettyJson(route?.requestPolicy),
        adapter_overrides: prettyJson(route?.adapterOverrides),
        retry_policy: prettyJson(route?.retryPolicy),
        enabled: route?.enabled ?? true,
      }}
      successText='路由已保存'
      refresh={['routes', 'routing']}
      onSubmit={({ model_name, customer_price, supplier_price, ...values }) => {
        if (!route)
          return catalogApi.createRoute({
            ...values,
            model_name,
            ...customerPriceInput(customer_price),
            ...supplierPriceInput(supplier_price),
          })
        return catalogApi.updateRoute(route.id, {
          ...values,
          expected_revision: route.desiredRevision,
          ...(customer_price === route.billingPriceId
            ? {}
            : customerPriceInput(customer_price)),
          ...(supplier_price === route.costVersionId
            ? {}
            : supplierPriceInput(supplier_price)),
        })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <ComboboxField
            control={control}
            name='model_name'
            label='模型'
            options={models.options}
            loading={models.loading}
            disabled={!!route}
            allowCustom={false}
          />
          <ComboboxField
            control={control}
            name='channel_id'
            label='渠道'
            options={channels.options}
            loading={channels.loading}
          />
          <TextField
            control={control}
            name='upstream_model'
            label='上游模型名称'
          />
          <OperationAllowlistField
            control={control}
            name='operation_allowlist'
            operations={
              models.rows.find((model) => model.name === watch('model_name'))
                ?.operations ?? []
            }
          />
          <ComboboxField
            control={control}
            name='customer_price'
            label='客户价格'
            options={priceSourceOptions(
              customerPrices.templates,
              route?.billingPriceId
            )}
            loading={customerPrices.loading}
          />
          <ComboboxField
            control={control}
            name='supplier_price'
            label='上游成本'
            options={priceSourceOptions(
              supplierPrices.templates,
              route?.costVersionId
            )}
            loading={supplierPrices.loading}
          />
          <NumberField control={control} name='priority' label='优先级' />
          <NumberField
            control={control}
            name='weight'
            label='权重'
            step='any'
          />
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用路由' />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='request_policy'
              label='请求参数策略（JSON）'
              description='支持 allowed_parameters、blocked_parameters、parameter_ranges、conversion_mode 和 upstream。兼容模式会省略跨协议请求的消息外层扩展字段。'
              rows={6}
              code
            />
          </div>
          <TextareaField
            control={control}
            name='retry_policy'
            label='重试策略（JSON）'
            description='支持 max_attempts、retry_on_ambiguous、ambiguous_retry_max_input_tokens、ambiguous_retry_max_cost_atoms、connect_timeout_ms、first_content_timeout_ms、stream_idle_timeout_ms、total_first_content_budget_ms、allow_final_attempt_no_abort。'
            rows={6}
            code
          />
          <TextareaField
            control={control}
            name='adapter_overrides'
            label='适配器覆盖配置（JSON）'
            rows={6}
            code
          />
        </>
      )}
    </FormDialog>
  )
}
