import { useId } from 'react'
import { type FieldValues } from 'react-hook-form'
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { type FieldProps } from '@/components/form/fields'
import { MultiSelect } from '@/components/form/multi-select'
import { operationOptions } from '@/features/shared/options'

export function OperationAllowlistField<In extends FieldValues, Out>({
  control,
  name,
  operations,
}: Pick<FieldProps<In, Out>, 'control' | 'name'> & { operations: string[] }) {
  const switchId = useId()
  const options = operationOptions.filter((option) =>
    operations.includes(option.value)
  )
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <div className='flex items-center justify-between gap-4 rounded-md border p-3'>
            <Label htmlFor={switchId}>继承模型开放的 API</Label>
            <Switch
              id={switchId}
              checked={field.value === null}
              onCheckedChange={(inherit) => field.onChange(inherit ? null : [])}
            />
          </div>
          {field.value !== null && (
            <>
              <FormLabel>允许的 API</FormLabel>
              <FormControl>
                <MultiSelect
                  value={field.value}
                  onChange={field.onChange}
                  options={options}
                />
              </FormControl>
            </>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
