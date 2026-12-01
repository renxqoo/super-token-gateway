import { z } from 'zod'
import { catalogApi } from '@/api'
import { type PricingTemplate } from '@/api/catalog'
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
} from '@/components/form'
import { pricingBasisOptions, pricingSideOptions } from './pricing-options'

const schema = z.object({
  name: requiredText('模板名称', 120),
  side: z.enum(['CUSTOMER', 'SUPPLIER']),
  currency: currencySchema,
  basis: z.enum(['PROVIDER_USAGE', 'REQUEST_COMPLETION', 'INPUT_CHARACTERS']),
  rates: rateRowsSchema,
  ceilings: ceilingRowsSchema,
})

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
          ? '保存后会生成新的价格版本。价格用途和币种创建后不能修改。'
          : '单价按“每 N 个单位”填写，例如每 1000000 个 Token 收费 2.5。'
      }
      wide
      schema={schema}
      defaultValues={{
        name: template?.name ?? '',
        side: template?.side ?? 'CUSTOMER',
        currency: template?.currency ?? 'USD',
        basis: template?.basis ?? 'PROVIDER_USAGE',
        rates: ratesToRows(template?.rates),
        ceilings: quantitiesToRows(template?.ceilings),
      }}
      successText='价格模板已保存'
      refresh={['pricing-templates']}
      onSubmit={({ side, currency, rates, ceilings, ...values }) => {
        const body = {
          ...values,
          rates: rowsToRates(rates),
          ceilings: rowsToQuantities(ceilings),
        }
        return template
          ? catalogApi.updatePricingTemplate(template.id, body)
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
          <TextField
            control={control}
            name='currency'
            label='币种'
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
