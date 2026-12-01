import { type FieldValues } from 'react-hook-form'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { type FieldProps } from './fields'

type FileFieldProps<In extends FieldValues, Out> = FieldProps<In, Out> & {
  accept?: string
}

export function FileField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  accept,
}: FileFieldProps<In, Out>) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field: { ref, name: fieldName, onBlur, onChange } }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              ref={ref}
              name={fieldName}
              type='file'
              accept={accept}
              disabled={disabled}
              onBlur={onBlur}
              onChange={(event) => onChange(event.target.files?.[0])}
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
