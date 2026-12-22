import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Ban } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminSubscription, type SubscriptionStatus } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { QueryContent } from '@/components/page/query-content'

const SUB_STATUSES: readonly SubscriptionStatus[] = [
  'ACTIVE',
  'PAST_DUE',
  'CANCELLED',
  'EXPIRED',
]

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
    onSuccess: ({ data }) => {
      toast.success(
        `订阅已取消，已回收剩余周期额度 ${data.expired_atoms} atoms`
      )
      setCancelling(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-subscriptions'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-3'>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'all' | SubscriptionStatus)
          }
        >
          <SelectTrigger className='w-44'>
            <SelectValue placeholder='订阅状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            {SUB_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {status}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          value={orgFilter}
          onChange={(event) => setOrgFilter(event.target.value)}
          placeholder='按组织 UUID 筛选…'
          className='max-w-xs font-mono text-xs'
        />
        {!orgValid && (
          <span className='text-xs text-destructive'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </div>

      {!orgValid ? (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
          请修正无效的组织 UUID 筛选条件后再查询租户订阅。
        </div>
      ) : (
        <QueryContent query={subsQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的租户订阅记录。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>组织</TableHead>
                      <TableHead>套餐</TableHead>
                      <TableHead>剩余 / 周期额度</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>账期结束 / 下次重置</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((sub) => {
                      const active =
                        sub.status === 'ACTIVE' || sub.status === 'PAST_DUE'
                      return (
                        <TableRow key={sub.id}>
                          <TableCell className='space-y-0.5 text-xs'>
                            <div className='font-medium'>
                              {sub.organization_name}
                            </div>
                            <CopyableText value={sub.organization_id} />
                          </TableCell>
                          <TableCell className='text-xs'>
                            <div className='font-medium'>{sub.plan_name}</div>
                            <div className='font-mono text-muted-foreground'>
                              {sub.plan_code}
                            </div>
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            <Amount
                              atoms={sub.remaining_atoms}
                              currency={sub.currency}
                              registry={registry}
                            />{' '}
                            /{' '}
                            <Amount
                              atoms={sub.allowance_atoms}
                              currency={sub.currency}
                              registry={registry}
                            />
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                sub.status === 'ACTIVE'
                                  ? 'secondary'
                                  : 'outline'
                              }
                            >
                              {sub.status}
                            </Badge>
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
                            <div>到期：{formatDateTime(sub.period_end)}</div>
                            <div>
                              重置：
                              {formatDateTime(sub.next_allowance_reset_at)}
                            </div>
                          </TableCell>
                          <TableCell className='text-right'>
                            {active ? (
                              <Button
                                type='button'
                                size='sm'
                                variant='destructive'
                                onClick={() => setCancelling(sub)}
                              >
                                <Ban className='size-3.5' /> 强制取消
                              </Button>
                            ) : (
                              <span className='text-xs text-muted-foreground'>
                                —
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )
          }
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
