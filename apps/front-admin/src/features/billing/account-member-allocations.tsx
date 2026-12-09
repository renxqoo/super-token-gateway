import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi, type AdminEnterpriseAllocation } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'

function allocationStatusBadge(status: AdminEnterpriseAllocation['status']) {
  if (status === 'ACTIVE') return <Badge variant='secondary'>生效中</Badge>
  if (status === 'REVOKED') return <Badge variant='outline'>已收回</Badge>
  return <Badge variant='destructive'>已过期</Badge>
}

export function AccountMemberAllocations({
  accountId,
  memberId,
}: {
  accountId: string
  memberId?: string
}) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const query = useQuery({
    queryKey: [
      'wallet-member-allocations',
      accountId,
      memberId,
      search,
      page,
      pageSize,
    ],
    queryFn: () =>
      financeApi.listMemberAllocations(accountId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(memberId
          ? { member_id: memberId }
          : search.trim()
            ? { search: search.trim() }
            : {}),
      }),
  })
  const currency = query.data?.currency ?? 'USD'
  const columns: ColumnDef<AdminEnterpriseAllocation>[] = [
    {
      id: 'member',
      header: '成员',
      cell: ({ row }) =>
        row.original.member_display_name || row.original.member_email ? (
          <div className='min-w-0'>
            <div className='truncate font-medium'>
              {row.original.member_display_name ?? '—'}
            </div>
            {row.original.member_email && (
              <div className='truncate text-xs text-muted-foreground'>
                {row.original.member_email}
              </div>
            )}
          </div>
        ) : (
          <CopyableText value={row.original.member_id} />
        ),
    },
    {
      accessorKey: 'amount_atoms',
      header: '发放额度',
      cell: ({ row }) => (
        <Amount atoms={row.original.amount_atoms} currency={currency} compact />
      ),
    },
    {
      accessorKey: 'available_atoms',
      header: '剩余可用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.available_atoms}
          currency={currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'spent_atoms',
      header: '已消费',
      cell: ({ row }) => (
        <Amount atoms={row.original.spent_atoms} currency={currency} compact />
      ),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => allocationStatusBadge(row.original.status),
    },
    { accessorKey: 'reason', header: '说明' },
    {
      accessorKey: 'created_at',
      header: '分配时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
  ]
  if (memberId) {
    columns.push({
      accessorKey: 'expires_at',
      header: '到期时间',
      cell: ({ row }) =>
        row.original.expires_at
          ? formatDateTime(row.original.expires_at)
          : '长期有效',
    })
  }

  return (
    <SectionCard
      title={memberId ? '逐笔分配记录' : '成员额度分配'}
      description={
        memberId
          ? undefined
          : '支持按成员姓名或邮箱检索并分页查阅全部成员子额度状态。'
      }
      actions={
        !memberId && (
          <Input
            placeholder='搜索成员名称或邮箱…'
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
            className='h-8 w-56'
          />
        )
      }
    >
      <QueryContent query={query}>
        {({ items, total, total_granted_atoms }) => {
          const totalCount = total ?? items.length
          return (
            <div className='space-y-4'>
              {memberId && total_granted_atoms !== undefined && (
                <dl>
                  <dt className='text-sm text-muted-foreground'>
                    该资格累计发放（含已收回、已过期）
                  </dt>
                  <dd className='mt-1 text-lg font-semibold'>
                    <Amount atoms={total_granted_atoms} currency={currency} />
                  </dd>
                </dl>
              )}
              <DataGrid
                rows={items}
                columns={memberId ? columns.slice(1) : columns}
                getRowId={(item) => item.id}
                emptyText='暂无成员额度分配记录'
              />
              <Pager
                page={page}
                pageSize={pageSize}
                hasNext={page * pageSize < totalCount}
                total={totalCount}
                onChange={(patch) => {
                  if (patch.pageSize !== undefined) {
                    setPageSize(patch.pageSize)
                    setPage(1)
                    return
                  }
                  setPage(patch.page ?? 1)
                }}
              />
            </div>
          )
        }}
      </QueryContent>
    </SectionCard>
  )
}
