import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { financeApi } from '@/api'
import { SearchSelect } from '@/components/form/search-select'
import { useChannels, useModels, useUpstreamAccounts } from './entity-options'

type FilterControlProps = {
  id: string
  value: string
  onValueChange: (value: string) => void
}

const uuidRegex =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function BillingAccountFilter({
  id,
  value,
  onValueChange,
}: FilterControlProps) {
  const [search, setSearch] = useState('')
  const trimmed = search.trim()
  const listQuery = useQuery({
    queryKey: ['billing-accounts', 'remote-options', trimmed],
    queryFn: () =>
      financeApi.listBillingAccounts({
        limit: 30,
        offset: 0,
        ...(trimmed ? { search: trimmed } : {}),
      }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
  const selectedQuery = useQuery({
    queryKey: ['billing-accounts', 'remote-selected', value],
    queryFn: () =>
      financeApi.listBillingAccounts({
        limit: 5,
        offset: 0,
        search: value,
      }),
    enabled:
      Boolean(value) &&
      !(listQuery.data?.items ?? []).some((row) => row.id === value),
    staleTime: 60_000,
  })
  const options = (listQuery.data?.items ?? []).map((row) => ({
    value: row.id,
    label: `${row.name}（${row.currency}${row.enterpriseManaged ? ' · 企业' : ''}）`,
  }))
  const matchedSelected = selectedQuery.data?.items.find(
    (row) => row.id === value
  )
  const selectedLabel = matchedSelected
    ? `${matchedSelected.name}（${matchedSelected.currency}${matchedSelected.enterpriseManaged ? ' · 企业' : ''}）`
    : undefined

  return (
    <SearchSelect
      id={id}
      value={value}
      onValueChange={onValueChange}
      options={options}
      selectedLabel={selectedLabel}
      loading={listQuery.isFetching}
      allowCustom
      isValidCustom={(val) => uuidRegex.test(val)}
      emptyLabel='全部账户'
      searchValue={search}
      onSearchChange={setSearch}
      shouldFilter={false}
      className='h-8 w-56'
    />
  )
}

export function ChannelFilter({
  id,
  value,
  onValueChange,
}: FilterControlProps) {
  const channels = useChannels()
  return (
    <SearchSelect
      id={id}
      value={value}
      onValueChange={onValueChange}
      options={channels.options}
      loading={channels.loading}
      allowCustom
      emptyLabel='全部渠道'
      className='h-8 w-52'
    />
  )
}

export function UpstreamAccountFilter({
  id,
  value,
  onValueChange,
}: FilterControlProps) {
  const accounts = useUpstreamAccounts()
  return (
    <SearchSelect
      id={id}
      value={value}
      onValueChange={onValueChange}
      options={accounts.options}
      loading={accounts.loading}
      allowCustom
      emptyLabel='全部上游账户'
      className='h-8 w-52'
    />
  )
}

export function ModelFilter({ id, value, onValueChange }: FilterControlProps) {
  const models = useModels()
  return (
    <SearchSelect
      id={id}
      value={value}
      onValueChange={onValueChange}
      options={models.options}
      loading={models.loading}
      allowCustom
      emptyLabel='全部模型'
      className='h-8 w-56'
    />
  )
}
