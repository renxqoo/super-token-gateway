import { useMemo } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { RefreshCw } from 'lucide-react'
import {
  type CustomerPeriodStatementRow,
  type CustomerPeriodStatementTotalRow,
  type SupplierPeriodStatementRow,
  type SupplierPeriodStatementTotalRow,
} from '@/api/finance'
import { toPageQuery } from '@/api/pagination'
import { defaultPageSize } from '@/lib/list-search'
import { billingUnitLabel } from '@/lib/money'
import { useListState } from '@/hooks/use-list-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import {
  DataGrid,
  FilterBar,
  Pager,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import {
  BillingUnitFilter,
  FiatCurrencyFilter,
} from '@/features/shared/currency-select'
import {
  BillingAccountFilter,
  UpstreamAccountFilter,
} from '@/features/shared/entity-filter'
import { BillingAccountName } from '@/features/shared/entity-name'
import { FinanceExportButton } from '@/features/shared/finance-export-button'

type StatementRange = 'this_month' | 'last_month' | '7d' | '30d' | 'all'

const statementRanges: StatementRange[] = [
  'this_month',
  'last_month',
  '7d',
  '30d',
  'all',
]

const rangeLabels: Record<StatementRange, string> = {
  this_month: '本月',
  last_month: '上月',
  '7d': '近 7 天',
  '30d': '近 30 天',
  all: '全部期间',
}

function resolveStatementRange(
  search: Record<string, unknown>,
  now: Date
): {
  activeRange: StatementRange | undefined
  from: string | undefined
  to: string | undefined
} {
  const rawFrom = typeof search.from === 'string' ? search.from : undefined
  const rawTo = typeof search.to === 'string' ? search.to : undefined
  if (rawFrom || rawTo) {
    return { activeRange: undefined, from: rawFrom, to: rawTo }
  }
  const rawRange =
    typeof search.range === 'string' &&
    (statementRanges as string[]).includes(search.range)
      ? (search.range as StatementRange)
      : 'this_month'
  if (rawRange === 'all') {
    return { activeRange: 'all', from: undefined, to: undefined }
  }
  if (rawRange === 'this_month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1)
    return {
      activeRange: 'this_month',
      from: start.toISOString(),
      to: undefined,
    }
  }
  if (rawRange === 'last_month') {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    const end = new Date(now.getFullYear(), now.getMonth(), 1)
    return {
      activeRange: 'last_month',
      from: start.toISOString(),
      to: end.toISOString(),
    }
  }
  const days = rawRange === '7d' ? 7 : 30
  const start = new Date(now.getTime() - days * 86_400_000)
  return { activeRange: rawRange, from: start.toISOString(), to: undefined }
}

function ReconciledBadge({ reconciled }: { reconciled: boolean }) {
  return reconciled ? (
    <Badge
      variant='secondary'
      className='bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
    >
      账平
    </Badge>
  ) : (
    <Badge variant='destructive'>不平</Badge>
  )
}

function PeriodQuickButtons({
  activeRange,
  onSelect,
}: {
  activeRange: StatementRange | undefined
  onSelect: (range: StatementRange) => void
}) {
  return (
    <div className='flex flex-wrap gap-1.5' role='group' aria-label='账期范围'>
      {statementRanges.map((option) => (
        <Button
          key={option}
          size='sm'
          variant={activeRange === option ? 'secondary' : 'outline'}
          aria-pressed={activeRange === option}
          onClick={() => onSelect(option)}
        >
          {rangeLabels[option]}
        </Button>
      ))}
    </div>
  )
}

