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
  isValidCustom?: (value: string) => boolean
  emptyLabel?: string
  search?: string
  onSearchChange?: (value: string) => void
  shouldFilter?: boolean
  searchPlaceholder?: string
  resolveLabel?: (value: string) => string | undefined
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
  search,
  onSearchChange,
  shouldFilter = true,
  searchPlaceholder,
  resolveLabel,
}: ComboboxFieldProps<In, Out>) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<{ value: string; label: string } | null>(
    null
  )
  const choices = emptyLabel
    ? [{ value: '', label: emptyLabel }, ...options]
    : options

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => {
        const selected = choices.find(({ value }) => value === field.value)
        const cachedLabel =
          picked && picked.value === field.value ? picked.label : undefined
        const displayLabel =
          selected?.label ||
          cachedLabel ||
          (typeof field.value === 'string' && field.value
            ? resolveLabel?.(field.value) || field.value
            : '') ||
          (loading ? '加载中…' : '请选择')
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
                    <span className='truncate'>{displayLabel}</span>
                    <ChevronsUpDown className='opacity-50' />
                  </Button>
                </FormControl>
              </PopoverTrigger>
              <PopoverContent className='w-96 max-w-[90vw] p-0' align='start'>
                <OptionList
                  options={choices}
                  selected={[field.value]}
                  allowCustom={allowCustom}
                  isValidCustom={isValidCustom}
                  search={search}
                  onSearchChange={onSearchChange}
                  shouldFilter={shouldFilter}
                  loading={loading}
                  searchPlaceholder={searchPlaceholder}
                  onSelect={(value) => {
                    const match = choices.find((item) => item.value === value)
                    setPicked(match ? { value, label: match.label } : null)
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
