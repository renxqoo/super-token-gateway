import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Pencil, Plus } from 'lucide-react'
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
import { planCodeSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
import { QueryContent } from '@/components/page/query-content'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { SubscriptionsTab } from './subscriptions-tab'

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
      <DialogContent className='sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑订阅套餐' : '新建订阅套餐'}</DialogTitle>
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
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-code'>套餐编码（code）</Label>
              <Input
                id='pl-code'
                value={code}
                disabled={isEdit}
                onChange={(event) => setCode(event.target.value)}
                placeholder='pro-monthly-usd'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-name'>套餐名称</Label>
              <Input
                id='pl-name'
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder='Pro 月度套餐'
                required
              />
            </div>
          </div>
          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-currency'>结算币种</Label>
              <Select
                value={currency}
                disabled={isEdit}
                onValueChange={(value) =>
                  setCurrency(value as SettlementCurrency)
                }
              >
                <SelectTrigger id='pl-currency'>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-cycle'>计费周期</Label>
              <Select
                value={billingCycle}
                disabled={isEdit}
                onValueChange={(value) =>
                  setBillingCycle(value as PlanBillingCycle)
                }
              >
                <SelectTrigger id='pl-cycle'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='MONTHLY'>按月（MONTHLY）</SelectItem>
                  <SelectItem value='YEARLY'>按年（YEARLY）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-reset'>额度重置周期</Label>
              <Select
                value={resetInterval}
                onValueChange={(value) =>
                  setResetInterval(value as PlanResetInterval)
                }
              >
                <SelectTrigger id='pl-reset'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='DAILY'>每日（DAILY）</SelectItem>
                  <SelectItem value='MONTHLY'>每月（MONTHLY）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-fiat-cur'>法币币种</Label>
              <Select
                value={fiatCurrency}
                disabled={isEdit}
                onValueChange={(value) =>
                  setFiatCurrency(value as FiatCurrency)
                }
              >
                <SelectTrigger id='pl-fiat-cur'>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-price'>售价（{fiatCurrency}）</Label>
              <Input
                id='pl-price'
                value={priceFiat}
                onChange={(event) => setPriceFiat(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pl-allowance'>
                周期额度（{currencyUnitLabel(currency, registry)}）
              </Label>
              <Input
                id='pl-allowance'
                value={allowance}
                onChange={(event) => setAllowance(event.target.value)}
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='pl-stripe'>Stripe Price ID（可选）</Label>
            <Input
              id='pl-stripe'
              value={stripePriceId}
              onChange={(event) => setStripePriceId(event.target.value)}
              placeholder='price_...'
              className='font-mono text-xs'
            />
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='pl-enabled'>启用售卖</Label>
            <Switch
              id='pl-enabled'
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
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

  return (
    <>
      <TabbedPageLayout
        title='订阅套餐与租户订阅'
        description='配置多币种周期订阅套餐、额度重置规则，并查看或强制取消租户生效中的订阅。'
        defaultTab='plans'
        tabs={[
          {
            value: 'plans',
            label: '订阅套餐',
            content: (
              <div className='space-y-4'>
                <div className='flex justify-end'>
                  <Button
                    onClick={() => {
                      setEditing(null)
                      setDialogOpen(true)
                    }}
                  >
                    <Plus className='size-4' /> 新建套餐
                  </Button>
                </div>
                <QueryContent query={plansQuery}>
                  {({ items }) =>
                    items.length === 0 ? (
                      <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                        暂无订阅套餐，点击右上角「新建套餐」创建。
                      </div>
                    ) : (
                      <div className='overflow-x-auto rounded-md border'>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>名称 / 编码</TableHead>
                              <TableHead>币种 / 周期</TableHead>
                              <TableHead>法币售价</TableHead>
                              <TableHead>周期额度 / 重置</TableHead>
                              <TableHead>Stripe Price</TableHead>
                              <TableHead>状态</TableHead>
                              <TableHead className='text-right'>操作</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {items.map((plan) => (
                              <TableRow key={plan.id}>
                                <TableCell>
                                  <div className='font-medium'>{plan.name}</div>
                                  <div className='font-mono text-xs text-muted-foreground'>
                                    {plan.code}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className='flex flex-wrap gap-1'>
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
                                <TableCell className='font-medium tabular-nums'>
                                  {formatFiatCents(
                                    plan.price_fiat_cents,
                                    plan.price_fiat_currency,
                                    registry
                                  )}
                                </TableCell>
                                <TableCell className='space-y-1'>
                                  <div>
                                    <Amount
                                      atoms={plan.allowance_atoms}
                                      currency={plan.currency}
                                      registry={registry}
                                    />
                                  </div>
                                  <StatusBadge
                                    domain='resetInterval'
                                    value={plan.reset_interval}
                                  />
                                </TableCell>
                                <TableCell className='font-mono text-xs'>
                                  {plan.stripe_price_id ? (
                                    <Badge
                                      variant='outline'
                                      className='font-mono text-xs'
                                    >
                                      {plan.stripe_price_id}
                                    </Badge>
                                  ) : (
                                    <span className='text-muted-foreground'>
                                      —
                                    </span>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <div className='flex items-center gap-2'>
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
                                    <StatusBadge
                                      domain='enabled'
                                      value={plan.enabled}
                                    />
                                  </div>
                                </TableCell>
                                <TableCell className='text-right'>
                                  <Button
                                    type='button'
                                    size='icon'
                                    variant='ghost'
                                    aria-label={`编辑套餐 ${plan.name}`}
                                    onClick={() => {
                                      setEditing(plan)
                                      setDialogOpen(true)
                                    }}
                                  >
                                    <Pencil className='size-4' />
                                  </Button>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )
                  }
                </QueryContent>
              </div>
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
