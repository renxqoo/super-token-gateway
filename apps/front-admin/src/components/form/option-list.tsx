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
  onSelect: (value: string) => void
}

export function OptionList({
  options,
  selected,
  allowCustom = false,
  onSelect,
}: OptionListProps) {
  const [text, setText] = useState('')
  const custom = text.trim()
  const showCustom =
    allowCustom &&
    custom !== '' &&
    !options.some(({ value }) => value === custom)

  return (
    <Command>
      <CommandInput
        value={text}
        onValueChange={setText}
        placeholder={allowCustom ? '搜索或直接输入' : '搜索'}
      />
      <CommandList>
        <CommandEmpty>没有匹配项</CommandEmpty>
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
