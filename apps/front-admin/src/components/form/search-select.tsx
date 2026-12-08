import { type ComponentProps, useState } from 'react'
import { ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { type Option } from './fields'
import { OptionList } from './option-list'

type SearchSelectProps = Omit<ComponentProps<'button'>, 'value'> & {
  value: string
  onValueChange: (value: string) => void
  options: readonly Option[]
  loading?: boolean
  allowCustom?: boolean
  emptyLabel?: string
}

export function SearchSelect({
  value,
  onValueChange,
  options,
  loading = false,
  allowCustom = false,
  emptyLabel,
  className,
  ...trigger
}: SearchSelectProps) {
  const [open, setOpen] = useState(false)
  const choices = emptyLabel
    ? [{ value: '', label: emptyLabel }, ...options]
    : options
  const selected = choices.find((option) => option.value === value)

  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          {...trigger}
          type='button'
          variant='outline'
          className={cn(
            'w-full min-w-0 justify-between font-normal',
            className
          )}
        >
          <span className='truncate'>
            {selected?.label || value || (loading ? '加载中…' : '请选择')}
          </span>
          <ChevronsUpDown className='opacity-50' />
        </Button>
      </PopoverTrigger>
      <PopoverContent className='w-96 max-w-[90vw] p-0' align='start'>
        <OptionList
          options={choices}
          selected={[value]}
          allowCustom={allowCustom}
          onSelect={(next) => {
            onValueChange(next)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