const supplierFilters: FilterField[] = [
  { key: 'account_id', label: '上游账户', control: UpstreamAccountFilter },
  { key: 'currency', label: '原币种', control: FiatCurrencyFilter },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

function SupplierTotalCard({ row }: { row: SupplierPeriodStatementTotalRow }) {
  return (
    <SectionCard
      title={`${row.currency} 汇总（${row.account_count} 个上游账户）`}
      actions={<ReconciledBadge reconciled={row.reconciled} />}
    >
      <DetailList
        className='xl:grid-cols-6'
        items={[
          {
            label: '期初余额',
            value: (
              <Amount
                atoms={row.opening_balance_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '本期充值 (+)',
            value: (
              <Amount
                atoms={row.period_recharge_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '本期上游成本 (-)',
            value: (
              <Amount
                atoms={row.period_cost_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '本期调账净额 (±)',
            value: (
              <Amount
                atoms={row.period_adjustment_net_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '期末余额 (=)',
            value: (
              <Amount
                atoms={row.closing_balance_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '待对账 / 待复核风险',
            value: (
              <div className='space-y-0.5 text-xs'>
                <div>
                  挂起：
                  <Amount
                    atoms={row.unknown_reserved_atoms}
                    currency={row.currency}
                    compact
                  />
                  （{row.unknown_attempt_count} 笔）
                </div>
                {row.pending_overrun_count > 0 && (
                  <div className='text-destructive'>
                    超预扣：
                    <Amount
                      atoms={row.pending_overrun_excess_atoms}
                      currency={row.currency}
                      compact
                    />
                    （{row.pending_overrun_count} 笔）
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
    </SectionCard>
  )
}

export function SupplierStatementTab() {
  const navigate = useNavigate()
  const { search, updateSearch } = useListState()
  const period = useMemo(
    () => resolveStatementRange(search, new Date()),
    [search]
  )
  const accountId =
    typeof search.account_id === 'string' ? search.account_id : undefined
  const currency =
    typeof search.currency === 'string' ? search.currency : undefined

  const query = useQuery({
    queryKey: [
      'supplier-statement',
      accountId,
      currency,
      period.from,
      period.to,
    ],
    queryFn: () =>
      financeApi.getSupplierStatement({
        account_id: accountId,
        currency,
        from: period.from,
        to: period.to,
      }),
    placeholderData: keepPreviousData,
  })

  const columns: ColumnDef<SupplierPeriodStatementRow>[] = [
    {
      id: 'account',
      header: '上游账户',
      cell: ({ row: { original } }) => (
        <div className='space-y-1'>
          <div className='font-medium'>
            {original.account_name ?? original.account_id.slice(0, 8)}
          </div>
          {original.account_state && original.account_state !== 'ACTIVE' && (
            <StatusBadge domain='upstream' value={original.account_state} />
          )}
        </div>
      ),
    },
    {
      accessorKey: 'currency',
      header: '原币种',
      cell: ({ row }) => (
        <Badge variant='outline' className='font-mono'>
          {row.original.currency}
        </Badge>
      ),
    },
    {
      accessorKey: 'opening_balance_atoms',
      header: '期初余额',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.opening_balance_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_recharge_atoms',
      header: '本期充值 (+)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_recharge_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_cost_atoms',
      header: '本期成本 (-)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_cost_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_adjustment_net_atoms',
      header: '本期调账 (±)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_adjustment_net_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'closing_balance_atoms',
      header: '期末余额 (=)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.closing_balance_atoms}
          currency={original.currency}
          compact
          className='font-medium'
        />
      ),
    },
    {
      id: 'reconciled',
      header: '勾稽',
      cell: ({ row }) => (
        <ReconciledBadge reconciled={row.original.reconciled} />
      ),
    },
    {
      id: 'risk',
      header: '当前预占 / 待核风险',
      cell: ({ row: { original } }) => (
        <div className='space-y-0.5 text-xs'>
          <div className='text-muted-foreground'>
            在途预占：
            <Amount
              atoms={original.live_reserved_atoms}
              currency={original.currency}
              compact
            />
          </div>
          {original.unknown_attempt_count > 0 && (
            <div className='text-amber-600'>
              待对账 {original.unknown_attempt_count} 笔（
              <Amount
                atoms={original.unknown_reserved_atoms}
                currency={original.currency}
                compact
              />
              ）
            </div>
          )}
          {original.pending_overrun_count > 0 && (
            <div className='text-destructive'>
              超预扣 {original.pending_overrun_count} 笔（
              <Amount
                atoms={original.pending_overrun_excess_atoms}
                currency={original.currency}
                compact
              />
              ）
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => (
        <RowActions
          actions={[
            {
              label: '查看上游资金流水',
              onSelect: () =>
                void navigate({
                  to: '/finance/flows',
                  search: {
                    tab: 'transactions',
                    side: 'SUPPLIER',
                    account_id: original.account_id,
                    currency: original.currency,
                  },
                }),
            },
            {
              label: '查看相关异常请求',
              onSelect: () =>
                void navigate({
                  to: '/finance/reconciliation',
                  search: { account_id: original.account_id },
                }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='rounded-lg border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground'>
        按<strong>上游账户和原币种</strong>核对供应商账单。余额按以下公式计算。
        <span className='font-medium text-foreground'>
          期初余额 + 本期充值 − 本期上游成本 ± 本期调账净额 = 期末余额
        </span>
        。
      </div>

      <div className='flex flex-wrap items-end justify-between gap-3'>
        <div className='flex flex-wrap items-end gap-3'>
          <PeriodQuickButtons
            activeRange={period.activeRange}
            onSelect={(range) =>
              updateSearch({ range, from: undefined, to: undefined })
            }
          />
          <FilterBar
            fields={supplierFilters}
            value={search}
            onApply={(patch) =>
              updateSearch({
                ...patch,
                ...(patch.from || patch.to ? { range: undefined } : {}),
              })
            }
          />
        </div>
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
            type='supplier_statement'
            filenamePrefix='supplier-statement'
            label='导出 CSV'
            filters={{
              account_id: accountId,
              currency,
              from: period.from,
              to: period.to,
            }}
          />
        </div>
      </div>

      <QueryContent query={query}>
        {(report) => (
          <div className='space-y-4'>
            {report.totals_by_currency.map((row) => (
              <SupplierTotalCard key={row.currency} row={row} />
            ))}
            <DataGrid
              rows={report.items}
              columns={columns}
              getRowId={(item) => `${item.account_id}:${item.currency}`}
              stale={query.isPlaceholderData}
              emptyText='所选期间内没有上游账户账务记录'
              columnOptions
            />
          </div>
        )}
      </QueryContent>
    </div>
  )
}

const customerFilters: FilterField[] = [
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  { key: 'currency', label: '计费单位', control: BillingUnitFilter },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

function CustomerTotalCard({ row }: { row: CustomerPeriodStatementTotalRow }) {
  return (
    <SectionCard
      title={`${billingUnitLabel(row.currency)} 汇总（${row.account_count} 个计费账户）`}
      actions={<ReconciledBadge reconciled={row.reconciled} />}
    >
      <DetailList
        className='xl:grid-cols-6'
        items={[
          {
            label: '期初净额',
            value: (
              <Amount
                atoms={row.opening_net_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '本期入账 (+)',
            value: (
              <div className='space-y-0.5'>
                <Amount
                  atoms={row.period_credit_atoms}
                  currency={row.currency}
                  compact
                />
                <div className='text-[11px] text-muted-foreground'>
                  现金{' '}
                  <Amount
                    atoms={row.period_cash_topup_atoms}
                    currency={row.currency}
                    compact
                  />{' '}
                  · 赠金{' '}
                  <Amount
                    atoms={row.period_grant_atoms}
                    currency={row.currency}
                    compact
                  />
                </div>
              </div>
            ),
          },
          {
            label: '本期消费 (-)',
            value: (
              <Amount
                atoms={row.period_consumed_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '本期退款 (+) / 过期 (-)',
            value: (
              <div className='space-y-0.5 text-xs'>
                <div>
                  退{' '}
                  <Amount
                    atoms={row.period_refunded_atoms}
                    currency={row.currency}
                    compact
                  />
                </div>
                <div className='text-muted-foreground'>
                  期{' '}
                  <Amount
                    atoms={row.period_expired_atoms}
                    currency={row.currency}
                    compact
                  />
                </div>
              </div>
            ),
          },
          {
            label: '本期划转净额 (±)',
            value: (
              <Amount
                atoms={row.period_transfer_net_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '本期调账 (±)',
            value: (
              <Amount
                atoms={row.period_adjustment_net_atoms}
                currency={row.currency}
                compact
              />
            ),
          },
          {
            label: '期末净额 (=)',
            value: (
              <div className='space-y-0.5'>
                <Amount
                  atoms={row.closing_net_atoms}
                  currency={row.currency}
                  compact
                />
                {BigInt(row.closing_debt_atoms) > 0n && (
                  <div className='text-[11px] text-destructive'>
                    含欠款{' '}
                    <Amount
                      atoms={row.closing_debt_atoms}
                      currency={row.currency}
                      compact
                    />
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
    </SectionCard>
  )
}

export function CustomerStatementTab() {
  const navigate = useNavigate()
  const { search, updateSearch } = useListState()
  const period = useMemo(
    () => resolveStatementRange(search, new Date()),
    [search]
  )
  const page = search.page ?? 1
  const pageSize = search.pageSize ?? defaultPageSize
  const billingAccountId =
    typeof search.billing_account_id === 'string'
      ? search.billing_account_id
      : undefined
  const currency =
    typeof search.currency === 'string' ? search.currency : undefined

  const query = useQuery({
    queryKey: [
      'customer-statement',
      billingAccountId,
      currency,
      period.from,
      period.to,
      page,
      pageSize,
    ],
    queryFn: () =>
      financeApi.getCustomerStatement({
        billing_account_id: billingAccountId,
        currency,
        from: period.from,
        to: period.to,
        ...toPageQuery(page, pageSize),
      }),
    placeholderData: keepPreviousData,
  })

  const columns: ColumnDef<CustomerPeriodStatementRow>[] = [
    {
      id: 'account',
      header: '计费账户',
      cell: ({ row: { original } }) => (
        <div className='space-y-0.5'>
          <BillingAccountName
            id={original.billing_account_id}
            name={original.billing_account_name}
            currency={original.currency}
          />
          {original.org_name && (
            <div className='text-[11px] text-muted-foreground'>
              {original.org_name}
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'opening_net_atoms',
      header: '期初净额',
      cell: ({ row: { original } }) => (
        <div className='space-y-0.5'>
          <Amount
            atoms={original.opening_net_atoms}
            currency={original.currency}
            compact
          />
          {BigInt(original.opening_debt_atoms) > 0n && (
            <div className='text-[11px] text-muted-foreground'>
              欠款{' '}
              <Amount
                atoms={original.opening_debt_atoms}
                currency={original.currency}
                compact
              />
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'period_credit_atoms',
      header: '本期入账 (+)',
      cell: ({ row: { original } }) => (
        <div className='space-y-0.5'>
          <Amount
            atoms={original.period_credit_atoms}
            currency={original.currency}
            compact
          />
          {(BigInt(original.period_cash_topup_atoms) > 0n ||
            BigInt(original.period_grant_atoms) > 0n) && (
            <div className='text-[11px] text-muted-foreground'>
              现{' '}
              <Amount
                atoms={original.period_cash_topup_atoms}
                currency={original.currency}
                compact
              />{' '}
              / 赠{' '}
              <Amount
                atoms={original.period_grant_atoms}
                currency={original.currency}
                compact
              />
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'period_consumed_atoms',
      header: '本期消费 (-)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_consumed_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_refunded_atoms',
      header: '本期退款 (+)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_refunded_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_expired_atoms',
      header: '本期过期 (-)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_expired_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_transfer_net_atoms',
      header: '本期划转净额 (±)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_transfer_net_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'period_adjustment_net_atoms',
      header: '本期调账 (±)',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.period_adjustment_net_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'closing_net_atoms',
      header: '期末净额 (=)',
      cell: ({ row: { original } }) => (
        <div className='space-y-0.5'>
          <Amount
            atoms={original.closing_net_atoms}
            currency={original.currency}
            compact
            className='font-medium'
          />
          {BigInt(original.closing_debt_atoms) > 0n && (
            <div className='text-[11px] text-destructive'>
              含欠款{' '}
              <Amount
                atoms={original.closing_debt_atoms}
                currency={original.currency}
                compact
              />
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'reconciled',
      header: '勾稽',
      cell: ({ row }) => (
        <ReconciledBadge reconciled={row.original.reconciled} />
      ),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => (
        <RowActions
          actions={[
            {
              label: '查看钱包与批次',
              onSelect: () =>
                void navigate({
                  to: '/billing-accounts/$accountId',
                  params: { accountId: original.billing_account_id },
                }),
            },
            {
              label: '查看费用明细',
              onSelect: () =>
                void navigate({
                  to: '/finance/flows',
                  search: {
                    tab: 'charges',
                    billing_account_id: original.billing_account_id,
                  },
                }),
            },
            {
              label: '查看资金流水',
              onSelect: () =>
                void navigate({
                  to: '/finance/flows',
                  search: {
                    tab: 'transactions',
                    side: 'CUSTOMER',
                    billing_account_id: original.billing_account_id,
                  },
                }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='rounded-lg border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground'>
        按<strong>客户计费账户 × 计费单位</strong>核算期初至期末净额（钱包余额 −
        欠款）。勾稽公式：
        <span className='font-medium text-foreground'>
          期初净额 + 本期入账 − 本期消费 + 本期退款 − 本期过期 ± 本期划转净额 ±
          本期调账 = 期末净额
        </span>
        。
      </div>

      <div className='flex flex-wrap items-end justify-between gap-3'>
        <div className='flex flex-wrap items-end gap-3'>
          <PeriodQuickButtons
            activeRange={period.activeRange}
            onSelect={(range) =>
              updateSearch({
                range,
                from: undefined,
                to: undefined,
                page: undefined,
              })
            }
          />
          <FilterBar
            fields={customerFilters}
            value={search}
            onApply={(patch) =>
              updateSearch({
                ...patch,
                page: undefined,
                ...(patch.from || patch.to ? { range: undefined } : {}),
              })
            }
          />
        </div>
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
            type='customer_statement'
            filenamePrefix='customer-statement'
            label='导出 CSV'
            filters={{
              billing_account_id: billingAccountId,
              currency,
              from: period.from,
              to: period.to,
            }}
          />
        </div>
      </div>

      <QueryContent query={query}>
        {(report) => (
          <div className='space-y-4'>
            {report.totals_by_currency.map((row) => (
              <CustomerTotalCard key={row.currency} row={row} />
            ))}
            <DataGrid
              rows={report.items}
              columns={columns}
              getRowId={(item) => item.wallet_id}
              stale={query.isPlaceholderData}
              emptyText='所选期间内没有客户账户账务记录'
              columnOptions
            />
            <Pager
              page={page}
              pageSize={pageSize}
              hasNext={report.offset + report.items.length < report.total}
              total={report.total}
              onChange={updateSearch}
            />
          </div>
        )}
      </QueryContent>
    </div>
  )
}
