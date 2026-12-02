import { useState } from 'react'
import { type FieldValues } from 'react-hook-form'
import { ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { type FieldProps, type Option } from './fields'
import { OptionList } from './option-list'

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
  const [open, setOpen] = useState(false)
  const choices = emptyLabel
    ? [{ value: '', label: emptyLabel }, ...options]
    : options

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => {
        const selected = choices.find(({ value }) => value === field.value)
        return (
          <FormItem className='content-start'>
            <FormLabel>{label}</FormLabel>
            <Popover modal open={open} onOpenChange={setOpen}>
              <PopoverTrigger asChild>
                <FormControl>
                  <Button
                    ref={field.ref}
                    type='button'
                    variant='outline'
                    disabled={disabled}
                    onBlur={field.onBlur}
                    className='w-full min-w-0 justify-between font-normal'
                  >
                    <span className='truncate'>
                      {selected?.label ||
                        field.value ||
                        (loading ? '加载中…' : '请选择')}
                    </span>
                    <ChevronsUpDown className='opacity-50' />
                  </Button>
                </FormControl>
              </PopoverTrigger>
              <PopoverContent className='w-96 max-w-[90vw] p-0' align='start'>
                <OptionList
                  options={choices}
                  selected={[field.value]}
                  allowCustom={allowCustom}
                  onSelect={(value) => {
                    field.onChange(value)
                    setOpen(false)
                  }}
                />
              </PopoverContent>
            </Popover>
            {description && <FormDescription>{description}</FormDescription>}
            <FormMessage />
          </FormItem>
        )
      }}
    />
  )
}
