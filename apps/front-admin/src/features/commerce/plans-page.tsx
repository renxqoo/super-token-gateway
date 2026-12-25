import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatFiatCents } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type Plan, type PlanResetInterval } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PlanDialog } from './plan-dialog'
import { SubscriptionsTab } from './subscriptions-tab'

const RESET_INTERVAL_LABEL: Record<PlanResetInterval, string> = {
  DAILY: '每日重置',
  MONTHLY: '每月重置',
}

export function PlansPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Plan | null>(null)

  const plansQuery = useQuery({
    queryKey: ['admin-plans'],
    queryFn: () => billingApi.listPlans(),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      billingApi.updatePlan(id, { enabled }),
    onSuccess: () => {
      toast.success('套餐状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-plans'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const plansCount = plansQuery.data?.items.length

  return (
    <>
      <TabbedPageLayout
        title='订阅套餐与租户订阅'
        description='配置多币种周期订阅套餐与额度重置规则，管理租户订阅生命周期。'
        ariaLabel='订阅套餐视图'
        defaultTab='plans'
        actions={
          <Button
            type='button'
            onClick={() => {
              setEditing(null)
              setDialogOpen(true)
            }}
          >
            <Plus className='size-4' />
            新建套餐
          </Button>
        }
        tabs={[
          {
            value: 'plans',
            label: '订阅套餐',
            badge:
              plansCount !== undefined ? (
                <span
                  aria-hidden='true'
                  className='font-mono-tabular rounded-full bg-[var(--brand-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--brand-on-soft)]'
                >
                  {plansCount}
                </span>
              ) : undefined,
            content: (
              <QueryContent query={plansQuery}>
                {({ items }) => {
                  const enabledCount = items.filter(
                    (item) => item.enabled
                  ).length
                  return (
                    <DataTableCard
                      isEmpty={items.length === 0}
                      emptyTitle='暂无订阅套餐'
                      emptyDescription='点击右上角「新建套餐」创建首个多币种周期订阅套餐。'
                      emptyAction={
                        <Button
                          type='button'
                          size='sm'
                          onClick={() => {
                            setEditing(null)
                            setDialogOpen(true)
                          }}
                        >
                          <Plus className='size-4' />
                          新建套餐
                        </Button>
                      }
                      countLabel={`共 ${items.length} 个订阅套餐 · ${enabledCount} 个售卖中`}
                    >
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>名称 / 编码</TableHead>
                            <TableHead>币种 / 周期</TableHead>
                            <TableHead className='text-right'>
                              法币售价
                            </TableHead>
                            <TableHead className='text-right'>
                              周期额度 / 重置
                            </TableHead>
                            <TableHead>Stripe Price &amp; 状态</TableHead>
                            <TableHead className='w-px text-right'>
                              操作
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {items.map((plan) => (
                            <TableRow
                              key={plan.id}
                              data-state={
                                dialogOpen && editing?.id === plan.id
                                  ? 'selected'
                                  : undefined
                              }
                            >
                              <TableCell className='space-y-0.5'>
                                <div
                                  className={cn(
                                    'font-semibold',
                                    plan.enabled
                                      ? 'text-[var(--text-primary)]'
                                      : 'text-[var(--text-muted)]'
                                  )}
                                >
                                  {plan.name}
                                </div>
                                <div className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                                  {plan.code}
                                </div>
                              </TableCell>

                              <TableCell>
                                <div className='flex items-center gap-1.5'>
                                  <StatusBadge
                                    domain='currency'
                                    value={plan.currency}
                                  />
                                  <StatusBadge
                                    domain='planCycle'
                                    value={plan.billing_cycle}
                                  />
                                </div>
                              </TableCell>

                              <TableCell
                                className={cn(
                                  'font-mono-tabular text-right text-[13px] whitespace-nowrap',
                                  plan.enabled
                                    ? 'font-semibold text-[var(--text-primary)]'
                                    : 'font-medium text-[var(--text-muted)]'
                                )}
                              >
                                {formatFiatCents(
                                  plan.price_fiat_cents,
                                  plan.price_fiat_currency,
                                  registry
                                )}
                              </TableCell>

                              <TableCell className='text-right'>
                                <div
                                  className={cn(
                                    'text-[13px] font-medium',
                                    plan.enabled
                                      ? 'text-[var(--text-primary)]'
                                      : 'text-[var(--text-muted)]'
                                  )}
                                >
                                  <Amount
                                    atoms={plan.allowance_atoms}
                                    currency={plan.currency}
                                    registry={registry}
                                  />
                                </div>
                                <div className='text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                                  {RESET_INTERVAL_LABEL[plan.reset_interval]}
                                </div>
                              </TableCell>

                              <TableCell>
                                <div className='flex items-center gap-3'>
                                  <Switch
                                    aria-label={`切换套餐 ${plan.name} 启用状态`}
                                    checked={plan.enabled}
                                    disabled={toggleMutation.isPending}
                                    onCheckedChange={(checked) =>
                                      toggleMutation.mutate({
                                        id: plan.id,
                                        enabled: checked,
                                      })
                                    }
                                  />
                                  <span className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                                    {plan.stripe_price_id ?? '—'}
                                    {!plan.enabled && (
                                      <span className='ms-1.5 font-sans text-[11.5px] text-[var(--text-muted)]'>
                                        · 已下架
                                      </span>
                                    )}
                                  </span>
                                </div>
                              </TableCell>

                              <TableCell className='w-px text-right whitespace-nowrap'>
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='ghost'
                                  aria-label={`编辑套餐 ${plan.name}`}
                                  className='font-semibold text-[var(--brand-text)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-on-soft)]'
                                  onClick={() => {
                                    setEditing(plan)
                                    setDialogOpen(true)
                                  }}
                                >
                                  编辑
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </DataTableCard>
                  )
                }}
              </QueryContent>
            ),
          },
          {
            value: 'subscriptions',
            label: '租户订阅',
            content: <SubscriptionsTab />,
          },
        ]}
      />

      {dialogOpen && (
        <PlanDialog
          key={editing?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          plan={editing}
        />
      )}
    </>
  )
}
