import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type Conservation, type ReconciliationCase } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { useListState } from '@/hooks/use-list-state'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { EmbeddedPageProvider, PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  DataGrid,
  FilterBar,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { CreditPolicyPage } from '@/features/billing/credit-policy-page'
import { BillingAccountName } from '@/features/shared/entity-name'
import { BudgetForm, PolicyForm } from './policy-forms'
import { ReviewReceiptDialog, SubmitReceiptDialog } from './receipt-dialogs'

const filters: FilterField[] = [
  {
    key: 'min_age_days',
    label: '最短账龄',
    options: ['1', '7', '30', '90'].map((value) => ({
      value,
      label: `${value} 天`,
    })),
  },
  {
    key: 'limit',
    label: '最多显示',
    options: ['100', '200', '500'].map((value) => ({
      value,
      label: `${value} 条`,
    })),
  },
]

const columns: ColumnDef<ReconciliationCase>[] = [
  {
    accessorKey: 'request_id',
    header: '请求',
    cell: ({ row }) => (
      <Link
        to='/requests/$requestId'
        params={{ requestId: row.original.request_id }}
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
      <BillingAccountName id={row.original.billing_account_id} />
    ),
  },
  { accessorKey: 'model', header: '模型' },
  { accessorKey: 'operation', header: '操作类型' },
  {
    accessorKey: 'state',
    header: '状态',
    cell: ({ row }) => (
      <div className='space-y-1'>
        <StatusBadge domain='hold' value={row.original.state} />
        {row.original.supplier_holds?.some(
          (attempt) => attempt.overrun?.state === 'PENDING'
        ) && (
          <div>
            <Badge variant='destructive'>超预扣待复核</Badge>
          </div>
        )}
      </div>
    ),
  },
  {
    accessorKey: 'held_atoms',
    header: '预扣金额',
    cell: ({ row }) => <Amount atoms={row.original.held_atoms} />,
  },
  {
    accessorKey: 'supplier_holds',
    header: '上游调用',
    cell: ({ row }) => row.original.supplier_holds?.length ?? 0,
  },
  {
    accessorKey: 'receipts',
    header: '对账凭证',
    cell: ({ row }) => (
      <ul className='space-y-0.5 text-xs'>
        {row.original.receipts.map((receipt) => (
          <li key={`${receipt.attempt_id}:${receipt.evidence_ref}`}>
            {receipt.state}：{receipt.evidence_ref}
          </li>
        ))}
      </ul>
    ),
  },
  {
    accessorKey: 'waived_at',
    header: '豁免时间',
    cell: ({ row }) => formatDateTime(row.original.waived_at),
  },
  {
    accessorKey: 'created_at',
    header: '创建时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
]

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
) {
  const num = Number(raw)
  if (!Number.isFinite(num)) return fallback
  const int = Math.trunc(num)
  if (int < min) return min
  if (int > max) return max
  return int
}

function Cases() {
  const { search, updateSearch } = useListState()
  const [submitting, setSubmitting] = useState<
    ReconciliationCase | true | null
  >(null)
  const [reviewAttemptId, setReviewAttemptId] = useState<string | null>(null)
  const limit = parseBoundedInt(search.limit, 100, 1, 500)
  const minAgeDays = parseBoundedInt(search.min_age_days, 0, 0, 3650)
  const query = useQuery({
    queryKey: ['reconciliation-cases', limit, minAgeDays],
    queryFn: () =>
      financeApi.listReconciliationCases({ limit, min_age_days: minAgeDays }),
    placeholderData: keepPreviousData,
  })
  const caseColumns: ColumnDef<ReconciliationCase>[] = [
    ...columns.map((column) =>
      'accessorKey' in column && column.accessorKey === 'receipts'
        ? {
            ...column,
            cell: ({ row }: { row: { original: ReconciliationCase } }) =>
              row.original.receipts.length === 0 ? (
                '—'
              ) : (
                <ul className='space-y-0.5 text-xs'>
                  {row.original.receipts.map((receipt) => (
                    <li key={`${receipt.attempt_id}:${receipt.evidence_ref}`}>
                      {receipt.state}：{receipt.evidence_ref}
                    </li>
                  ))}
                </ul>
              ),
          }
        : column
    ),
    {
      id: 'actions',
      cell: ({ row }) => {
        const pendingReceipt = row.original.receipts.find(
          (receipt) => receipt.state === 'NEEDS_REVIEW'
        )
        return (
          <RowActions
            actions={[
              {
                label: '登记凭证',
                onSelect: () => setSubmitting(row.original),
              },
              ...(pendingReceipt
                ? [
                    {
                      label: '复核凭证',
                      onSelect: () =>
                        setReviewAttemptId(pendingReceipt.attempt_id),
                    },
                  ]
                : []),
            ]}
          />
        )
      },
    },
  ]
  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-end justify-between gap-3'>
        <FilterBar fields={filters} value={search} onApply={updateSearch} />
        <div className='flex gap-2'>
          <Button
            size='sm'
            variant='outline'
            onClick={() => setSubmitting(true)}
          >
            登记凭证
          </Button>
          <Button
            size='sm'
            variant='outline'
            onClick={() => setReviewAttemptId('')}
          >
            复核凭证
          </Button>
        </div>
      </div>
      <QueryContent query={query}>
        {({ data }) => (
          <>
            <DataGrid
              rows={data}
              columns={caseColumns}
              getRowId={(item) => item.request_id}
              stale={query.isPlaceholderData}
              emptyText='没有待对账的请求'
              columnOptions
            />
            {data.length >= limit && (
              <p className='text-sm text-muted-foreground'>
                已显示 {data.length}{' '}
                条，可能还有更多。该接口不支持翻页，请提高显示数量或最短账龄。
              </p>
            )}
          </>
        )}
      </QueryContent>
      {submitting !== null && (
        <SubmitReceiptDialog
          item={submitting === true ? undefined : submitting}
          onClose={() => setSubmitting(null)}
        />
      )}
      {reviewAttemptId !== null && (
        <ReviewReceiptDialog
          attemptId={reviewAttemptId}
          onClose={() => setReviewAttemptId(null)}
        />
      )}
    </div>
  )
}

