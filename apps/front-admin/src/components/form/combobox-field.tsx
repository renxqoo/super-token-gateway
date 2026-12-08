import { type FieldValues } from 'react-hook-form'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { type FieldProps, type Option } from './fields'
import { SearchSelect } from './search-select'

type ComboboxFieldProps<In extends FieldValues, Out> = FieldProps<In, Out> & {
  options: readonly Option[]
  loading?: boolean
  allowCustom?: boolean
  emptyLabel?: string
}

export function ComboboxField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  options,
  loading = false,
  allowCustom = true,
  emptyLabel,
}: ComboboxFieldProps<In, Out>) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <SearchSelect
              ref={field.ref}
              value={field.value}
              disabled={disabled}
              onBlur={field.onBlur}
              onValueChange={field.onChange}
              options={options}
              loading={loading}
              allowCustom={allowCustom}
              emptyLabel={emptyLabel}
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
