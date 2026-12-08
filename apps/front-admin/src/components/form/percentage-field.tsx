import { type FieldValues, useWatch } from 'react-hook-form'
import { type FieldProps, TextField } from './fields'

export function PercentageField<In extends FieldValues, Out>({
  description,
  approximate,
  ...props
}: FieldProps<In, Out> & { approximate?: boolean }) {
  const value = useWatch({ control: props.control, name: props.name })
  return (
    <TextField
      {...props}
      inputMode='decimal'
      suffix={String(value).trimEnd().endsWith('%') ? undefined : '%'}
      description={
        <>
          {description}
          {' 精确分数可在同一框输入，例如 100/3 表示三分之一倍。'}
          {approximate && (
            <span className='mt-1 block'>
              原比例以约值显示。保留该值将沿用已保存的精确比例。
            </span>
          )}
        </>
      }
    />
  )
}
