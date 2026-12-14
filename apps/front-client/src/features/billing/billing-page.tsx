import { useState } from 'react'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { authApi, billingApi, enterpriseApi, orgsApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import {
  type CustomerCharge,
  type CustomerTransaction,
  type WalletLot,
} from '@/api/billing'
import { type MemberAllocation } from '@/api/enterprise'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, decimalToAtoms, isValidAmount } from '@/lib/money'
import { allocationDisplayStatus } from '@/lib/status'
import { requiredText } from '@/lib/validation'
import {
  resolvePersonalReservedAtoms,
  resolvePersonalSpentAtoms,
  resolvePersonalWalletAtoms,
} from '@/lib/wallet-display'
import { useWorkspace } from '@/hooks/use-workspace'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { ApiForm, TextField } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'
import { PointPurchases } from './point-purchases'

const accountSettingsSchema = z.object({
  name: requiredText('账户名称', 120),
  developer_key_spend_limit_decimal: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || isValidAmount(value, { allowZero: true }),
      { error: '消费上限格式不正确' }
    ),
  developer_max_active_keys: z
    .string()
    .trim()
    .refine(
      (value) =>
        value === '' ||
        (/^[1-9][0-9]{0,3}$/.test(value) && Number(value) <= 1000),
      { error: '请输入 1-1000 的正整数' }
    ),
})

const billingProfileSchema = z.object({
  legal_name: z.string().trim().max(200),
  tax_id: z.string().trim().max(100),
  billing_email: z.string().trim().max(200),
  address_line1: z.string().trim().max(300),
  city: z.string().trim().max(120),
  country: z.string().trim().max(120),
})

function triggerDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export function BillingPage() {
  const workspace = useWorkspace()
  return (
    <BillingContent
      key={`${workspace.orgId ?? ''}:${workspace.billingAccountId ?? ''}`}
    />
  )
}

