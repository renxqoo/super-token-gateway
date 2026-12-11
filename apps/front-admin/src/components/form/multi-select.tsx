import { ChevronsUpDown, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { OptionList } from './option-list'

type MultiSelectProps = Omit<
  React.ComponentProps<'button'>,
  'value' | 'onChange'
> & {
  value: string[]
  onChange: (value: string[]) => void
  options: readonly { value: string; label: string }[]
  allowCustom?: boolean
  emptyLabel?: string
}

export function MultiSelect({
  value,
  onChange,
  options,
  allowCustom,
  emptyLabel = '请选择',
  disabled,
  ...props
}: MultiSelectProps) {
  function toggle(item: string) {
    onChange(
      value.includes(item)
        ? value.filter((current) => current !== item)
        : [...value, item]
    )
  }

  return (
    <div className='space-y-2'>
      <Popover modal>
        <PopoverTrigger asChild>
          <Button
            {...props}
            type='button'
            variant='outline'
            disabled={disabled}
            className='w-full justify-between font-normal'
          >
            {value.length > 0 ? `已选 ${value.length} 项` : emptyLabel}
            <ChevronsUpDown className='opacity-50' />
          </Button>
        </PopoverTrigger>
        <PopoverContent className='w-80 p-0' align='start'>
          <OptionList
            options={options}
            selected={value}
            allowCustom={allowCustom}
            onSelect={toggle}
          />
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <div className='flex flex-wrap gap-1'>
          {value.map((item) => {
            const label =
              options.find((option) => option.value === item)?.label ?? item
            return (
              <Badge key={item} variant='secondary'>
                {label}
                <button
                  type='button'
                  disabled={disabled}
                  aria-label={`移除 ${label}`}
                  onClick={() => toggle(item)}
                >
                  <X className='size-3' />
                </button>
              </Badge>
            )
          })}
        </div>
      )}
    </div>
  )
}
