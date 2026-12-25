import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { ProgressBar } from '@gateway/console-ui/display/progress-bar'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatCurrencyAtoms } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Ban } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminSubscription, type SubscriptionStatus } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

const SUB_STATUS_OPTIONS: readonly {
  value: SubscriptionStatus
  label: string
}[] = [
  { value: 'ACTIVE', label: '生效中 (ACTIVE)' },
  { value: 'PAST_DUE', label: '逾期未付 (PAST_DUE)' },
  { value: 'CANCELLED', label: '已取消 (CANCELLED)' },
  { value: 'EXPIRED', label: '已过期 (EXPIRED)' },
]

function subscriptionStatusMeta(status: SubscriptionStatus): {
  variant: 'success' | 'warning' | 'destructive' | 'secondary'
  dotClass: string
} {
  switch (status) {
    case 'ACTIVE':
      return {
        variant: 'success',
        dotClass: 'bg-[var(--status-success)]',
      }
    case 'PAST_DUE':
      return {
        variant: 'warning',
        dotClass: 'bg-[var(--status-warning)]',
      }
    case 'CANCELLED':
      return {
        variant: 'destructive',
        dotClass: 'bg-[var(--status-danger)]',
      }
    case 'EXPIRED':
      return {
        variant: 'secondary',
        dotClass: 'bg-[var(--text-muted)]',
      }
  }
}

function computeRemainingPercent(
  remainingAtoms: string,
  allowanceAtoms: string
): number {
  const allowance = BigInt(allowanceAtoms)
  if (allowance <= 0n) return 0
  const remaining = BigInt(remainingAtoms)
  if (remaining <= 0n) return 0
  const pct = Number((remaining * 100n) / allowance)
  return Math.max(0, Math.min(100, pct))
}

