import { useDeferredValue, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@gateway/console-ui/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@gateway/console-ui/ui/popover'
import { Check, ChevronsUpDown } from 'lucide-react'
import { type AdminOrg } from '@/api/ops'

export function PricingOrgSelect({
  id,
  value,
  onValueChange,
  emptyValue,
  emptyLabel,
  placeholder = '选择组织',
  ariaLabel,
  disabled = false,
  initialOrgs = [],
  className,
}: {
  id?: string
  value: string
  onValueChange: (value: string) => void
  emptyValue?: string
  emptyLabel?: string
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  initialOrgs?: readonly AdminOrg[]
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [cachedSelected, setCachedSelected] = useState<AdminOrg | null>(null)
  const deferredSearch = useDeferredValue(search.trim())

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs-selector', deferredSearch],
    queryFn: () =>
      opsApi.listOrgs({
        limit: 100,
        ...(deferredSearch ? { q: deferredSearch } : {}),
      }),
    enabled: open || deferredSearch.length > 0 || initialOrgs.length === 0,
    staleTime: 30_000,
  })

  const orgs = useMemo(() => {
    const fetched = orgsQuery.data?.items ?? []
    if (deferredSearch) return fetched
    if (fetched.length > 0) return fetched
    return initialOrgs
  }, [orgsQuery.data?.items, deferredSearch, initialOrgs])

  const selectedOrg = useMemo(() => {
    if (!value || (emptyValue !== undefined && value === emptyValue)) {
      return null
    }
    return (
      orgs.find((item) => item.id === value) ??
      initialOrgs.find((item) => item.id === value) ??
      (cachedSelected?.id === value ? cachedSelected : null)
    )
  }, [value, emptyValue, orgs, initialOrgs, cachedSelected])

  const buttonText =
    emptyValue !== undefined && value === emptyValue
      ? (emptyLabel ?? placeholder)
      : selectedOrg
        ? `${selectedOrg.name} (${selectedOrg.settlement_currency})`
        : value
          ? value.slice(0, 12)
          : placeholder

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type='button'
          variant='outline'
          role='combobox'
          aria-expanded={open}
          aria-label={ariaLabel}
          disabled={disabled}
          className={cn(
            'h-9 w-full min-w-0 justify-between bg-[var(--bg-surface)] px-3 text-[13px] font-normal text-[var(--text-primary)]',
            className
          )}
        >
          <span className='truncate'>{buttonText}</span>
          <ChevronsUpDown
            className='size-3.5 shrink-0 text-[var(--text-muted)]'
            aria-hidden='true'
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-80 p-0'>
        <Command shouldFilter={false}>
          <CommandInput
            placeholder='搜索组织名称或 Slug…'
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandEmpty>
              {orgsQuery.isFetching ? '搜索组织中…' : '未找到匹配的组织'}
            </CommandEmpty>
            <CommandGroup>
              {emptyValue !== undefined && emptyLabel && (
                <CommandItem
                  value={emptyValue}
                  onSelect={() => {
                    setCachedSelected(null)
                    onValueChange(emptyValue)
                    setSearch('')
                    setOpen(false)
                  }}
                >
                  <Check
                    className={cn(
                      'size-3.5 shrink-0',
                      value === emptyValue ? 'opacity-100' : 'opacity-0'
                    )}
                  />
                  <span>{emptyLabel}</span>
                </CommandItem>
              )}
              {orgs.map((org) => {
                const isSelected = value === org.id
                return (
                  <CommandItem
                    key={org.id}
                    value={org.id}
                    onSelect={() => {
                      setCachedSelected(org)
                      onValueChange(org.id)
                      setSearch('')
                      setOpen(false)
                    }}
                  >
                    <Check
                      className={cn(
                        'size-3.5 shrink-0',
                        isSelected ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                    <div className='min-w-0 flex-1'>
                      <div className='truncate text-[12.5px] font-medium text-[var(--text-primary)]'>
                        {org.name} ({org.settlement_currency})
                      </div>
                      <div className='font-mono-tabular truncate text-[11px] text-[var(--text-muted)]'>
                        {org.slug} · {org.id.slice(0, 8)}
                      </div>
                    </div>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
