import { useState } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'

type OptionListProps = {
  options: readonly { value: string; label: string }[]
  selected: readonly string[]
  allowCustom?: boolean
  isValidCustom?: (value: string) => boolean
  search?: string
  onSearchChange?: (value: string) => void
  shouldFilter?: boolean
  loading?: boolean
  searchPlaceholder?: string
  onSelect: (value: string) => void
}

export function OptionList({
  options,
  selected,
  allowCustom = false,
  isValidCustom,
  search,
  onSearchChange,
  shouldFilter = true,
  loading = false,
  searchPlaceholder,
  onSelect,
}: OptionListProps) {
  const [internalText, setInternalText] = useState('')
  const controlled = search !== undefined
  const text = controlled ? search : internalText
  const setText = (next: string) => {
    if (!controlled) setInternalText(next)
    onSearchChange?.(next)
  }
  const custom = text.trim()
  const showCustom =
    allowCustom &&
    custom !== '' &&
    (isValidCustom ? isValidCustom(custom) : true) &&
    !options.some(({ value }) => value === custom)

  return (
    <Command shouldFilter={shouldFilter}>
      <CommandInput
        value={text}
        onValueChange={setText}
        placeholder={
          searchPlaceholder ?? (allowCustom ? '搜索或直接输入' : '搜索')
        }
      />
      <CommandList>
        <CommandEmpty>{loading ? '搜索中…' : '没有匹配项'}</CommandEmpty>
        <CommandGroup>
          {options.map(({ value, label }) => (
            <CommandItem
              key={value}
              value={`${label} ${value}`}
              onSelect={() => onSelect(value)}
            >
              <Check className={cn(!selected.includes(value) && 'opacity-0')} />
              <span className='min-w-0 flex-1 truncate'>{label}</span>
            </CommandItem>
          ))}
          {showCustom && (
            <CommandItem
              value={custom}
              onSelect={() => {
                onSelect(custom)
                setText('')
              }}
            >
              使用“{custom}”
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
