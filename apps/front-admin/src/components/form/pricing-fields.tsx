import { type FieldValues } from 'react-hook-form'
import { pricingDimensions, usageDimensions } from '@/lib/pricing'
import { type FieldProps } from './fields'
import { RowEditor } from './row-editor'

const rateColumns = [
  { key: 'price', label: '单价' },
  { key: 'per', label: '数量', prefix: '每' },
]
const quantityColumns = [{ key: 'quantity', label: '数量' }]
const emptyRate = { dimension: '', price: '', per: '1000000' }
const emptyQuantity = { dimension: '', quantity: '' }

export function RatesField<In extends FieldValues, Out>(
  props: FieldProps<In, Out>
) {
  return (
    <RowEditor
      {...props}
      dimensions={pricingDimensions}
      columns={rateColumns}
      emptyRow={emptyRate}
    />
  )
}

export function CeilingsField<In extends FieldValues, Out>(
  props: FieldProps<In, Out>
) {
  return (
    <RowEditor
      {...props}
      dimensions={pricingDimensions}
      columns={quantityColumns}
      emptyRow={emptyQuantity}
    />
  )
}

export function UsageField<In extends FieldValues, Out>(
  props: FieldProps<In, Out>
) {
  return (
    <RowEditor
      {...props}
      dimensions={usageDimensions}
      columns={quantityColumns}
      emptyRow={emptyQuantity}
    />
  )
}
