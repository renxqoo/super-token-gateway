import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi, financeApi, parityApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { type PricingOverride } from '@/api/catalog'
import {
  type AdminEnterpriseAllocation,
  type Charge,
  type Transaction,
  type Wallet,
} from '@/api/finance'
import { type AdminApiKeyItem } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { formatRatioPercent } from '@/lib/ratio'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'
import { ChannelName } from '@/features/shared/entity-name'
import { optionLabel, walletPolicyOptions } from '@/features/shared/options'
import { CreditDialog, ReconcileCreditDialog } from './wallet-dialogs'

const chargeColumns: ColumnDef<Charge>[] = [
  {
    accessorKey: 'request_id',
    header: '请求',
    cell: ({ row }) => (
      <Link
        to='/requests/$requestId'
        params={{ requestId: row.original.request_id }}
        className='font-mono text-xs text-primary underline underline-offset-4'
      >
        {row.original.request_id.slice(0, 8)}
      </Link>
    ),
  },
  { accessorKey: 'model', header: '模型' },
  {
    accessorKey: 'channel_id',
    header: '命中渠道',
    cell: ({ row }) =>
      row.original.channel_id ? (
        <ChannelName id={row.original.channel_id} />
      ) : (
        '—'
      ),
  },
  {
    accessorKey: 'net_revenue_atoms',
    header: '净收费',
    cell: ({ row }) => (
      <Amount
        atoms={row.original.net_revenue_atoms}
        currency={row.original.currency}
        compact
      />
    ),
  },
  {
    accessorKey: 'supplier_cost_atoms',
    header: '上游成本',
    cell: ({ row }) => (
      <Amount
        atoms={row.original.supplier_cost_atoms}
        currency={row.original.supplier_currency ?? undefined}
        compact
      />
    ),
  },
  {
    id: 'gross_margin',
    header: '折算毛利',
    cell: ({ row }) => {
      const margin =
        row.original.converted_gross_margin_atoms ??
        row.original.gross_margin_atoms
      if (margin === null || margin === undefined) return '—'
      return (
        <Amount
          atoms={margin}
          currency={row.original.conversion_currency ?? row.original.currency}
          compact
        />
      )
    },
  },
  {
    accessorKey: 'created_at',
    header: '时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
]

const transactionColumns: ColumnDef<Transaction>[] = [
  {
    accessorKey: 'kind',
    header: '类型',
    cell: ({ row }) => (
      <StatusBadge domain='transaction' value={row.original.kind} />
    ),
  },
  {
    accessorKey: 'amount_atoms',
    header: '金额',
    cell: ({ row }) => (
      <Amount
        atoms={row.original.amount_atoms}
        currency={row.original.currency}
        compact
      />
    ),
  },
  { accessorKey: 'reason', header: '说明' },
  {
    accessorKey: 'external_ref',
    header: '外部参考号',
    cell: ({ row }) => <CopyableText value={row.original.external_ref} />,
  },
  {
    accessorKey: 'created_at',
    header: '时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
]

const keyColumns: ColumnDef<AdminApiKeyItem>[] = [
  { accessorKey: 'name', header: '名称' },
  {
    accessorKey: 'key_prefix',
    header: '前缀',
    cell: ({ row }) => <CopyableText value={row.original.key_prefix} />,
  },
  {
    id: 'member',
    header: '归属成员',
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
        '—'
      ),
  },
  {
    accessorKey: 'enabled',
    header: '状态',
    cell: ({ row }) => (
      <Badge
        variant={
          row.original.revoked_at || !row.original.enabled
            ? 'destructive'
            : 'secondary'
        }
      >
        {row.original.revoked_at
          ? '已吊销'
          : row.original.enabled
            ? '启用'
            : '停用'}
      </Badge>
    ),
  },
  {
    accessorKey: 'sync_status',
    header: '同步',
    cell: ({ row }) => (
      <StatusBadge domain='sync' value={row.original.sync_status} />
    ),
  },
  {
    accessorKey: 'created_at',
    header: '创建时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
]

const overrideColumns: ColumnDef<PricingOverride>[] = [
  { accessorKey: 'modelName', header: '模型' },
  { accessorKey: 'operation', header: '操作' },
  {
    accessorKey: 'overrideKind',
    header: '覆写方式',
    cell: ({ row }) =>
      row.original.overrideKind === 'EXACT_PRICE' ? '指定价格模板' : '折扣倍率',
  },
  {
    id: 'value',
    header: '配置值',
    cell: ({ row }) =>
      row.original.overrideKind === 'MULTIPLIER' &&
      row.original.multiplierNumerator &&
      row.original.multiplierDenominator ? (
        formatRatioPercent(
          row.original.multiplierNumerator,
          row.original.multiplierDenominator
        )
      ) : (
        <CopyableText value={row.original.billingPriceId} />
      ),
  },
  {
    accessorKey: 'enabled',
    header: '状态',
    cell: ({ row }) => (
      <Badge variant={row.original.enabled ? 'secondary' : 'outline'}>
        {row.original.enabled ? '启用' : '停用'}
      </Badge>
    ),
  },
]

function allocationStatusBadge(status: AdminEnterpriseAllocation['status']) {
  if (status === 'ACTIVE') return <Badge variant='secondary'>生效中</Badge>
  if (status === 'REVOKED') return <Badge variant='outline'>已收回</Badge>
  return <Badge variant='destructive'>已过期</Badge>
}

export function AccountMemberAllocationsTab({
  accountId,
}: {
  accountId: string
}) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const query = useQuery({
    queryKey: ['wallet-member-allocations', accountId, search, page, pageSize],
    queryFn: () =>
      financeApi.listMemberAllocations(accountId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(search.trim() ? { search: search.trim() } : {}),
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

  return (
    <SectionCard
      title='成员额度分配'
      description='支持按成员姓名或邮箱检索并分页查阅全部成员子额度状态。'
      actions={
        <Input
          placeholder='搜索成员名称或邮箱…'
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setPage(1)
          }}
          className='h-8 w-56'
        />
      }
    >
      <QueryContent query={query}>
        {({ items, total }) => {
          const totalCount = total ?? items.length
          return (
            <div className='space-y-4'>
              <DataGrid
                rows={items}
                columns={columns}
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

export function AccountFlowsTab({ accountId }: { accountId: string }) {
  const [chargePage, setChargePage] = useState(1)
  const [chargeSize, setChargeSize] = useState(20)
  const [txPage, setTxPage] = useState(1)
  const [txSize, setTxSize] = useState(20)
  const chargesQuery = useQuery({
    queryKey: ['wallet-charges', accountId, chargePage, chargeSize],
    queryFn: () =>
      financeApi.listCharges({
        billing_account_id: accountId,
        limit: chargeSize,
        offset: (chargePage - 1) * chargeSize,
      }),
  })
  const txQuery = useQuery({
    queryKey: ['wallet-transactions', accountId, txPage, txSize],
    queryFn: () =>
      financeApi.listTransactions({
        billing_account_id: accountId,
        limit: txSize,
        offset: (txPage - 1) * txSize,
      }),
  })

  return (
    <div className='space-y-6'>
      <SectionCard
        title='消费明细'
        description='分页展示该账户的请求计费、上游成本与跨币种折算毛利。'
        actions={
          <Button size='sm' variant='outline' asChild>
            <Link
              to='/finance/flows'
              search={{ billing_account_id: accountId } as never}
            >
              在费用明细中查看全部
            </Link>
          </Button>
        }
      >
        <QueryContent query={chargesQuery}>
          {({ items, total }) => {
            const totalCount = total ?? items.length
            return (
              <div className='space-y-4'>
                <DataGrid
                  rows={items}
                  columns={chargeColumns}
                  getRowId={(item) => item.id}
                  emptyText='暂无消费记录'
                />
                <Pager
                  page={chargePage}
                  pageSize={chargeSize}
                  hasNext={chargePage * chargeSize < totalCount}
                  total={totalCount}
                  onChange={(patch) => {
                    if (patch.pageSize !== undefined) {
                      setChargeSize(patch.pageSize)
                      setChargePage(1)
                      return
                    }
                    setChargePage(patch.page ?? 1)
                  }}
                />
              </div>
            )
          }}
        </QueryContent>
      </SectionCard>
      <SectionCard
        title='资金流水'
        description='分页展示该账户的充值、赠金、退款与调账流水。'
        actions={
          <Button size='sm' variant='outline' asChild>
            <Link
              to='/finance/flows'
              search={
                {
                  tab: 'transactions',
                  billing_account_id: accountId,
                } as never
              }
            >
              在资金流水中查看全部
            </Link>
          </Button>
        }
      >
        <QueryContent query={txQuery}>
          {({ items, total }) => {
            const totalCount = total ?? items.length
            return (
              <div className='space-y-4'>
                <DataGrid
                  rows={items}
                  columns={transactionColumns}
                  getRowId={(item) => item.id}
                  emptyText='暂无资金流水'
                />
                <Pager
                  page={txPage}
                  pageSize={txSize}
                  hasNext={txPage * txSize < totalCount}
                  total={totalCount}
                  onChange={(patch) => {
                    if (patch.pageSize !== undefined) {
                      setTxSize(patch.pageSize)
                      setTxPage(1)
                      return
                    }
                    setTxPage(patch.page ?? 1)
                  }}
                />
              </div>
            )
          }}
        </QueryContent>
      </SectionCard>
    </div>
  )
}

export function AccountApiKeysTab({ accountId }: { accountId: string }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const query = useQuery({
    queryKey: ['wallet-api-keys', accountId, search, page, pageSize],
    queryFn: () =>
      parityApi.listApiKeys({
        billing_account_id: accountId,
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
  })

  return (
    <SectionCard
      title='账户 API Key'
      description='支持按密钥名称或前缀检索，并分页查看归属成员与网关同步状态。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Input
            placeholder='搜索密钥名称或前缀…'
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
            className='h-8 w-52'
          />
          <Button size='sm' variant='outline' asChild>
            <Link
              to='/api-keys'
              search={{ billing_account_id: accountId } as never}
            >
              前往 API Key 治理
            </Link>
          </Button>
        </div>
      }
    >
      <QueryContent query={query}>
        {({ items, total }) => {
          const totalCount = total ?? items.length
          return (
            <div className='space-y-4'>
              <DataGrid
                rows={items}
                columns={keyColumns}
                getRowId={(item) => item.id}
                emptyText='该账户暂无 API Key'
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

export function AccountOverridesTab({ accountId }: { accountId: string }) {
  const query = useQuery({
    queryKey: ['wallet-pricing-overrides', accountId],
    queryFn: () =>
      catalogApi.listPricingOverrides({
        billing_account_id: accountId,
        limit: 50,
        offset: 0,
      }),
  })

  return (
    <SectionCard
      title='客户专属定价'
      description='展示仅对该计费账户生效的模型价格覆写或折扣倍率。'
      actions={
        <Button size='sm' variant='outline' asChild>
          <Link
            to='/pricing/rules'
            search={
              { tab: 'overrides', billing_account_id: accountId } as never
            }
          >
            管理全部专属价
          </Link>
        </Button>
      }
    >
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={overrideColumns}
            getRowId={(item) => item.id}
            emptyText='该账户暂无专属定价'
          />
        )}
      </QueryContent>
    </SectionCard>
  )
}

export function AccountCreditTab({
  accountId,
  wallet,
}: {
  accountId: string
  wallet: Wallet
}) {
  const [dialog, setDialog] = useState<'credit' | 'reconcile' | null>(null)
  const isPoints = wallet.currency === SERVICE_POINTS
  const hasSyncProblem =
    wallet.credit_sync_status === 'CONFLICT' ||
    wallet.credit_sync_status === 'FAILED'

  return (
    <div className='space-y-4'>
      {isPoints && (
        <Alert>
          <AlertTitle>积分账户仅支持预付扣款</AlertTitle>
          <AlertDescription>
            积分（POINTS）计费账户不参与授信透支配置，额度固定为 0。
          </AlertDescription>
        </Alert>
      )}
      {hasSyncProblem && (
        <Alert variant='destructive'>
          <AlertTitle>信用策略同步异常</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <span>{wallet.credit_sync_error ?? '请手工对账信用策略。'}</span>
            <Button
              size='sm'
              variant='outline'
              onClick={() => setDialog('reconcile')}
            >
              立即对账处理
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <SectionCard
        title='账户信用策略与扣款顺序'
        actions={
          <div className='flex flex-wrap gap-2'>
            {!isPoints && (
              <Button size='sm' onClick={() => setDialog('credit')}>
                调整信用策略
              </Button>
            )}
            <Button size='sm' variant='outline' asChild>
              <Link
                to='/finance/reconciliation'
                search={{ tab: 'credit-policy' } as never}
              >
                查看平台默认信用策略
              </Link>
            </Button>
          </div>
        }
      >
        <DetailList
          items={[
            {
              label: '信用额度',
              value: (
                <Amount
                  atoms={wallet.credit_limit_atoms}
                  currency={wallet.currency}
                />
              ),
            },
            {
              label: '已预占信用额度',
              value: (
                <Amount
                  atoms={wallet.credit_reserved_atoms}
                  currency={wallet.currency}
                />
              ),
            },
            {
              label: '扣款顺序',
              value: optionLabel(walletPolicyOptions, wallet.policy),
            },
            {
              label: '信用策略版本',
              value: wallet.credit_policy_version ?? '—',
            },
            {
              label: '企业托管账户',
              value: wallet.enterprise_managed ? '是（无授信）' : '否',
            },
          ]}
        />
      </SectionCard>
      {dialog === 'credit' && (
        <CreditDialog
          accountId={accountId}
          wallet={wallet}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'reconcile' && (
        <ReconcileCreditDialog
          accountId={accountId}
          wallet={wallet}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