export function SubscriptionsTab() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [statusFilter, setStatusFilter] = useState<'all' | SubscriptionStatus>(
    'all'
  )
  const [orgFilter, setOrgFilter] = useState('')
  const [cancelling, setCancelling] = useState<AdminSubscription | null>(null)

  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const subsQuery = useQuery({
    queryKey: ['admin-subscriptions', statusFilter, trimmedOrg],
    enabled: orgValid,
    queryFn: () =>
      billingApi.listSubscriptions({
        limit: 100,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
      }),
  })

  const cancelMutation = useMutation({
    mutationFn: (sub: AdminSubscription) =>
      billingApi.cancelSubscription(sub.id, {
        reason: 'admin_console_cancel',
      }),
    onSuccess: ({ data }, sub) => {
      toast.success(
        `订阅已取消，已回收剩余周期额度 ${formatCurrencyAtoms(
          data.expired_atoms,
          sub.currency,
          { registry }
        )}`
      )
      setCancelling(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-subscriptions'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const quickViews: QuickViewItem[] = [
    {
      key: 'all',
      label: '全部订阅',
      tone: 'brand',
      active: statusFilter === 'all',
      onClick: () => setStatusFilter('all'),
    },
    {
      key: 'active',
      label: '生效中',
      tone: 'success',
      active: statusFilter === 'ACTIVE',
      onClick: () => setStatusFilter('ACTIVE'),
    },
    {
      key: 'past-due',
      label: '逾期未付',
      tone: 'warning',
      active: statusFilter === 'PAST_DUE',
      onClick: () => setStatusFilter('PAST_DUE'),
    },
    {
      key: 'cancelled',
      label: '已取消',
      tone: 'danger',
      active: statusFilter === 'CANCELLED',
      onClick: () => setStatusFilter('CANCELLED'),
    },
  ]

  return (
    <div className='space-y-4'>
      <FilterToolbar quickViews={quickViews}>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'all' | SubscriptionStatus)
          }
        >
          <SelectTrigger className='w-52' aria-label='订阅状态筛选'>
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            {SUB_STATUS_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Input
          value={orgFilter}
          onChange={(event) => setOrgFilter(event.target.value)}
          placeholder='按组织 UUID 筛选…'
          aria-label='按组织 UUID 筛选'
          className='font-mono-tabular w-64 text-[12.5px]'
          spellCheck={false}
        />

        {!orgValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </FilterToolbar>

      {!orgValid ? (
        <EmptyState
          title='组织 UUID 格式无效'
          description='请修正无效的组织 UUID 筛选条件后再查询租户订阅。'
        />
      ) : (
        <QueryContent query={subsQuery}>
          {({ items }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无匹配的租户订阅记录'
              emptyDescription='当前筛选条件下未找到组织订阅记录。'
              countLabel={`共 ${items.length} 条租户订阅记录`}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>组织</TableHead>
                    <TableHead>套餐</TableHead>
                    <TableHead className='w-56'>剩余 / 周期额度</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>账期结束 / 下次重置</TableHead>
                    <TableHead className='w-px text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((sub) => {
                    const active =
                      sub.status === 'ACTIVE' || sub.status === 'PAST_DUE'
                    const remainingPercent = computeRemainingPercent(
                      sub.remaining_atoms,
                      sub.allowance_atoms
                    )
                    const meta = subscriptionStatusMeta(sub.status)
                    return (
                      <TableRow key={sub.id}>
                        <TableCell className='space-y-0.5'>
                          <div className='font-semibold text-[var(--text-primary)]'>
                            {sub.organization_name}
                          </div>
                          <CopyableText
                            value={sub.organization_id}
                            className='text-[11.5px] text-[var(--text-muted)]'
                          />
                        </TableCell>

                        <TableCell className='space-y-0.5'>
                          <div className='font-medium text-[var(--text-primary)]'>
                            {sub.plan_name}
                          </div>
                          <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                            {sub.plan_code}
                          </div>
                        </TableCell>

                        <TableCell>
                          <ProgressBar
                            percent={remainingPercent}
                            tone={
                              !active
                                ? 'danger'
                                : remainingPercent <= 15
                                  ? 'warning'
                                  : 'brand'
                            }
                            topLeft={
                              <Amount
                                atoms={sub.remaining_atoms}
                                currency={sub.currency}
                                registry={registry}
                              />
                            }
                            topRight={
                              <Amount
                                atoms={sub.allowance_atoms}
                                currency={sub.currency}
                                registry={registry}
                              />
                            }
                            bottomLabel={`剩余 ${remainingPercent}%`}
                          />
                        </TableCell>

                        <TableCell>
                          <Badge
                            variant={meta.variant}
                            className='font-mono-tabular'
                          >
                            <span
                              aria-hidden='true'
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                meta.dotClass
                              )}
                            />
                            {sub.status}
                          </Badge>
                        </TableCell>

                        <TableCell className='font-mono-tabular space-y-0.5 text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                          <div>到期：{formatDateTime(sub.period_end)}</div>
                          <div className='text-[11.5px] text-[var(--text-muted)]'>
                            重置：{formatDateTime(sub.next_allowance_reset_at)}
                          </div>
                        </TableCell>

                        <TableCell className='w-px text-right whitespace-nowrap'>
                          {active ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              className='font-medium text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                              onClick={() => setCancelling(sub)}
                            >
                              <Ban className='size-3.5' />
                              强制取消
                            </Button>
                          ) : (
                            <span className='px-2 text-[12px] text-[var(--text-muted)]'>
                              已终止
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>
          )}
        </QueryContent>
      )}

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(open) => !open && setCancelling(null)}
        title='强制取消租户订阅'
        desc={
          cancelling
            ? `确定立即取消组织「${cancelling.organization_name}」的「${cancelling.plan_name}」订阅吗？当前剩余周期额度将原子归零并写入 SUBSCRIPTION_EXPIRE 流水。`
            : ''
        }
        cancelBtnText='返回'
        confirmText='确认强制取消'
        destructive
        isLoading={cancelMutation.isPending}
        handleConfirm={() => cancelling && cancelMutation.mutate(cancelling)}
      />
    </div>
  )
}
