import { z } from 'zod'
import { catalogApi } from '@/api'
import { type PricingTemplate } from '@/api/catalog'
import {
  ceilingRowsSchema,
  quantitiesToRows,
  rateRowsSchema,
  ratesToRows,
  rowsToQuantities,
  rowsToRates,
} from '@/lib/pricing'
import { currencySchema, requiredText } from '@/lib/validation'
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
      {({ control }) => (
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
              description='预扣费用时，各计量项使用的最大用量。'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}
