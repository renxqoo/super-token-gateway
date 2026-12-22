import { type FieldValues } from 'react-hook-form'
import { X } from 'lucide-react'
import { parseTagList } from '@/lib/tags'
import { Badge } from '@/components/ui/badge'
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

export function TagInputField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  placeholder,
}: FieldProps<In, Out> & { placeholder?: string }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => {
        const rawValue = typeof field.value === 'string' ? field.value : ''
        const items = parseTagList(rawValue)
        return (
          <FormItem className='content-start'>
            <FormLabel>{label}</FormLabel>
            <FormControl>
              <Input
                {...field}
                value={rawValue}
                disabled={disabled}
                placeholder={placeholder}
                autoComplete='off'
              />
            </FormControl>
            {items.length > 0 && (
              <div className='flex flex-wrap gap-1 pt-1'>
                {items.map((item) => (
                  <Badge key={item} variant='secondary' className='gap-1'>
                    <span className='font-mono text-xs'>{item}</span>
                    {!disabled && (
                      <button
                        type='button'
                        aria-label={`移除 ${item}`}
                        onClick={() => {
                          const next = items.filter(
                            (current) => current !== item
                          )
                          field.onChange(next.join(', '))
                        }}
                      >
                        <X className='size-3' />
                      </button>
                    )}
                  </Badge>
                ))}
              </div>
            )}
            {description && <FormDescription>{description}</FormDescription>}
            <FormMessage />
          </FormItem>
        )
      }}
    />
  )
}
