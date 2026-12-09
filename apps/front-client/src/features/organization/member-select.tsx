import { useEffect, useMemo, useState } from 'react'
import { type Control, type FieldPath, type FieldValues } from 'react-hook-form'
import { useQuery } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { ChevronsUpDown, X } from 'lucide-react'
import { type OrgMember } from '@/api/orgs'
import { statusLabel } from '@/lib/status'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { ComboboxField } from '@/components/form'
import { OptionList } from '@/components/form/option-list'

function formatMemberOptionLabel(member: OrgMember) {
  return `${member.display_name} (${member.email}) · ${statusLabel('orgRole', member.role)}`
}

export function MemberSelectField<In extends FieldValues, Out = In>({
  control,
  name,
  label,
  orgId,
  excludeUserId,
  emptyLabel,
  disabled,
}: {
  control: Control<In, unknown, Out>
  name: FieldPath<In>
  label: string
  orgId: string
  excludeUserId?: string
  emptyLabel?: string
  disabled?: boolean
}) {
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [search])

  const query = useQuery({
    queryKey: ['client-org-member-picker', orgId, debounced],
    queryFn: () =>
      orgsApi.listMembers(orgId, {
        limit: 30,
        offset: 0,
        ...(debounced ? { search: debounced } : {}),
      }),
    enabled: Boolean(orgId),
  })

  const options = useMemo(
    () =>
      (query.data?.items ?? [])
        .filter((member) => !excludeUserId || member.user_id !== excludeUserId)
        .map((member) => ({
          value: member.member_id,
          label: formatMemberOptionLabel(member),
        })),
    [query.data?.items, excludeUserId]
  )

  return (
    <ComboboxField
      control={control}
      name={name}
      label={label}
      disabled={disabled}
      options={options}
      loading={query.isFetching}
      allowCustom={false}
      emptyLabel={emptyLabel}
      search={search}
      onSearchChange={setSearch}
      shouldFilter={false}
      searchPlaceholder='搜索成员名称或邮箱…'
    />
  )
}

export function MemberFilterPicker({
  orgId,
  value,
  onChange,
  placeholder = '按归属成员筛选',
}: {
  orgId: string
  value: string
  onChange: (memberId: string) => void
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [selectedLabel, setSelectedLabel] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [search])

  const query = useQuery({
    queryKey: ['client-org-member-filter', orgId, debounced],
    queryFn: () =>
      orgsApi.listMembers(orgId, {
        limit: 30,
        offset: 0,
        ...(debounced ? { search: debounced } : {}),
      }),
    enabled: Boolean(orgId && (open || value)),
  })

  const options = useMemo(
    () => [
      { value: '', label: '全部成员' },
      ...(query.data?.items ?? []).map((member) => ({
        value: member.member_id,
        label: formatMemberOptionLabel(member),
      })),
    ],
    [query.data?.items]
  )

  const currentLabel =
    options.find((opt) => opt.value === value)?.label ||
    (value ? selectedLabel || value.slice(0, 8) : placeholder)

  return (
    <div className='flex items-center gap-1'>
      <Popover modal open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='h-9 w-64 justify-between font-normal'
          >
            <span className='truncate'>{currentLabel}</span>
            <ChevronsUpDown className='size-4 opacity-50' />
          </Button>
        </PopoverTrigger>
        <PopoverContent className='w-80 p-0' align='start'>
          <OptionList
            options={options}
            selected={[value]}
            allowCustom={false}
            search={search}
            onSearchChange={setSearch}
            shouldFilter={false}
            loading={query.isFetching}
            searchPlaceholder='搜索成员名称或邮箱…'
            onSelect={(next) => {
              const found = options.find((opt) => opt.value === next)
              setSelectedLabel(next && found ? found.label : '')
              onChange(next)
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
      {value && (
        <Button
          type='button'
          variant='ghost'
          size='icon'
          className='size-8'
          aria-label='清除成员筛选'
          onClick={() => {
            setSelectedLabel('')
            onChange('')
          }}
        >
          <X className='size-4' />
        </Button>
      )}
    </div>
  )
}