function BillingContent() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const orgId = workspace.orgId
  const orgRole = workspace.org?.role ?? 'VIEWER'
  const isEnterprise = Boolean(workspace.billingAccount?.enterpriseManaged)
  const canReadFinance = !isEnterprise || ['OWNER', 'FINANCE'].includes(orgRole)
  const canEditSettings = ['OWNER', 'ADMIN', 'FINANCE'].includes(orgRole)
  const canEditAccountName = ['OWNER', 'ADMIN'].includes(orgRole)
  const showMemberAllocationsTab = isEnterprise && !canReadFinance
  const [reqFilter, setReqFilter] = useState('')
  const [memberFilter, setMemberFilter] = useState('ALL')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [chargesPage, setChargesPage] = useState(1)
  const [chargesPageSize, setChargesPageSize] = useState(20)
  const [txPage, setTxPage] = useState(1)
  const [txPageSize, setTxPageSize] = useState(20)
  const [myAllocPage, setMyAllocPage] = useState(1)
  const [myAllocPageSize, setMyAllocPageSize] = useState(20)
  const [exporting, setExporting] = useState(false)
  const queryClient = useQueryClient()
  const meta = useQuery({
    queryKey: ['portal-meta'],
    queryFn: authApi.getMeta,
    retry: false,
  })
  const canOpenPoints =
    meta.data?.self_service_billing_unit === SERVICE_POINTS &&
    workspace.org?.kind === 'PERSONAL' &&
    orgRole === 'OWNER' &&
    !workspace.billingAccounts.some(
      ({ currency }) => currency === SERVICE_POINTS
    )
  const openAccount = useMutation({
    mutationFn: () => orgsApi.openBillingAccount(orgId!, SERVICE_POINTS),
    onSuccess: async ({ data }) => {
      await queryClient.invalidateQueries({
        queryKey: ['client-billing-accounts', orgId],
      })
      workspace.setBillingAccount(data.id)
      toast.success('积分账户已开通')
    },
    onError: (error) => toast.error(describeError(error).message),
  })

  const accountQuery = useQuery({
    queryKey: ['client-billing-account', accountId],
    queryFn: () => orgsApi.getBillingAccount(accountId!),
    enabled: Boolean(accountId),
  })
  const walletQuery = useQuery({
    queryKey: ['client-wallet', accountId],
    queryFn: () => billingApi.getWallet(accountId!),
    enabled: Boolean(accountId),
  })
  const membersFilterQuery = useQuery({
    queryKey: ['client-billing-members', orgId],
    queryFn: () => orgsApi.listMembers(orgId!, { limit: 200, offset: 0 }),
    enabled: Boolean(orgId && isEnterprise && canReadFinance),
  })
  const activeMemberFilter =
    isEnterprise && canReadFinance && memberFilter !== 'ALL'
      ? memberFilter
      : undefined
  const chargeFromIso = fromDate ? `${fromDate}T00:00:00Z` : undefined
  const chargeToIso = toDate ? `${toDate}T23:59:59Z` : undefined
  const chargesQuery = useQuery({
    queryKey: [
      'client-charges',
      accountId,
      reqFilter,
      activeMemberFilter,
      chargeFromIso,
      chargeToIso,
      chargesPage,
      chargesPageSize,
    ],
    queryFn: () =>
      billingApi.listCharges(accountId!, {
        limit: chargesPageSize,
        offset: (chargesPage - 1) * chargesPageSize,
        ...(reqFilter.trim() ? { request_id: reqFilter.trim() } : {}),
        ...(activeMemberFilter ? { member_id: activeMemberFilter } : {}),
        ...(chargeFromIso ? { from: chargeFromIso } : {}),
        ...(chargeToIso ? { to: chargeToIso } : {}),
      }),
    enabled: Boolean(accountId),
  })
  const myAllocsQuery = useQuery({
    queryKey: [
      'client-my-allocations',
      accountId,
      myAllocPage,
      myAllocPageSize,
    ],
    queryFn: () =>
      enterpriseApi.listAllocations(accountId!, {
        limit: myAllocPageSize,
        offset: (myAllocPage - 1) * myAllocPageSize,
      }),
    enabled: Boolean(accountId && showMemberAllocationsTab),
  })
  const txQuery = useQuery({
    queryKey: ['client-transactions', accountId, txPage, txPageSize],
    queryFn: () =>
      billingApi.listTransactions(accountId!, {
        limit: txPageSize,
        offset: (txPage - 1) * txPageSize,
      }),
    enabled: Boolean(accountId && canReadFinance),
  })
  const profileQuery = useQuery({
    queryKey: ['client-billing-profile', orgId],
    queryFn: () => orgsApi.getBillingProfile(orgId!),
    enabled: Boolean(orgId && canEditSettings),
  })

  async function handleExport(type: 'charges' | 'transactions') {
    if (!accountId) return
    setExporting(true)
    try {
      const csv = await billingApi.exportCsv(accountId, type, {
        ...(type === 'charges' && reqFilter.trim()
          ? { request_id: reqFilter.trim() }
          : {}),
        ...(type === 'charges' && chargeFromIso ? { from: chargeFromIso } : {}),
        ...(type === 'charges' && chargeToIso ? { to: chargeToIso } : {}),
      })
      triggerDownload(`${type}-${accountId.slice(0, 8)}.csv`, csv)
      toast.success('CSV 导出已开始')
    } catch (err) {
      toast.error(describeError(err).message)
    } finally {
      setExporting(false)
    }
  }

  const lotCols: ColumnDef<WalletLot>[] = [
    {
      accessorKey: 'kind',
      header: '类型',
      cell: ({ row }) => (
        <StatusBadge
          domain={
            walletQuery.data?.currency === SERVICE_POINTS
              ? 'pointsLotKind'
              : 'lotKind'
          }
          value={row.original.kind}
        />
      ),
    },
    {
      accessorKey: 'available_atoms',
      header: '可用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.available_atoms}
          currency={walletQuery.data?.currency}
        />
      ),
    },
    {
      accessorKey: 'spent_atoms',
      header: '已用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.spent_atoms}
          currency={walletQuery.data?.currency}
        />
      ),
    },
    ...(walletQuery.data?.currency === SERVICE_POINTS
      ? [
          {
            accessorKey: 'adjusted_atoms',
            header: '调减',
            cell: ({ row }) => (
              <Amount
                atoms={row.original.adjusted_atoms}
                currency={SERVICE_POINTS}
              />
            ),
          } satisfies ColumnDef<WalletLot>,
        ]
      : []),
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) =>
        row.original.expires_at
          ? formatDateTime(row.original.expires_at)
          : '永不过期',
    },
    {
      accessorKey: 'external_ref',
      header: '参考号',
      cell: ({ row }) => <CopyableText value={row.original.external_ref} />,
    },
  ]

  const chargeCols: ColumnDef<CustomerCharge>[] = [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'request_id',
      header: '请求 ID',
      cell: ({ row }) => <CopyableText value={row.original.request_id} />,
    },
    ...(isEnterprise && canReadFinance
      ? [
          {
            id: 'member',
            header: '归属成员',
            cell: ({ row }) => {
              const name = row.original.member_name
              const email = row.original.member_email
              const memberId = row.original.member_id
              if (name || email) {
                return (
                  <div className='min-w-0'>
                    <div className='truncate font-medium'>{name ?? email}</div>
                    {name && email && (
                      <div className='truncate text-xs text-muted-foreground'>
                        {email}
                      </div>
                    )}
                  </div>
                )
              }
              return memberId ? (
                <CopyableText value={memberId} />
              ) : (
                <span className='text-muted-foreground'>—</span>
              )
            },
          } satisfies ColumnDef<CustomerCharge>,
        ]
      : []),
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '协议' },
    {
      accessorKey: 'outcome',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='charge' value={row.original.outcome} />
      ),
    },
    {
      accessorKey: 'customer_atoms',
      header: '原费用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.customer_atoms}
          currency={row.original.currency}
        />
      ),
    },
    {
      accessorKey: 'refunded_atoms',
      header: '退款',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.refunded_atoms}
          currency={row.original.currency}
        />
      ),
    },
    {
      accessorKey: 'net_customer_atoms',
      header: '净费用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.net_customer_atoms}
          currency={row.original.currency}
        />
      ),
    },
  ]

  const txCols: ColumnDef<CustomerTransaction>[] = [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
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
        />
      ),
    },
    {
      accessorKey: 'external_ref',
      header: '外部单号',
      cell: ({ row }) => <CopyableText value={row.original.external_ref} />,
    },
    {
      accessorKey: 'reason',
      header: '说明',
      cell: ({ row }) => row.original.reason ?? '—',
    },
  ]

  const myAllocCurrency =
    myAllocsQuery.data?.currency ?? workspace.billingAccount?.currency

  const myAllocCols: ColumnDef<MemberAllocation>[] = [
    {
      accessorKey: 'amount_atoms',
      header: '发放额度',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.amount_atoms}
          currency={row.original.currency ?? myAllocCurrency}
        />
      ),
    },
    {
      accessorKey: 'available_atoms',
      header: '剩余可用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.available_atoms}
          currency={row.original.currency ?? myAllocCurrency}
        />
      ),
    },
    {
      accessorKey: 'spent_atoms',
      header: '已消费',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.spent_atoms}
          currency={row.original.currency ?? myAllocCurrency}
        />
      ),
    },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge
          domain='allocation'
          value={allocationDisplayStatus(
            row.original.status,
            row.original.available_atoms,
            row.original.spent_atoms
          )}
        />
      ),
    },
    {
      accessorKey: 'reason',
      header: '说明',
      cell: ({ row }) => row.original.reason || '—',
    },
    {
      accessorKey: 'expires_at',
      header: '到期时间',
      cell: ({ row }) =>
        row.original.expires_at
          ? formatDateTime(row.original.expires_at)
          : '长期有效',
    },
    {
      accessorKey: 'created_at',
      header: '分配时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
  ]

  return (
    <PageLayout
      title='账单与额度'
      description='查看钱包余额、赠金批次与到期时间、消费与充值流水，支持 CSV 账单导出及开票资料维护。'
      actions={
        <div className='flex gap-2'>
          {canOpenPoints && (
            <Button
              size='sm'
              disabled={openAccount.isPending || workspace.loading}
              onClick={() => openAccount.mutate()}
            >
              开通积分账户
            </Button>
          )}
          <Button
            size='sm'
            variant='outline'
            disabled={!accountId || exporting}
            onClick={() => void handleExport('charges')}
          >
            <Download /> 导出消费 CSV
          </Button>
          {canReadFinance && (
            <Button
              size='sm'
              variant='outline'
              disabled={!accountId || exporting}
              onClick={() => void handleExport('transactions')}
            >
              <Download /> 导出流水 CSV
            </Button>
          )}
        </div>
      }
    >
      {accountId &&
        workspace.billingAccount?.currency === SERVICE_POINTS &&
        ['OWNER', 'FINANCE'].includes(orgRole) && (
          <PointPurchases
            accountId={accountId}
            purchasable={workspace.billingAccount.enabled}
            enterprise={isEnterprise}
          />
        )}
      <QueryContent query={walletQuery}>
        {(wallet) => (
          <>
            {wallet.enterprise_managed && canReadFinance ? (
              <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
                <StatCard
                  label='企业总可用余额'
                  value={
                    <Amount
                      atoms={
                        wallet.enterprise_total_available_atoms ??
                        wallet.available_atoms
                      }
                      currency={wallet.currency}
                    />
                  }
                  hint='可分配池与成员已分配可用之和'
                />
                <StatCard
                  label='企业可分配池'
                  value={
                    <Amount
                      atoms={wallet.assignable_atoms ?? '0'}
                      currency={wallet.currency}
                    />
                  }
                  hint='企业池待分配余额'
                />
                <StatCard
                  label='全员已分配剩余'
                  value={
                    <Amount
                      atoms={wallet.member_available_atoms ?? '0'}
                      currency={wallet.currency}
                    />
                  }
                  hint={
                    <>
                      预扣中{' '}
                      <Amount
                        atoms={wallet.member_reserved_atoms ?? '0'}
                        currency={wallet.currency}
                      />
                    </>
                  }
                />
                <StatCard
                  label='我的个人额度'
                  value={
                    <Amount
                      atoms={resolvePersonalWalletAtoms(wallet)}
                      currency={wallet.currency}
                    />
                  }
                  hint={
                    <>
                      我的已用{' '}
                      <Amount
                        atoms={resolvePersonalSpentAtoms(wallet)}
                        currency={wallet.currency}
                      />{' '}
                      · 企业累计消费{' '}
                      <Amount
                        atoms={wallet.spent_atoms}
                        currency={wallet.currency}
                      />
                    </>
                  }
                />
              </div>
            ) : wallet.enterprise_managed ? (
              <div className='grid gap-4 sm:grid-cols-3'>
                <StatCard
                  label='我的可用额度'
                  value={
                    <Amount
                      atoms={resolvePersonalWalletAtoms(wallet)}
                      currency={wallet.currency}
                    />
                  }
                />
                <StatCard
                  label='预扣中'
                  value={
                    <Amount
                      atoms={resolvePersonalReservedAtoms(wallet)}
                      currency={wallet.currency}
                    />
                  }
                />
                <StatCard
                  label='累计已消费'
                  value={
                    <Amount
                      atoms={resolvePersonalSpentAtoms(wallet)}
                      currency={wallet.currency}
                    />
                  }
                />
              </div>
            ) : (
              <div
                className={
                  wallet.currency === SERVICE_POINTS
                    ? 'grid gap-4 sm:grid-cols-3'
                    : 'grid gap-4 sm:grid-cols-2 xl:grid-cols-4'
                }
              >
                <StatCard
                  label='可用余额'
                  value={
                    <Amount
                      atoms={wallet.available_atoms}
                      currency={wallet.currency}
                    />
                  }
                />
                <StatCard
                  label='预扣中'
                  hint={
                    wallet.reservation_breakdown && (
                      <div className='grid gap-1'>
                        <span>
                          执行中{' '}
                          <Amount
                            atoms={wallet.reservation_breakdown.executing_atoms}
                            currency={wallet.currency}
                          />
                        </span>
                        <span>
                          费用待核{' '}
                          <Amount
                            atoms={wallet.reservation_breakdown.pending_atoms}
                            currency={wallet.currency}
                          />
                        </span>
                        <span>
                          其他预留{' '}
                          <Amount
                            atoms={wallet.reservation_breakdown.other_atoms}
                            currency={wallet.currency}
                          />
                        </span>
                      </div>
                    )
                  }
                  value={
                    <Amount
                      atoms={wallet.reserved_atoms}
                      currency={wallet.currency}
                    />
                  }
                />
                <StatCard
                  label='累计已消费'
                  value={
                    <Amount
                      atoms={wallet.spent_atoms}
                      currency={wallet.currency}
                    />
                  }
                />
                {wallet.currency !== SERVICE_POINTS && (
                  <StatCard
                    label='信用额度'
                    value={
                      <Amount
                        atoms={wallet.credit_limit_atoms ?? '0'}
                        currency={wallet.currency}
                      />
                    }
                  />
                )}
              </div>
            )}

            {wallet.lots && wallet.lots.length > 0 && (
              <SectionCard
                title={
                  wallet.currency === SERVICE_POINTS
                    ? wallet.enterprise_managed
                      ? '企业积分批次（付费积分与赠送积分）'
                      : '积分批次（付费积分与赠送积分）'
                    : wallet.enterprise_managed
                      ? '企业资金与赠金批次'
                      : '资金与赠金批次'
                }
              >
                <DataGrid
                  rows={wallet.lots}
                  columns={lotCols}
                  getRowId={(lot) => lot.id}
                  emptyText='暂无批次'
                />
              </SectionCard>
            )}
          </>
        )}
      </QueryContent>

      <Tabs defaultValue='charges' className='gap-4'>
        <TabsList className='flex-wrap'>
          <TabsTrigger value='charges'>消费明细</TabsTrigger>
          {showMemberAllocationsTab && (
            <TabsTrigger value='my-allocations'>我的额度分配</TabsTrigger>
          )}
          {canReadFinance && (
            <TabsTrigger value='transactions'>充值与流水</TabsTrigger>
          )}
          {canEditSettings && (
            <TabsTrigger value='settings'>账户配额设置</TabsTrigger>
          )}
          {canEditSettings && (
            <TabsTrigger value='profile'>发票与账单资料</TabsTrigger>
          )}
        </TabsList>

        <TabsContent value='charges' className='space-y-3'>
          <div className='flex flex-wrap items-center gap-2'>
            <Input
              placeholder='按请求 ID 精准过滤…'
              value={reqFilter}
              onChange={(event) => {
                setReqFilter(event.target.value)
                setChargesPage(1)
              }}
              className='max-w-xs'
            />
            {isEnterprise && canReadFinance && (
              <Select
                value={memberFilter}
                onValueChange={(value) => {
                  setMemberFilter(value)
                  setChargesPage(1)
                }}
              >
                <SelectTrigger className='w-48' aria-label='按成员筛选'>
                  <SelectValue placeholder='全部成员' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='ALL'>全部成员</SelectItem>
                  {(membersFilterQuery.data?.items ?? []).map((member) => (
                    <SelectItem key={member.member_id} value={member.member_id}>
                      {member.display_name || member.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              type='date'
              aria-label='开始日期'
              value={fromDate}
              onChange={(event) => {
                setFromDate(event.target.value)
                setChargesPage(1)
              }}
              className='w-40'
            />
            <Input
              type='date'
              aria-label='结束日期'
              value={toDate}
              onChange={(event) => {
                setToDate(event.target.value)
                setChargesPage(1)
              }}
              className='w-40'
            />
          </div>
          <QueryContent query={chargesQuery}>
            {({ items, total }) => (
              <div className='space-y-3'>
                <DataGrid
                  rows={items}
                  columns={chargeCols}
                  getRowId={(row) => row.id}
                  emptyText='暂无消费记录'
                />
                <Pager
                  page={chargesPage}
                  pageSize={chargesPageSize}
                  hasNext={
                    total !== undefined
                      ? chargesPage * chargesPageSize < total
                      : items.length >= chargesPageSize
                  }
                  total={total}
                  onChange={(patch) => {
                    if (patch.pageSize !== undefined) {
                      setChargesPageSize(Number(patch.pageSize))
                      setChargesPage(1)
                    } else {
                      setChargesPage(
                        patch.page !== undefined ? Number(patch.page) : 1
                      )
                    }
                  }}
                />
              </div>
            )}
          </QueryContent>
        </TabsContent>

        {showMemberAllocationsTab && (
          <TabsContent value='my-allocations'>
            <QueryContent query={myAllocsQuery}>
              {({ items, total }) => (
                <div className='space-y-3'>
                  <DataGrid
                    rows={items}
                    columns={myAllocCols}
                    getRowId={(row) => row.id}
                    emptyText='暂无分配给你的企业额度'
                  />
                  <Pager
                    page={myAllocPage}
                    pageSize={myAllocPageSize}
                    hasNext={
                      total !== undefined
                        ? myAllocPage * myAllocPageSize < total
                        : items.length >= myAllocPageSize
                    }
                    total={total}
                    onChange={(patch) => {
                      if (patch.pageSize !== undefined) {
                        setMyAllocPageSize(Number(patch.pageSize))
                        setMyAllocPage(1)
                      } else {
                        setMyAllocPage(
                          patch.page !== undefined ? Number(patch.page) : 1
                        )
                      }
                    }}
                  />
                </div>
              )}
            </QueryContent>
          </TabsContent>
        )}

        {canReadFinance && (
          <TabsContent value='transactions'>
            <QueryContent query={txQuery}>
              {({ items, total }) => (
                <div className='space-y-3'>
                  <DataGrid
                    rows={items}
                    columns={txCols}
                    getRowId={(row) => row.id}
                    emptyText='暂无资金流水'
                  />
                  <Pager
                    page={txPage}
                    pageSize={txPageSize}
                    hasNext={
                      total !== undefined
                        ? txPage * txPageSize < total
                        : items.length >= txPageSize
                    }
                    total={total}
                    onChange={(patch) => {
                      if (patch.pageSize !== undefined) {
                        setTxPageSize(Number(patch.pageSize))
                        setTxPage(1)
                      } else {
                        setTxPage(
                          patch.page !== undefined ? Number(patch.page) : 1
                        )
                      }
                    }}
                  />
                </div>
              )}
            </QueryContent>
          </TabsContent>
        )}

        {canEditSettings && (
          <TabsContent value='settings'>
            <SectionCard title='计费账户与开发者密钥策略'>
              <QueryContent query={accountQuery}>
                {(acct) => (
                  <ApiForm
                    key={acct.updatedAt}
                    schema={accountSettingsSchema}
                    defaultValues={{
                      name: acct.name,
                      developer_key_spend_limit_decimal:
                        acct.developerKeySpendLimitAtoms
                          ? atomsToDecimal(acct.developerKeySpendLimitAtoms)
                          : '',
                      developer_max_active_keys:
                        acct.developerMaxActiveKeys !== null
                          ? String(acct.developerMaxActiveKeys)
                          : '',
                    }}
                    submitText='保存设置'
                    successText='账户设置已更新'
                    refresh={[
                      'client-billing-account',
                      'client-billing-accounts',
                    ]}
                    onSubmit={(values) =>
                      orgsApi.updateBillingAccount(acct.id, {
                        ...(canEditAccountName ? { name: values.name } : {}),
                        developer_key_spend_limit_atoms:
                          values.developer_key_spend_limit_decimal
                            ? decimalToAtoms(
                                values.developer_key_spend_limit_decimal,
                                { allowZero: true }
                              )
                            : null,
                        developer_max_active_keys:
                          values.developer_max_active_keys
                            ? Number(values.developer_max_active_keys)
                            : null,
                      })
                    }
                  >
                    {({ control }) => (
                      <>
                        <TextField
                          control={control}
                          name='name'
                          label='计费账户名称'
                          disabled={!canEditAccountName}
                        />
                        <TextField
                          control={control}
                          name='developer_key_spend_limit_decimal'
                          label='开发者单 Key 消费上限（留空不限）'
                        />
                        <TextField
                          control={control}
                          name='developer_max_active_keys'
                          label='开发者最多活跃 Key 数量（1-1000，留空不限）'
                        />
                      </>
                    )}
                  </ApiForm>
                )}
              </QueryContent>
            </SectionCard>
          </TabsContent>
        )}

        {canEditSettings && (
          <TabsContent value='profile'>
            <SectionCard title='组织开票与账单联系资料'>
              <QueryContent query={profileQuery}>
                {(profile) => (
                  <ApiForm
                    key={profile.updated_at ?? 'init'}
                    schema={billingProfileSchema}
                    defaultValues={{
                      legal_name: profile.legal_name,
                      tax_id: profile.tax_id,
                      billing_email: profile.billing_email,
                      address_line1: profile.address_line1,
                      city: profile.city,
                      country: profile.country,
                    }}
                    submitText='保存开票资料'
                    successText='开票资料已保存'
                    refresh={['client-billing-profile']}
                    onSubmit={(values) =>
                      orgsApi.updateBillingProfile(orgId!, values)
                    }
                  >
                    {({ control }) => (
                      <>
                        <TextField
                          control={control}
                          name='legal_name'
                          label='企业 / 发票抬头'
                        />
                        <TextField
                          control={control}
                          name='tax_id'
                          label='税号 / VAT ID'
                        />
                        <TextField
                          control={control}
                          name='billing_email'
                          label='账单接收邮箱'
                        />
                        <TextField
                          control={control}
                          name='country'
                          label='国家 / 地区'
                        />
                        <TextField control={control} name='city' label='城市' />
                        <TextField
                          control={control}
                          name='address_line1'
                          label='详细地址'
                        />
                      </>
                    )}
                  </ApiForm>
                )}
              </QueryContent>
            </SectionCard>
          </TabsContent>
        )}
      </Tabs>
    </PageLayout>
  )
}
