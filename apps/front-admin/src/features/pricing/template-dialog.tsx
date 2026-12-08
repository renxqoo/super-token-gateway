import { z } from 'zod'
import { catalogApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { type PricingTemplate } from '@/api/catalog'
import { type JsonObject } from '@/api/shared'
import {
  ceilingRowsSchema,
  missingCeilings,
  quantitiesToRows,
  rateRowsSchema,
  ratesToRows,
  rowsToQuantities,
  rowsToRates,
} from '@/lib/pricing'
import { currencySchema, requiredText } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  CeilingsField,
  FormDialog,
  RatesField,
  SelectField,
  TextField,
  TextareaField,
} from '@/components/form'
import { CurrencyField } from '@/features/shared/currency-select'
import { pricingBasisOptions, pricingSideOptions } from './pricing-options'

const optionalPricingSpec = z.string().transform((raw, ctx) => {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      ctx.addIssue({ code: 'custom', message: '高级计价规范必须是 JSON 对象' })
      return z.NEVER
    }
    return parsed as JsonObject
  } catch {
    ctx.addIssue({ code: 'custom', message: '高级计价规范必须是合法 JSON' })
    return z.NEVER
  }
})

const schema = z
  .object({
    name: requiredText('模板名称', 120),
    side: z.enum(['CUSTOMER', 'SUPPLIER']),
    currency: currencySchema,
    basis: z.enum(['PROVIDER_USAGE', 'REQUEST_COMPLETION', 'INPUT_CHARACTERS']),
    rates: rateRowsSchema,
    ceilings: ceilingRowsSchema,
    pricing_spec: optionalPricingSpec,
  })
  .refine(
    (value) => value.side === 'CUSTOMER' || value.currency !== SERVICE_POINTS,
    {
      path: ['currency'],
      error: '供应商价格须使用币种',
    }
  )

function MissingCeilings({ dimensions }: { dimensions: string[] }) {
  if (dimensions.length === 0) return null
  return (
    <Alert className='full'>
      <AlertTitle>{dimensions.join('、')} 没有填写预扣用量上限</AlertTitle>
      <AlertDescription>
        使用该价格的路由会因此拒绝请求，请填写大于 0
        的上限。如果该价格只用于模型市场展示，可以不填。
      </AlertDescription>
    </Alert>
  )
}

type TemplateDialogProps = { template?: PricingTemplate; onClose: () => void }

export function TemplateDialog({ template, onClose }: TemplateDialogProps) {
  return (
    <FormDialog
      title={template ? '编辑价格模板' : '新建价格模板'}
      description={
        template
          ? '保存后会生成新的价格版本，并自动更新引用该模板且未处于发布中的路由。价格用途和币种创建后不能修改。'
          : '单价按“每 N 个单位”填写，例如每 1000000 个 Token 收费 2.5。'
      }
      wide
      schema={schema}
      defaultValues={{
        name: template?.name ?? '',
        side: template?.side ?? 'CUSTOMER',
        currency: template?.currency ?? '',
        basis: template?.basis ?? 'PROVIDER_USAGE',
        rates: ratesToRows(template?.rates),
        ceilings: quantitiesToRows(template?.ceilings),
        pricing_spec: template?.pricingSpec
          ? JSON.stringify(template.pricingSpec, null, 2)
          : '',
      }}
      successText='价格模板已保存'
      refresh={['pricing-templates', 'routes', 'routing', 'models']}
      onSubmit={({
        side,
        currency,
        rates,
        ceilings,
        pricing_spec,
        ...values
      }) => {
        const body = {
          ...values,
          rates: rowsToRates(rates),
          ceilings: rowsToQuantities(ceilings),
          ...(pricing_spec !== null ? { pricing_spec } : {}),
        }
        return template
          ? catalogApi.updatePricingTemplate(template.id, {
              ...body,
              ...(template.pricingSpec && pricing_spec === null
                ? { pricing_spec: null }
                : {}),
            })
          : catalogApi.createPricingTemplate({ ...body, side, currency })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <TextField control={control} name='name' label='模板名称' />
          <SelectField
            control={control}
            name='side'
            label='价格用途'
            options={pricingSideOptions}
            disabled={!!template}
          />
          <CurrencyField
            control={control}
            name='currency'
            label='计价单位'
            includePoints={watch('side') === 'CUSTOMER'}
            disabled={!!template}
          />
          <SelectField
            control={control}
            name='basis'
            label='计费依据'
            options={pricingBasisOptions}
          />
          <div className='full'>
            <RatesField control={control} name='rates' label='计费项' />
          </div>
          <div className='full'>
            <CeilingsField
              control={control}
              name='ceilings'
              label='预扣用量上限'
              description='预扣费用时，各计量项使用的最大用量。output_tokens 的上限不能小于请求的最大输出 Token；请求没有指定时，按模型的最大输出 Token 计算。'
            />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='pricing_spec'
              label='高级计价规范 pricing_spec（JSON，选填）'
              description='支持阶梯长上下文（cliff/progressive）、媒体属性矩阵（matrix）、量化步长（quantizer）与独立推理费率；留空使用标准计费项。'
              rows={4}
              code
            />
          </div>
          <MissingCeilings
            dimensions={missingCeilings(
              watch('basis'),
              watch('rates'),
              watch('ceilings')
            )}
          />
        </>
      )}
    </FormDialog>
  )
}