const checks: {
  key: keyof Omit<Conservation, 'ok'>
  label: string
  to: '/finance/ledger' | '/billing-accounts'
  search?: Record<string, string>
}[] = [
  {
    key: 'unbalanced_journals',
    label: '借贷不平的凭证',
    to: '/finance/ledger',
    search: { tab: 'entries' },
  },
  { key: 'broken_lots', label: '异常额度批次', to: '/billing-accounts' },
  {
    key: 'wallet_mismatches',
    label: '钱包余额不一致',
    to: '/billing-accounts',
  },
  {
    key: 'reservation_mismatches',
    label: '预占金额不一致',
    to: '/finance/ledger',
  },
  {
    key: 'customer_ledger_mismatches',
    label: '客户账本不一致',
    to: '/finance/ledger',
    search: { tab: 'entries', side: 'CUSTOMER' },
  },
  {
    key: 'supplier_ledger_mismatches',
    label: '上游账本不一致',
    to: '/finance/ledger',
    search: { tab: 'entries', side: 'SUPPLIER' },
  },
  {
    key: 'open_holds',
    label: '未结算预扣',
    to: '/finance/ledger',
    search: { state: 'HELD' },
  },
  {
    key: 'unknown_holds',
    label: '结果未知的预扣',
    to: '/finance/ledger',
    search: { state: 'UNKNOWN' },
  },
]

function ConservationAudit() {
  const query = useQuery({
    queryKey: ['conservation'],
    queryFn: financeApi.getConservation,
  })
  return (
    <div className='space-y-4'>
      <Button
        variant='outline'
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
      >
        {query.isFetching ? '检查中…' : '重新检查'}
      </Button>
      <QueryContent query={query}>
        {(audit) => (
          <div className='space-y-4'>
            <Alert variant={audit.ok ? 'default' : 'destructive'}>
              <AlertTitle>
                {audit.ok ? '账务检查通过' : '账务检查未通过'}
              </AlertTitle>
              <AlertDescription>
                {audit.ok
                  ? '未发现账务不一致。未结算的预扣不一定是异常。点击任意非零卡片可直接下钻排查。'
                  : '发现账务不一致，请先点击下方异常项排查明细，再进行人工调账。'}
              </AlertDescription>
            </Alert>
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              {checks.map(({ key, label, to, search }) => {
                const count = audit[key]
                return count > 0 ? (
                  <Link
                    key={key}
                    to={to}
                    search={search}
                    className='rounded-xl transition-shadow hover:ring-1 hover:ring-primary focus-visible:ring-2'
                  >
                    <StatCard
                      label={label}
                      value={count}
                      hint='点击下钻查看明细 →'
                    />
                  </Link>
                ) : (
                  <StatCard key={key} label={label} value={count} />
                )
              })}
            </div>
          </div>
        )}
      </QueryContent>
    </div>
  )
}

const reconciliationTabs = [
  'cases',
  'conservation',
  'policies',
  'credit-policy',
]

export function ReconciliationPage() {
  const search = useSearch({ strict: false }) as { tab?: string }
  const navigate = useNavigate()
  const activeTab =
    typeof search.tab === 'string' && reconciliationTabs.includes(search.tab)
      ? search.tab
      : 'cases'

  return (
    <PageLayout
      title='对账与风控策略'
      description='处理待对账请求、检查账务一致性，并维护对账预算、风控策略与按法币信用默认策略。'
    >
      <Tabs
        value={activeTab}
        onValueChange={(next) =>
          void navigate({
            to: '.',
            search: (next === 'cases' ? {} : { tab: next }) as never,
          })
        }
        className='gap-4'
      >
        <TabsList aria-label='对账与风控策略视图' className='flex-wrap'>
          <TabsTrigger value='cases'>待对账请求</TabsTrigger>
          <TabsTrigger value='conservation'>账务一致检查</TabsTrigger>
          <TabsTrigger value='policies'>预算与策略</TabsTrigger>
          <TabsTrigger value='credit-policy'>信用默认策略</TabsTrigger>
        </TabsList>
        <TabsContent value='cases'>
          <Cases />
        </TabsContent>
        <TabsContent value='conservation'>
          <ConservationAudit />
        </TabsContent>
        <TabsContent value='policies'>
          <div className='grid items-start gap-6 xl:grid-cols-2'>
            <BudgetForm />
            <PolicyForm />
          </div>
        </TabsContent>
        <TabsContent value='credit-policy'>
          <EmbeddedPageProvider>
            <CreditPolicyPage />
          </EmbeddedPageProvider>
        </TabsContent>
      </Tabs>
    </PageLayout>
  )
}
