import { useState } from 'react'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { authApi, billingApi, orgsApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import {
  type CustomerCharge,
  type CustomerTransaction,
  type WalletLot,
} from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, decimalToAtoms, isValidAmount } from '@/lib/money'
import { requiredText } from '@/lib/validation'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatCard } from '@/components/display/stat-card'
import { ApiForm, TextField } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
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
  const accountId = workspace.billingAccountId
  const orgId = workspace.orgId
  const orgRole = workspace.org?.role ?? 'VIEWER'
  const isEnterprise = Boolean(workspace.billingAccount?.enterpriseManaged)
  const canReadFinance = !isEnterprise || ['OWNER', 'FINANCE'].includes(orgRole)
  const canEditSettings = ['OWNER', 'ADMIN', 'FINANCE'].includes(orgRole)
  const canEditAccountName = ['OWNER', 'ADMIN'].includes(orgRole)
  const [reqFilter, setReqFilter] = useState('')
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
  const chargesQuery = useQuery({
    queryKey: ['client-charges', accountId, reqFilter],
    queryFn: () =>
      billingApi.listCharges(accountId!, {
        limit: 100,
        offset: 0,
        ...(reqFilter.trim() ? { request_id: reqFilter.trim() } : {}),
      }),
    enabled: Boolean(accountId),
  })
  const txQuery = useQuery({
    queryKey: ['client-transactions', accountId],
    queryFn: () =>
      billingApi.listTransactions(accountId!, { limit: 100, offset: 0 }),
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
    { accessorKey: 'kind', header: '类型' },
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
      cell: ({ row }) => formatDateTime(row.original.expires_at),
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
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '协议' },
    {
      accessorKey: 'outcome',
      header: '状态',
      cell: ({ row }) => (
        <Badge variant='outline'>{row.original.outcome}</Badge>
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
    { accessorKey: 'kind', header: '类型' },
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
          />
        )}
      <QueryContent query={walletQuery}>
        {(wallet) => (
          <>
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              <StatCard
                label='可用余额'
                value={
                  <Amount
                    atoms={
                      wallet.enterprise_managed &&
                      wallet.member_available_atoms !== undefined
                        ? wallet.member_available_atoms
                        : wallet.available_atoms
                    }
                    currency={wallet.currency}
                  />
                }
              />
              <StatCard
                label='预扣中'
                value={
                  <Amount
                    atoms={
                      wallet.enterprise_managed &&
                      wallet.member_reserved_atoms !== undefined
                        ? wallet.member_reserved_atoms
                        : wallet.reserved_atoms
                    }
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
              <StatCard
                label={
                  wallet.enterprise_managed ? '企业可分配余额' : '信用额度'
                }
                value={
                  <Amount
                    atoms={
                      wallet.enterprise_managed
                        ? (wallet.assignable_atoms ?? '0')
                        : (wallet.credit_limit_atoms ?? '0')
                    }
                    currency={wallet.currency}
                  />
                }
              />
            </div>

            {wallet.lots && wallet.lots.length > 0 && (
              <SectionCard title='资金与赠金批次'>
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
        <TabsList>
          <TabsTrigger value='charges'>消费明细</TabsTrigger>
          <TabsTrigger value='transactions'>充值与流水</TabsTrigger>
          <TabsTrigger value='settings'>账户配额设置</TabsTrigger>
          <TabsTrigger value='profile'>发票与账单资料</TabsTrigger>
        </TabsList>

        <TabsContent value='charges' className='space-y-3'>
          <Input
            placeholder='按请求 ID 精准过滤…'
            value={reqFilter}
            onChange={(event) => setReqFilter(event.target.value)}
            className='max-w-sm'
          />
          <QueryContent query={chargesQuery}>
            {({ items }) => (
              <DataGrid
                rows={items}
                columns={chargeCols}
                getRowId={(row) => row.id}
                emptyText='暂无消费记录'
              />
            )}
          </QueryContent>
        </TabsContent>

        <TabsContent value='transactions'>
          {canReadFinance ? (
            <QueryContent query={txQuery}>
              {({ items }) => (
                <DataGrid
                  rows={items}
                  columns={txCols}
                  getRowId={(row) => row.id}
                  emptyText='暂无资金流水'
                />
              )}
            </QueryContent>
          ) : (
            <p className='text-sm text-muted-foreground'>
              仅企业 OWNER / FINANCE 角色可查看企业资金充值流水。
            </p>
          )}
        </TabsContent>

        <TabsContent value='settings'>
          <SectionCard title='计费账户与开发者密钥策略'>
            {canEditSettings ? (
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
            ) : (
              <p className='text-sm text-muted-foreground'>
                仅 OWNER / ADMIN / FINANCE 角色可修改计费账户策略。
              </p>
            )}
          </SectionCard>
        </TabsContent>

        <TabsContent value='profile'>
          <SectionCard title='组织开票与账单联系资料'>
            {['OWNER', 'ADMIN', 'FINANCE'].includes(
              workspace.org?.role ?? ''
            ) ? (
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
            ) : (
              <p className='text-sm text-muted-foreground'>
                仅 OWNER / ADMIN / FINANCE 角色可维护组织开票资料。
              </p>
            )}
          </SectionCard>
        </TabsContent>
      </Tabs>
    </PageLayout>
  )
}
