import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { RefreshCw } from 'lucide-react'
import { type EnterpriseOverrun } from '@/api/finance'
import { toPageQuery, toPageView } from '@/api/pagination'
import { formatDateTime } from '@/lib/datetime'
import { defaultPageSize } from '@/lib/list-search'
import { useListState } from '@/hooks/use-list-state'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatCard } from '@/components/display/stat-card'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  DataGrid,
  FilterBar,
  Pager,
  type FilterField,
} from '@/components/resource-table'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { BillingAccountName } from '@/features/shared/entity-name'
import { FinanceExportButton } from '@/features/shared/finance-export-button'

const filters: FilterField[] = [
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

const columns: ColumnDef<EnterpriseOverrun>[] = [
  {
    accessorKey: 'created_at',
    header: '时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
  {
    accessorKey: 'request_id',
    header: '请求',
    cell: ({ row }) => (
      <Link
        to='/requests/$requestId'
        params={{ requestId: row.original.request_id }}
        search={{ from: 'reconciliation' }}
        className='font-mono text-xs underline underline-offset-4'
      >
        {row.original.request_id.slice(0, 8)}
      </Link>
    ),
  },
  {
    accessorKey: 'billing_account_id',
    header: '计费账户',
    cell: ({ row }) => (
      <BillingAccountName
        id={row.original.billing_account_id}
        name={row.original.billing_account_name}
        currency={row.original.currency}
      />
    ),
  },
  {
    accessorKey: 'member_id',
    header: '归属成员',
    cell: ({ row: { original } }) =>
      original.member_display_name || original.member_email ? (
        <div className='space-y-0.5 text-xs'>
          <div className='font-medium'>
            {original.member_display_name ?? original.member_email}
          </div>
          {original.member_display_name && original.member_email && (
            <div className='text-muted-foreground'>{original.member_email}</div>
          )}
        </div>
      ) : (
        <CopyableText value={original.member_id} />
      ),
  },
  {
    accessorKey: 'authorized_atoms',
    header: '授权金额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.authorized_atoms} currency={original.currency} />
    ),
  },
  {
    accessorKey: 'actual_atoms',
    header: '实际金额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.actual_atoms} currency={original.currency} />
    ),
  },
  {
    accessorKey: 'overrun_atoms',
    header: '超额金额',
    cell: ({ row: { original } }) => (
      <Amount
        atoms={original.overrun_atoms}
        currency={original.currency}
        className='font-medium text-destructive'
      />
    ),
  },
]

export function EnterpriseOverrunsPage() {
  const { search, updateSearch } = useListState()
  const page = search.page ?? 1
  const pageSize = search.pageSize ?? defaultPageSize
  const billingAccountId =
    typeof search.billing_account_id === 'string'
      ? search.billing_account_id
      : undefined
  const from = typeof search.from === 'string' ? search.from : undefined
  const to = typeof search.to === 'string' ? search.to : undefined
  const activeFilters = {
    billing_account_id: billingAccountId,
    from,
    to,
  }

  const query = useQuery({
    queryKey: ['enterprise-overruns', 'list', page, pageSize, activeFilters],
    queryFn: () =>
      financeApi.listOverruns({
        ...activeFilters,
        ...toPageQuery(page, pageSize),
      }),
    placeholderData: keepPreviousData,
  })

  return (
    <PageLayout
      title='企业超额'
      description='查看实际费用超过成员授权额度的企业请求与超额汇总，支持按时间筛选与导出。'
    >
      <div className='flex flex-wrap items-end justify-between gap-3'>
        <FilterBar
          fields={filters}
          value={search}
          onApply={(patch) => updateSearch({ ...patch, page: undefined })}
        />
        <div className='flex gap-2'>
          <Button
            size='sm'
            variant='outline'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw className={query.isFetching ? 'animate-spin' : ''} />
            刷新
          </Button>
          <FinanceExportButton
            type='enterprise_overruns'
            filenamePrefix='enterprise-overruns'
            filters={activeFilters}
          />
        </div>
      </div>

      <QueryContent query={query}>
        {(data) => {
          const view = toPageView(data, page, pageSize)
          return (
            <div className='space-y-4'>
              {data.summary_by_currency &&
                data.summary_by_currency.length > 0 && (
                  <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
                    {data.summary_by_currency.map((item) => (
                      <StatCard
                        key={item.currency}
                        label={`${item.currency} 超额合计`}
                        value={
                          <Amount
                            atoms={item.total_overrun_atoms}
                            currency={item.currency}
                            compact
                          />
                        }
                        hint={`共 ${item.count} 笔超额请求`}
                      />
                    ))}
                  </div>
                )}
              <DataGrid
                rows={view.rows}
                columns={columns}
                getRowId={(item) => item.request_id}
                stale={query.isPlaceholderData}
                emptyText='没有超额请求'
                columnOptions
              />
              <Pager
                page={page}
                pageSize={pageSize}
                hasNext={view.hasNext}
                total={view.total}
                onChange={updateSearch}
              />
            </div>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
