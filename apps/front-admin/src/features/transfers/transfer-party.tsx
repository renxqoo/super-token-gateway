import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { financeApi, usersApi } from '@/api'
import type { BillingAccount } from '@/api/finance'
import { fetchAll } from '@/api/pagination'
import { billingUnitLabel } from '@/lib/money'
import { Label } from '@/components/ui/label'
import { ErrorAlert } from '@/components/display/error-alert'
import { SearchSelect } from '@/components/form/search-select'

export type Party = {
  user?: { id: string; email: string }
  account?: BillingAccount
}

export function TransferParty({
  value,
  onChange,
  source: sourceParty,
}: {
  value: Party
  onChange: (party: Party) => void
  source?: Party
}) {
  const [search, setSearch] = useState('')
  const receiving = !!sourceParty
  const source = sourceParty?.account
  const label = receiving ? '转入' : '转出'
  const owner = value.user?.id
  const users = useQuery({
    queryKey: ['users', 'transfer', search.trim()],
    queryFn: () =>
      usersApi.list({
        limit: 30,
        offset: 0,
        status: 'ACTIVE',
        search: search.trim(),
      }),
  })
  const eligibleUsers = (users.data?.items ?? []).filter(
    (row) => row.id !== sourceParty?.user?.id
  )
  const accounts = useQuery({
    queryKey: ['billing-accounts', 'transfer', owner, source?.currency],
    queryFn: () =>
      fetchAll(
        (page) =>
          financeApi.listBillingAccounts({
            ...page,
            owner_user_id: owner,
            enabled: 'true',
            currency: source?.currency,
          }),
        Infinity
      ),
    enabled: Boolean(owner) && (!receiving || !!source),
  })
  const matches =
    accounts.data?.filter(
      (row) =>
        row.enabled &&
        row.id !== source?.id &&
        (!source || row.currency === source.currency)
    ) ?? []
  return (
    <section className='grid min-w-0 gap-3 sm:grid-cols-2'>
      <div className='min-w-0 space-y-2'>
        <Label htmlFor={label + '用户'}>{label}用户</Label>
        <SearchSelect
          id={label + '用户'}
          disabled={receiving && !source}
          value={owner ?? ''}
          loading={users.isFetching}
          searchPlaceholder='搜索用户名或邮箱'
          searchValue={search}
          onSearchChange={setSearch}
          shouldFilter={false}
          options={eligibleUsers.map((row) => ({
            value: row.id,
            label: row.display_name + ' · ' + row.email,
          }))}
          onValueChange={(id) => {
            const user = eligibleUsers.find((row) => row.id === id)
            if (user) onChange({ user })
            setSearch('')
          }}
        />
      </div>
      <div className='min-w-0 space-y-2'>
        <Label htmlFor={label + '账户'}>{label}账户</Label>
        <SearchSelect
          id={label + '账户'}
          disabled={!owner || accounts.isPending}
          value={value.account?.id ?? ''}
          loading={accounts.isFetching}
          options={matches.map((row) => ({
            value: row.id,
            label: [
              row.org_name,
              row.name,
              billingUnitLabel(row.currency),
              row.id.slice(-8),
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
          onValueChange={(id) =>
            onChange({
              ...value,
              account: matches.find((row) => row.id === id),
            })
          }
        />
        {owner && accounts.isSuccess && !matches.length && (
          <p className='text-xs text-muted-foreground'>
            没有符合条件的{label}账户
          </p>
        )}
      </div>
      {(users.error || accounts.error) && (
        <ErrorAlert error={users.error || accounts.error} />
      )}
    </section>
  )
}
