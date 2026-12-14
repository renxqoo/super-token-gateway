import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { RefreshCw, Upload } from 'lucide-react'
import {
  type Conservation,
  type ReconciliationCase,
  type SupplierHold,
} from '@/api/finance'
import { toPageQuery } from '@/api/pagination'
import { formatDateTime } from '@/lib/datetime'
import { defaultPageSize } from '@/lib/list-search'
import { reconciliationReasonLabel } from '@/lib/status'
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
  Pager,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { EnterpriseOverrunsPage } from '@/features/enterprise/overruns-page'
import { ConfirmSupplierOverrunDialog } from '@/features/ledger/resolve-dialogs'
import {
  BillingAccountFilter,
  ChannelFilter,
  UpstreamAccountFilter,
} from '@/features/shared/entity-filter'
import {
  BillingAccountName,
  ChannelName,
  UpstreamAccountName,
} from '@/features/shared/entity-name'
import { BatchReceiptImportDialog } from './batch-receipt-dialog'
import { CustomerStatementTab, SupplierStatementTab } from './period-statements'
import { BudgetForm, PolicyForm } from './policy-forms'
import { ReviewReceiptDialog, SubmitReceiptDialog } from './receipt-dialogs'

const caseFilters: FilterField[] = [
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  {
    key: 'account_id',
    label: '上游账户',
    control: UpstreamAccountFilter,
  },
  {
    key: 'channel_id',
    label: '渠道',
    control: ChannelFilter,
  },
  { key: 'request_id', label: '请求 ID' },
  {
    key: 'min_age_days',
    label: '最短挂起账龄',
    options: ['1', '7', '30', '90'].map((value) => ({
      value,
      label: `≥ ${value} 天`,
    })),
  },
]

const validCaseFilterValues = new Set([
  'all',
  'unknown',
  'overrun',
  'review',
  'released',
])

function formatHangingAge(since: string | null | undefined): {
  text: string
  urgent: boolean
} {
  if (!since) return { text: '—', urgent: false }
  const ms = Date.now() - Date.parse(since)
  if (!Number.isFinite(ms) || ms < 0) return { text: '刚刚', urgent: false }
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 1) {
    const mins = Math.max(1, Math.floor(ms / 60_000))
    return { text: `${mins} 分钟`, urgent: false }
  }
  if (hours < 24) return { text: `${hours} 小时`, urgent: false }
  const days = Math.floor(hours / 24)
  return { text: `${days} 天`, urgent: days >= 1 }
}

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

function findPendingOverrun(
  holds: SupplierHold[] | null
): (SupplierHold & { overrun: NonNullable<SupplierHold['overrun']> }) | null {
  if (!holds) return null
  const found = holds.find((attempt) => attempt.overrun?.state === 'PENDING')
  return found && found.overrun ? { ...found, overrun: found.overrun } : null
}

