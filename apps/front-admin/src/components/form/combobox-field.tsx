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
  isValidCustom?: (value: string) => boolean
  emptyLabel?: string
  selectedLabel?: string
  searchValue?: string
  onSearchChange?: (value: string) => void
  shouldFilter?: boolean
  searchPlaceholder?: string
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
  isValidCustom,
  emptyLabel,
  selectedLabel,
  searchValue,
  onSearchChange,
  shouldFilter = true,
  searchPlaceholder,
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
              isValidCustom={isValidCustom}
              emptyLabel={emptyLabel}
              selectedLabel={selectedLabel}
              searchValue={searchValue}
              onSearchChange={onSearchChange}
              shouldFilter={shouldFilter}
              searchPlaceholder={searchPlaceholder}
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
