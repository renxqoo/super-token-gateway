import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import {
  type FiatCurrency,
  type Plan,
  type PlanBillingCycle,
  type PlanResetInterval,
} from '@/api/billing'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  formatCurrencyOptionLabel,
  formatFiatCents,
  isValidCurrencyAmount,
  parseFiatAllowZeroToCents,
} from '@/lib/money'
import { cn } from '@/lib/utils'
import { planCodeSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { QueryContent } from '@/components/page/query-content'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { SubscriptionsTab } from './subscriptions-tab'

const RESET_INTERVAL_LABEL: Record<PlanResetInterval, string> = {
  DAILY: '每日重置',
  MONTHLY: '每月重置',
}

function PlanDialog({
  open,
  onClose,
  plan,
}: {
  open: boolean
  onClose: () => void
  plan: Plan | null
}) {
  const isEdit = Boolean(plan)
  const queryClient = useQueryClient()
  const { settlementCurrencies, fiatPaymentCurrencies, registry } =
    useCurrencies()
  const [code, setCode] = useState(plan?.code ?? '')
  const [name, setName] = useState(plan?.name ?? '')
  const [currency, setCurrency] = useState<SettlementCurrency>(
    plan?.currency ?? 'USD'
  )
  const [billingCycle, setBillingCycle] = useState<PlanBillingCycle>(
    plan?.billing_cycle ?? 'MONTHLY'
  )
  const [fiatCurrency, setFiatCurrency] = useState<FiatCurrency>(
    plan?.price_fiat_currency ?? 'USD'
  )
  const fiatMinorDigits = registry[fiatCurrency]?.minor_digits ?? 2
  const [priceFiat, setPriceFiat] = useState(() => {
    if (!plan) return '20.00'
    const minor = registry[plan.price_fiat_currency]?.minor_digits ?? 2
    return (plan.price_fiat_cents / 10 ** minor).toFixed(minor)
  })
  const [allowance, setAllowance] = useState(
    plan
      ? atomsToDecimal(plan.allowance_atoms, plan.currency, { registry })
      : '25'
  )
  const [resetInterval, setResetInterval] = useState<PlanResetInterval>(
    plan?.reset_interval ?? 'MONTHLY'
  )
  const [stripePriceId, setStripePriceId] = useState(
    plan?.stripe_price_id ?? ''
  )
  const [enabled, setEnabled] = useState(plan?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写套餐名称')
      const priceCents = parseFiatAllowZeroToCents(priceFiat, fiatMinorDigits)
      if (priceCents === null) throw new Error('法币售价格式无效')
      if (!isValidCurrencyAmount(allowance, currency, { registry })) {
        throw new Error(`周期额度格式无效（${currency} 正数）`)
      }
      const allowanceAtoms = decimalToAtoms(allowance, currency, { registry })
      if (plan) {
        return billingApi.updatePlan(plan.id, {
          name: name.trim(),
          price_fiat_cents: priceCents,
          allowance_atoms: allowanceAtoms,
          reset_interval: resetInterval,
          stripe_price_id: stripePriceId.trim() || null,
          enabled,
        })
      }
      if (!planCodeSchema.safeParse(code.trim()).success) {
        throw new Error('套餐编码须为小写字母/数字开头，2–64 位')
      }
      return billingApi.createPlan({
        code: code.trim(),
        name: name.trim(),
        currency,
        billing_cycle: billingCycle,
        price_fiat_cents: priceCents,
        price_fiat_currency: fiatCurrency,
        allowance_atoms: allowanceAtoms,
        reset_interval: resetInterval,
        stripe_price_id: stripePriceId.trim() || null,
        enabled,
      })
    },
    onSuccess: () => {
      toast.success(isEdit ? '套餐已更新' : '套餐已创建')
      void queryClient.invalidateQueries({ queryKey: ['admin-plans'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[580px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            {isEdit && plan ? (
              <>
                编辑订阅套餐 ·{' '}
                <span className='text-[var(--brand-text)]'>{plan.name}</span>
              </>
            ) : (
              '新建订阅套餐'
            )}
          </DialogTitle>
          <DialogDescription>
            支持多币种动态结算、月付/年付周期与按日/按月额度重置。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
        >
          <div className='space-y-4 px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className='grid gap-3.5 sm:grid-cols-2'>
              <div className='space-y-1.5'>
                <div className='flex items-center justify-between gap-2'>
                  <Label htmlFor='pl-code'>套餐编码</Label>
                  {isEdit && (
                    <span className='text-[11px] text-[var(--text-muted)]'>
                      创建后不可修改
                    </span>
                  )}
                </div>
                <Input
                  id='pl-code'
                  value={code}
                  disabled={isEdit}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder='pro_usd_m'
                  className={cn(
                    'font-mono-tabular text-[12.5px]',
                    isEdit && 'bg-[var(--bg-surface-subtle)]'
                  )}
                  spellCheck={false}
                  required
                />
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='pl-name'>套餐名称</Label>
                <Input
                  id='pl-name'
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder='Pro Monthly'
                  required
                />
              </div>
            </div>

            <div className='grid gap-3.5 sm:grid-cols-3'>
              <div className='space-y-1.5'>
                <Label htmlFor='pl-currency'>结算币种</Label>
                <Select
                  value={currency}
                  disabled={isEdit}
                  onValueChange={(value) =>
                    setCurrency(value as SettlementCurrency)
                  }
                >
                  <SelectTrigger id='pl-currency' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {settlementCurrencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='pl-cycle'>计费周期</Label>
                <Select
                  value={billingCycle}
                  disabled={isEdit}
                  onValueChange={(value) =>
                    setBillingCycle(value as PlanBillingCycle)
                  }
                >
                  <SelectTrigger id='pl-cycle' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='MONTHLY'>按月 (MONTHLY)</SelectItem>
                    <SelectItem value='YEARLY'>按年 (YEARLY)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='pl-reset'>额度重置周期</Label>
                <Select
                  value={resetInterval}
                  onValueChange={(value) =>
                    setResetInterval(value as PlanResetInterval)
                  }
                >
                  <SelectTrigger id='pl-reset' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='DAILY'>每日重置</SelectItem>
                    <SelectItem value='MONTHLY'>每月重置</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className='grid gap-3.5 sm:grid-cols-3'>
              <div className='space-y-1.5'>
                <Label htmlFor='pl-fiat-cur'>法币币种</Label>
                <Select
                  value={fiatCurrency}
                  disabled={isEdit}
                  onValueChange={(value) =>
                    setFiatCurrency(value as FiatCurrency)
                  }
                >
                  <SelectTrigger id='pl-fiat-cur' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {fiatPaymentCurrencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='pl-price'>法币售价（{fiatCurrency}）</Label>
                <div className='relative'>
                  <Input
                    id='pl-price'
                    value={priceFiat}
                    onChange={(event) => setPriceFiat(event.target.value)}
                    className='font-mono-tabular pe-12 text-[13px] font-semibold'
                    spellCheck={false}
                    required
                  />
                  <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-medium text-[var(--text-muted)]'>
                    {fiatCurrency}
                  </span>
                </div>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='pl-allowance'>
                  周期额度（{currencyUnitLabel(currency, registry)}）
                </Label>
                <div className='relative'>
                  <Input
                    id='pl-allowance'
                    value={allowance}
                    onChange={(event) => setAllowance(event.target.value)}
                    className='font-mono-tabular pe-14 text-[13px] font-semibold'
                    spellCheck={false}
                    required
                  />
                  <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-medium text-[var(--text-muted)]'>
                    {currency}
                  </span>
                </div>
              </div>
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='pl-stripe'>Stripe Price ID（可选）</Label>
              <Input
                id='pl-stripe'
                value={stripePriceId}
                onChange={(event) => setStripePriceId(event.target.value)}
                placeholder='price_...'
                className='font-mono-tabular text-[12.5px]'
                spellCheck={false}
              />
            </div>

            <div className='token-well flex items-center justify-between gap-4 px-4 py-3'>
              <div>
                <Label
                  htmlFor='pl-enabled'
                  className='text-[12.5px] font-semibold text-[var(--text-primary)]'
                >
                  启用售卖
                </Label>
                <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                  开启后租户可在控制台自助订阅或续费此套餐
                </div>
              </div>
              <Switch
                id='pl-enabled'
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

          <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button
              type='button'
              variant='outline'
              disabled={mutation.isPending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存套餐'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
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