function Cases() {
  const navigate = useNavigate()
  const { search, updateSearch } = useListState()
  const [submitting, setSubmitting] = useState<
    ReconciliationCase | true | null
  >(null)
  const [reviewTarget, setReviewTarget] = useState<{
    attemptId: string
    item?: ReconciliationCase
  } | null>(null)
  const [overrunTarget, setOverrunTarget] = useState<{
    requestId: string
    sequence: number | null | undefined
    attempt: SupplierHold & { overrun: NonNullable<SupplierHold['overrun']> }
  } | null>(null)
  const [batchImporting, setBatchImporting] = useState(false)

  const page = search.page ?? 1
  const pageSize = search.pageSize ?? defaultPageSize
  const activeFilter =
    typeof search.filter === 'string' &&
    validCaseFilterValues.has(search.filter)
      ? search.filter
      : 'all'
  const minAgeDays = parseBoundedInt(search.min_age_days, 0, 0, 3650)
  const billingAccountId =
    typeof search.billing_account_id === 'string'
      ? search.billing_account_id
      : undefined
  const accountId =
    typeof search.account_id === 'string' ? search.account_id : undefined
  const channelId =
    typeof search.channel_id === 'string' ? search.channel_id : undefined
  const requestId =
    typeof search.request_id === 'string' ? search.request_id : undefined

  const query = useQuery({
    queryKey: [
      'reconciliation-cases',
      page,
      pageSize,
      activeFilter,
      minAgeDays,
      billingAccountId,
      accountId,
      channelId,
      requestId,
    ],
    queryFn: () =>
      financeApi.listReconciliationCases({
        ...toPageQuery(page, pageSize),
        min_age_days: minAgeDays,
        ...(activeFilter !== 'all' ? { filter: activeFilter } : {}),
        ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
        ...(accountId ? { account_id: accountId } : {}),
        ...(channelId ? { channel_id: channelId } : {}),
        ...(requestId ? { request_id: requestId } : {}),
      }),
    placeholderData: keepPreviousData,
  })

  const caseColumns: ColumnDef<ReconciliationCase>[] = [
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
      id: 'upstream',
      header: '上游账户 / 渠道',
      cell: ({ row }) => {
        const holds = row.original.supplier_holds ?? []
        if (holds.length === 0) return '—'
        const primary =
          holds.find((h) => h.overrun?.state === 'PENDING') ??
          holds.find((h) => h.state === 'UNKNOWN' || h.state === 'HELD') ??
          holds[0]!
        return (
          <div className='space-y-0.5 text-xs'>
            <div className='font-medium'>
              {primary.account_name ?? (
                <UpstreamAccountName id={primary.account_id} />
              )}
            </div>
            <div className='text-muted-foreground'>
              {primary.channel_name ?? <ChannelName id={primary.channel_id} />}
              {holds.length > 1 ? ` · 共 ${holds.length} 次调用` : ''}
            </div>
          </div>
        )
      },
    },
    {
      id: 'model_reason',
      header: '模型 / 挂账原因',
      cell: ({ row: { original } }) => (
        <div className='space-y-0.5 text-xs'>
          <div className='font-medium'>{original.model}</div>
          <div className='text-muted-foreground'>
            {original.reconciliation_reason
              ? reconciliationReasonLabel(original.reconciliation_reason)
              : original.operation}
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'state',
      header: '状态',
      cell: ({ row }) => {
        const hasPendingOverrun = Boolean(
          findPendingOverrun(row.original.supplier_holds)
        )
        const hasReviewReceipt = row.original.receipts.some(
          (receipt) => receipt.state === 'REVIEW'
        )
        return (
          <div className='flex flex-col items-start gap-1'>
            <StatusBadge domain='hold' value={row.original.state} />
            {row.original.delivery_review &&
              !row.original.delivery_review.decision &&
              row.original.state !== 'RELEASED' && (
                <Badge variant='destructive'>交付待复核</Badge>
              )}
            {row.original.overdue && (
              <Badge variant='destructive'>待对账已满 15 分钟</Badge>
            )}
            {hasPendingOverrun && (
              <Badge variant='destructive'>超预扣待复核</Badge>
            )}
            {hasReviewReceipt && (
              <Badge variant='destructive'>凭证待复核</Badge>
            )}
          </div>
        )
      },
    },
    {
      id: 'amounts',
      header: '预扣 / 超额金额',
      cell: ({ row: { original } }) => {
        const pendingOverrun = findPendingOverrun(original.supplier_holds)
        return (
          <div className='space-y-0.5 text-xs'>
            <div>
              客户预扣：
              <Amount
                atoms={original.held_atoms}
                currency={original.currency ?? undefined}
                compact
              />
            </div>
            {pendingOverrun && (
              <>
                <div>
                  上游预扣：
                  <Amount
                    atoms={pendingOverrun.held_atoms}
                    currency={pendingOverrun.currency}
                    compact
                  />
                </div>
                <div>
                  上游入账：
                  <Amount
                    atoms={pendingOverrun.overrun.supplier_cost_atoms}
                    currency={pendingOverrun.currency}
                    compact
                  />
                </div>
                <div className='font-medium text-destructive'>
                  上游超出：
                  <Amount
                    atoms={pendingOverrun.overrun.excess_atoms}
                    currency={pendingOverrun.currency}
                    compact
                  />
                </div>
              </>
            )}
          </div>
        )
      },
    },
    {
      id: 'age',
      header: '挂起账龄',
      cell: ({ row: { original } }) => {
        const age = formatHangingAge(
          original.reconciliation_started_at ?? original.created_at
        )
        return (
          <span
            className={
              age.urgent
                ? 'text-xs font-medium text-amber-600 tabular-nums'
                : 'text-xs text-muted-foreground tabular-nums'
            }
          >
            {age.text}
          </span>
        )
      },
    },
    {
      accessorKey: 'receipts',
      header: '对账凭证',
      cell: ({ row }) =>
        row.original.receipts.length === 0 ? (
          '—'
        ) : (
          <ul className='space-y-1 text-xs'>
            {row.original.receipts.map((receipt) => (
              <li
                key={`${receipt.attempt_id}:${receipt.evidence_ref}`}
                className='flex flex-wrap items-center gap-1.5'
              >
                <StatusBadge domain='receipt' value={receipt.state} />
                <span className='font-mono'>{receipt.evidence_ref}</span>
              </li>
            ))}
          </ul>
        ),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const pendingOverrun = findPendingOverrun(row.original.supplier_holds)
        const reviewReceipt = row.original.receipts.find(
          (receipt) => receipt.state === 'REVIEW'
        )
        return (
          <RowActions
            actions={[
              {
                label: '查看与处置',
                onSelect: () =>
                  void navigate({
                    to: '/requests/$requestId',
                    params: { requestId: row.original.request_id },
                    search: { from: 'reconciliation' },
                  }),
              },
              ...(pendingOverrun
                ? [
                    {
                      label: '复核超额',
                      onSelect: () =>
                        setOverrunTarget({
                          requestId: row.original.request_id,
                          attempt: pendingOverrun,
                          sequence: row.original.metering_sequence,
                        }),
                    },
                  ]
                : []),
              {
                label: '登记凭证',
                onSelect: () => setSubmitting(row.original),
              },
              ...(reviewReceipt
                ? [
                    {
                      label: '复核凭证',
                      onSelect: () =>
                        setReviewTarget({
                          attemptId: reviewReceipt.attempt_id,
                          item: row.original,
                        }),
                    },
                  ]
                : []),
            ]}
          />
        )
      },
    },
  ]

  const counts = query.data?.counts
  const quickFilters = [
    { value: 'all', label: '全部异常', count: counts?.total },
    { value: 'unknown', label: '待对账请求', count: counts?.unknown },
    { value: 'overrun', label: '超预扣待复核', count: counts?.overrun },
    { value: 'review', label: '人工复核', count: counts?.review },
    { value: 'released', label: '已释放/豁免', count: counts?.released },
  ]

  return (
    <div className='space-y-4'>
      <details className='rounded-lg border bg-muted/30 px-4 py-2.5 text-xs'>
        <summary className='cursor-pointer font-medium text-foreground'>
          对账处置指引：何时「复核超额」、何时「登记凭证」、何时「人工处理请求」？
        </summary>
        <ul className='mt-2 list-disc space-y-1 pl-4 text-muted-foreground'>
          <li>
            <strong>超预扣待复核</strong>
            ：系统已按上游实际成本结算，但超出原预扣额。核对供应商账单后，在行操作点
            <strong>「复核超额」</strong>
            即可直接确认金额（如有差额可一键同步登记上游调账）。
          </li>
          <li>
            <strong>待对账（结果未知）</strong>
            ：有供应商账单回执时点<strong>「登记凭证」</strong>
            （或点右上角<strong>「批量导入 CSV」</strong>
            ），系统自动核销/结算；若已确认未执行或需人工直接释放/按用量结算，点
            <strong>「查看与处置」</strong>进入详情处理。
          </li>
          <li>
            <strong>交付待复核</strong>
            时，打开「查看与处置」核对业务输出和用量。已扣款可保留原扣款或退还剩余可退金额。仅超时不代表未交付。
            <strong>凭证待复核</strong>
            ：已提交的凭证发生冲突或用量不完整，点
            <strong>「复核凭证」</strong>选择通过恢复结算或驳回。
          </li>
        </ul>
      </details>

      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div
          className='flex flex-wrap gap-1.5'
          role='group'
          aria-label='异常分类快捷筛选'
        >
          {quickFilters.map((item) => (
            <Button
              key={item.value}
              size='sm'
              variant={activeFilter === item.value ? 'secondary' : 'outline'}
              aria-pressed={activeFilter === item.value}
              onClick={() =>
                updateSearch({
                  filter: item.value === 'all' ? undefined : item.value,
                  page: undefined,
                })
              }
            >
              <span>{item.label}</span>
              {item.count !== undefined && (
                <Badge
                  variant={
                    item.value !== 'all' &&
                    item.value !== 'released' &&
                    item.count > 0
                      ? 'destructive'
                      : 'secondary'
                  }
                  className='ml-1 px-1.5 py-0 text-[11px] tabular-nums'
                >
                  {item.count}
                </Badge>
              )}
            </Button>
          ))}
        </div>

        <div className='flex flex-wrap gap-2'>
          <Button
            size='sm'
            variant='outline'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw className={query.isFetching ? 'animate-spin' : ''} />
            刷新
          </Button>
          <Button
            size='sm'
            variant='outline'
            onClick={() => setBatchImporting(true)}
          >
            <Upload /> 批量导入凭证 (CSV)
          </Button>
          <Button
            size='sm'
            variant='outline'
            onClick={() => setSubmitting(true)}
          >
            手工登记凭证
          </Button>
          <Button
            size='sm'
            variant='outline'
            onClick={() => setReviewTarget({ attemptId: '' })}
          >
            手工复核凭证
          </Button>
        </div>
      </div>

      <FilterBar
        fields={caseFilters}
        value={search}
        onApply={(patch) => updateSearch({ ...patch, page: undefined })}
      />

      <QueryContent query={query}>
        {(response) => {
          const rows = response.data
          const total = response.total ?? rows.length
          const offset = response.offset ?? (page - 1) * pageSize
          return (
            <>
              <DataGrid
                rows={rows}
                columns={caseColumns}
                getRowId={(item) => item.request_id}
                stale={query.isPlaceholderData}
                emptyText={
                  activeFilter === 'overrun'
                    ? '没有待复核的超预扣请求'
                    : activeFilter === 'review'
                      ? '没有待人工复核的请求'
                      : '没有待对账的异常请求'
                }
                columnOptions
              />
              <Pager
                page={page}
                pageSize={pageSize}
                hasNext={offset + rows.length < total}
                total={total}
                onChange={updateSearch}
              />
            </>
          )
        }}
      </QueryContent>

      {submitting !== null && (
        <SubmitReceiptDialog
          item={submitting === true ? undefined : submitting}
          onClose={() => setSubmitting(null)}
        />
      )}
      {reviewTarget !== null && (
        <ReviewReceiptDialog
          attemptId={reviewTarget.attemptId}
          item={reviewTarget.item}
          onClose={() => setReviewTarget(null)}
        />
      )}
      {overrunTarget !== null && (
        <ConfirmSupplierOverrunDialog
          requestId={overrunTarget.requestId}
          sequence={overrunTarget.sequence}
          attempt={overrunTarget.attempt}
          overrun={overrunTarget.attempt.overrun}
          onClose={() => setOverrunTarget(null)}
        />
      )}
      {batchImporting && (
        <BatchReceiptImportDialog onClose={() => setBatchImporting(false)} />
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
    label: '未结算预扣（进行中）',
    to: '/finance/ledger',
    search: { state: 'HELD' },
  },
  {
    key: 'unknown_holds',
    label: '结果未知的预扣（待对账）',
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
                  ? '复式账本与账户余额完全守恒。进行中的预扣属于在途请求，不代表异常；点击任意非零卡片可下钻查看明细。'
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
  'supplier-statements',
  'customer-statements',
  'overruns',
  'conservation',
  'policies',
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
      title='财务对账工作台'
      description='统一处理待对账请求、超预扣复核与凭证导入，核对供应商/客户期间对账单、企业超额及账务守恒状态。'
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
        <TabsList aria-label='财务对账视图' className='flex-wrap'>
          <TabsTrigger value='cases'>待处理异常</TabsTrigger>
          <TabsTrigger value='supplier-statements'>供应商对账单</TabsTrigger>
          <TabsTrigger value='customer-statements'>客户对账单</TabsTrigger>
          <TabsTrigger value='overruns'>企业超额</TabsTrigger>
          <TabsTrigger value='conservation'>账务一致检查</TabsTrigger>
          <TabsTrigger value='policies'>自动核销规则</TabsTrigger>
        </TabsList>
        <TabsContent value='cases'>
          <Cases />
        </TabsContent>
        <TabsContent value='supplier-statements'>
          <SupplierStatementTab />
        </TabsContent>
        <TabsContent value='customer-statements'>
          <CustomerStatementTab />
        </TabsContent>
        <TabsContent value='overruns'>
          <EmbeddedPageProvider>
            <EnterpriseOverrunsPage />
          </EmbeddedPageProvider>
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
      </Tabs>
    </PageLayout>
  )
}
