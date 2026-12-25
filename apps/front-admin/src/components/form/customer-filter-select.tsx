import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { cn } from '@gateway/console-ui/lib/utils'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { Badge } from '@gateway/console-ui/ui/badge'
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
import { Check, ChevronsUpDown, X } from 'lucide-react'

type CustomerFilterSelectProps = {
  value: string
  onChange: (nextOrgId: string) => void
  ariaLabel?: string
  className?: string
}

export function CustomerFilterSelect({
  value,
  onChange,
  ariaLabel = '按客户筛选',
  className,
}: CustomerFilterSelectProps) {
  const [open, setOpen] = useState(false)
  const [searchText, setSearchText] = useState('')

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs', 'selector'],
    queryFn: () => opsApi.listOrgs({ limit: 100, include_internal: 'true' }),
    staleTime: 30_000,
    retry: false,
  })

  const orgs = useMemo(
    () => orgsQuery.data?.items ?? [],
    [orgsQuery.data?.items]
  )
  const selectedOrg = useMemo(
    () => orgs.find((item) => item.id === value) ?? null,
    [orgs, value]
  )

  const trimmedSearch = searchText.trim()
  const searchIsUnlistedUuid =
    uuidSchema.safeParse(trimmedSearch).success &&
    !orgs.some((item) => item.id === trimmedSearch)

  const buttonLabel = !value
    ? '全部客户'
    : selectedOrg
      ? `${selectedOrg.name} (${selectedOrg.settlement_currency})`
      : `客户 ${value.slice(0, 8)}…`

  return (
    <div className={cn('inline-flex items-center gap-1', className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type='button'
            variant='outline'
            role='combobox'
            aria-expanded={open}
            aria-label={ariaLabel}
            className='h-9 w-56 justify-between bg-[var(--bg-surface)] px-3 text-[12.5px] font-normal text-[var(--text-primary)]'
          >
            <span className='truncate'>{buttonLabel}</span>
            <ChevronsUpDown
              className='size-3.5 shrink-0 text-[var(--text-muted)]'
              aria-hidden='true'
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent align='start' className='w-80 p-0'>
          <Command>
            <CommandInput
              placeholder='搜索客户名称、Slug 或 UUID…'
              value={searchText}
              onValueChange={setSearchText}
            />
            <CommandList>
              <CommandEmpty>未找到匹配的客户</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value='__all__ 全部客户'
                  onSelect={() => {
                    onChange('')
                    setSearchText('')
                    setOpen(false)
                  }}
                >
                  <Check
                    className={cn(
                      'size-3.5 shrink-0',
                      !value ? 'opacity-100' : 'opacity-0'
                    )}
                  />
                  <span className='font-medium'>全部客户</span>
                </CommandItem>
                {orgs.map((org) => {
                  const isSelected = value === org.id
                  return (
                    <CommandItem
                      key={org.id}
                      value={`${org.name} ${org.slug} ${org.id} ${org.owner_email ?? ''}`}
                      onSelect={() => {
                        onChange(org.id)
                        setSearchText('')
                        setOpen(false)
                      }}
                      className='items-start py-2'
                    >
                      <Check
                        className={cn(
                          'mt-0.5 size-3.5 shrink-0',
                          isSelected ? 'opacity-100' : 'opacity-0'
                        )}
                      />
                      <div className='min-w-0 flex-1 space-y-0.5'>
                        <div className='flex flex-wrap items-center gap-1.5'>
                          <span className='truncate text-[12.5px] font-medium text-[var(--text-primary)]'>
                            {org.name}
                          </span>
                          <Badge
                            variant={org.kind === 'TEAM' ? 'info' : 'secondary'}
                            className='px-1.5 py-0 text-[10px]'
                          >
                            {org.kind === 'TEAM' ? '组织客户' : '个人客户'}
                          </Badge>
                          {org.is_internal && (
                            <Badge
                              variant='secondary'
                              className='px-1.5 py-0 text-[10px]'
                            >
                              内部调试
                            </Badge>
                          )}
                        </div>
                        <div className='font-mono-tabular truncate text-[11px] text-[var(--text-muted)]'>
                          {org.slug} · {org.settlement_currency}
                        </div>
                      </div>
                    </CommandItem>
                  )
                })}
                {searchIsUnlistedUuid && (
                  <CommandItem
                    value={trimmedSearch}
                    onSelect={() => {
                      onChange(trimmedSearch)
                      setSearchText('')
                      setOpen(false)
                    }}
                  >
                    <Check className='size-3.5 shrink-0 opacity-0' />
                    <span className='font-mono-tabular truncate text-[12px]'>
                      按 UUID 筛选：{trimmedSearch}
                    </span>
                  </CommandItem>
                )}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && (
        <Button
          type='button'
          size='icon'
          variant='ghost'
          aria-label='清除客户筛选'
          className='size-8 text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          onClick={() => onChange('')}
        >
          <X className='size-3.5' />
        </Button>
      )}
    </div>
  )
}
