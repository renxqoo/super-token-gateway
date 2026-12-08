import { z } from 'zod'
import { catalogApi } from '@/api'
import { type PricingOverride } from '@/api/catalog'
import { ratioPercentInput } from '@/lib/ratio'
import { uuidSchema } from '@/lib/validation'
import {
  ComboboxField,
  FormDialog,
  PercentageField,
  SelectField,
  SwitchField,
} from '@/components/form'
import {
  useBillingAccounts,
  useModels,
  usePricingTemplates,
} from '@/features/shared/entity-options'
import { operationOptions } from '@/features/shared/options'
import {
  customerPriceInput,
  priceSourceOptions,
  priceSourceSchema,
} from '@/features/shared/price-source'
import { overrideKindOptions } from './pricing-options'

const modelNamePattern = /^(\*|[A-Za-z0-9][A-Za-z0-9_.:/-]{0,149})$/

const commonSchema = z.object({
  billing_account_id: uuidSchema,
  model_name: z
    .string()
    .trim()
    .min(1, '请选择模型')
    .regex(modelNamePattern, '模型名称格式不正确'),
  operation: z.string().min(1, '请选择操作类型'),
  customer_price: z.string(),
  multiplier_percent: z.string(),
  enabled: z.boolean(),
})

const exactPriceSchema = commonSchema
  .extend({ override_kind: z.literal('EXACT_PRICE') })
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message })
    if (value.model_name === '*')
      issue('model_name', '指定价格时必须选择具体模型')
    const price = priceSourceSchema.safeParse(value.customer_price)
    if (!price.success) issue('customer_price', price.error.issues[0].message)
  })

type OverrideDialogProps = {
  override?: PricingOverride
  onClose: () => void
}

export function OverrideDialog({ override, onClose }: OverrideDialogProps) {
  const accounts = useBillingAccounts()
  const models = useModels()
  const prices = usePricingTemplates('CUSTOMER')
  const multiplier = ratioPercentInput(13, {
    numerator: override?.multiplierNumerator ?? '1',
    denominator: override?.multiplierDenominator ?? '1',
  })
  const schema = z.discriminatedUnion('override_kind', [
    exactPriceSchema,
    commonSchema.extend({
      override_kind: z.literal('MULTIPLIER'),
      multiplier_percent: multiplier.schema,
    }),
  ])

  return (
    <FormDialog
      title={override ? '编辑客户专属价' : '新建客户专属价'}
      description='同一账户、模型和操作类型只保留一条规则。如果已有相同组合，保存后会覆盖原规则。'
      wide
      schema={schema}
      defaultValues={{
        billing_account_id: override?.billingAccountId ?? '',
        model_name: override?.modelName ?? '',
        operation: override?.operation ?? '*',
        override_kind: override?.overrideKind ?? 'MULTIPLIER',
        customer_price: override?.billingPriceId ?? '',
        multiplier_percent: multiplier.defaultValue,
        enabled: override?.enabled ?? true,
      }}
      successText='客户专属价已保存'
      refresh={['pricing-overrides']}
      onSubmit={(values) => {
        const { customer_price, multiplier_percent, ...scope } = values
        return catalogApi.savePricingOverride({
          ...scope,
          ...(values.override_kind === 'EXACT_PRICE'
            ? customerPriceInput(customer_price)
            : {
                multiplier_numerator: values.multiplier_percent.numerator,
                multiplier_denominator: values.multiplier_percent.denominator,
              }),
        })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <ComboboxField
            control={control}
            name='billing_account_id'
            label='计费账户'
            options={accounts.options}
            loading={accounts.loading}
            disabled={!!override}
          />
          <ComboboxField
            control={control}
            name='model_name'
            label='模型'
            options={[{ value: '*', label: '全部模型' }, ...models.options]}
            loading={models.loading}
            disabled={!!override}
          />
          <SelectField
            control={control}
            name='operation'
            label='操作类型'
            options={[{ value: '*', label: '全部操作' }, ...operationOptions]}
            disabled={!!override}
          />
          <SelectField
            control={control}
            name='override_kind'
            label='定价方式'
            options={overrideKindOptions}
          />
          {watch('override_kind') === 'EXACT_PRICE' ? (
            <div className='full'>
              <ComboboxField
                control={control}
                name='customer_price'
                label='客户价格'
                description='选择价格模板会使用模板的最新价格；如果最新价格无法同步到网关，保存会失败。也可以直接填写价格版本 ID。'
                options={priceSourceOptions(
                  prices.templates,
                  override?.billingPriceId
                )}
                loading={prices.loading}
              />
            </div>
          ) : (
            <PercentageField
              control={control}
              name='multiplier_percent'
              label='价格倍率'
              description='例如 90% 表示按原价的 90% 计费。'
              approximate={multiplier.approximate}
            />
          )}
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用规则' />
          </div>
        </>
      )}
    </FormDialog>
  )
}
