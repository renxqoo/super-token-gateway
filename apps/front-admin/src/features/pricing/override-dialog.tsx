import { z } from 'zod'
import { catalogApi } from '@/api'
import { type PricingOverride } from '@/api/catalog'
import { uuidSchema } from '@/lib/validation'
import {
  ComboboxField,
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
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

const multiplierPattern = /^[1-9][0-9]{0,12}$/
const modelNamePattern = /^(\*|[A-Za-z0-9][A-Za-z0-9_.:/-]{0,149})$/

const schema = z
  .object({
    billing_account_id: uuidSchema,
    model_name: z
      .string()
      .trim()
      .min(1, '请选择模型')
      .regex(modelNamePattern, '模型名称格式不正确'),
    operation: z.string().min(1, '请选择操作类型'),
    override_kind: z.enum(['EXACT_PRICE', 'MULTIPLIER']),
    customer_price: z.string(),
    multiplier_numerator: z.string().trim(),
    multiplier_denominator: z.string().trim(),
    enabled: z.boolean(),
  })
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message })
    if (value.override_kind === 'EXACT_PRICE') {
      if (value.model_name === '*')
        issue('model_name', '指定价格时必须选择具体模型')
      const price = priceSourceSchema.safeParse(value.customer_price)
      if (!price.success) issue('customer_price', price.error.issues[0].message)
      return
    }
    if (!multiplierPattern.test(value.multiplier_numerator))
      issue('multiplier_numerator', '请填写最多 13 位的正整数')
    if (!multiplierPattern.test(value.multiplier_denominator))
      issue('multiplier_denominator', '请填写最多 13 位的正整数')
  })

type OverrideDialogProps = {
  override?: PricingOverride
  onClose: () => void
}

export function OverrideDialog({ override, onClose }: OverrideDialogProps) {
  const accounts = useBillingAccounts()
  const models = useModels()
  const prices = usePricingTemplates('CUSTOMER')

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
        multiplier_numerator: override?.multiplierNumerator ?? '1',
        multiplier_denominator: override?.multiplierDenominator ?? '1',
        enabled: override?.enabled ?? true,
      }}
      successText='客户专属价已保存'
      refresh={['pricing-overrides']}
      onSubmit={({
        customer_price,
        multiplier_numerator,
        multiplier_denominator,
        ...values
      }) =>
        catalogApi.savePricingOverride({
          ...values,
          ...(values.override_kind === 'EXACT_PRICE'
            ? customerPriceInput(customer_price)
            : { multiplier_numerator, multiplier_denominator }),
        })
      }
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
            <>
              <TextField
                control={control}
                name='multiplier_numerator'
                label='倍率分子'
                description='例如 9/10 表示打九折。'
              />
              <TextField
                control={control}
                name='multiplier_denominator'
                label='倍率分母'
              />
            </>
          )}
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用规则' />
          </div>
        </>
      )}
    </FormDialog>
  )
}
