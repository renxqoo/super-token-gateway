import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commerceApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { ConfirmAction } from '@gateway/console-ui/form'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { atomsShare, formatFiatCents } from '@gateway/console-ui/lib/money'
import {
  isWechatPayUri,
  safeExternalHttpUrl,
} from '@gateway/console-ui/lib/safe-url'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@gateway/console-ui/ui/card'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type SettlementCurrency } from '@gateway/kernel'
import { Ban, ExternalLink, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { type PaymentProvider } from '@/api/commerce'
import { describeError } from '@/lib/api-error'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

const fallbackProviders: PaymentProvider[] = [
  'stripe',
  'alipay',
  'wechat',
  'epay',
]

type SubscriptionsPanelProps = {
  orgId: string
  currency: SettlementCurrency
  isPersonal?: boolean
  canManageBilling: boolean
}

export function SubscriptionsPanel({
  orgId,
  currency,
  isPersonal = false,
  canManageBilling,
}: SubscriptionsPanelProps) {
  const scopeLabel = isPersonal ? '账户' : '组织'
  const queryClient = useQueryClient()
  const { byCode } = useCurrencies()
  const [provider, setProvider] = useState<PaymentProvider>('stripe')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [checkoutTarget, setCheckoutTarget] = useState<{
    url: string
    kind: 'http' | 'wechat'
  } | null>(null)

  const providersQuery = useQuery({
    queryKey: ['client-payment-providers'],
    queryFn: () => commerceApi.listPaymentProviders(),
  })
  const providersLoading = providersQuery.isPending
  const availableProviders = useMemo(() => {
    if (providersQuery.isPending) return []
    if (providersQuery.data) return providersQuery.data.enabled_providers
    return fallbackProviders
  }, [providersQuery.isPending, providersQuery.data])
  const activeProvider: PaymentProvider | null = useMemo(() => {
    if (availableProviders.length === 0) return null
    if (availableProviders.includes(provider)) return provider
    return availableProviders[0] ?? null
  }, [availableProviders, provider])

  const subQuery = useQuery({
    queryKey: ['client-subscription', orgId],
    queryFn: () => commerceApi.getSubscription(orgId),
  })
  const plansQuery = useQuery({
    queryKey: ['client-plans', currency],
    queryFn: () => commerceApi.listPlans({ currency }),
  })

  const checkoutMutation = useMutation({
    mutationFn: (planId: string) => {
      if (providersLoading || !activeProvider) {
        throw new Error('平台暂未配置可用的在线支付渠道')
      }
      const returnUrl = `${window.location.origin}/billing?tab=subscriptions`
      return commerceApi.createSubscriptionOrder(orgId, {
        plan_id: planId,
        provider: activeProvider,
        return_url: returnUrl,
        cancel_url: returnUrl,
      })
    },
    onSuccess: ({ data }) => {
      void queryClient.invalidateQueries({ queryKey: ['client-orders', orgId] })
      const safeUrl = safeExternalHttpUrl(data.checkout_url)
      if (safeUrl) {
        setCheckoutTarget({ url: safeUrl, kind: 'http' })
        toast.success('订阅支付单已创建')
        window.open(safeUrl, '_blank', 'noopener,noreferrer')
        return
      }
      if (isWechatPayUri(data.checkout_url)) {
        setCheckoutTarget({ url: data.checkout_url.trim(), kind: 'wechat' })
        toast.success('微信扫码支付链接已生成，请复制后在微信中支付')
        return
      }
      setCheckoutTarget(null)
      toast.error('支付链接协议不受支持，已阻止打开')
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <div className='space-y-6'>
      <SectionCard
        title='当前订阅'
        description='订阅额度会按套餐周期自动重置，推理扣费时优先消耗订阅额度。'
      >
        <QueryContent query={subQuery}>
          {({ subscription }) =>
            !subscription ? (
              <p className='text-sm text-muted-foreground'>
                当前{scopeLabel}暂无生效中的订阅套餐，可在下方选择匹配{' '}
                {currency} 币种的套餐开通。
              </p>
            ) : (
              <div className='space-y-4'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div>
                    <div className='text-base font-semibold'>
                      {subscription.plan_name}{' '}
                      <span className='font-mono text-xs text-muted-foreground'>
                        ({subscription.plan_code})
                      </span>
                    </div>
                  </div>
                  <div className='flex items-center gap-2'>
                    <StatusBadge
                      domain='subscriptionStatus'
                      value={subscription.status}
                    />
                    {canManageBilling &&
                      (subscription.status === 'ACTIVE' ||
                        subscription.status === 'PAST_DUE') && (
                        <Button
                          type='button'
                          size='sm'
                          variant='destructive'
                          onClick={() => setConfirmCancel(true)}
                        >
                          <Ban className='size-3.5' /> 取消订阅
                        </Button>
                      )}
                  </div>
                </div>
                <div className='space-y-1.5'>
                  <div className='flex items-center justify-between text-xs'>
                    <span className='text-muted-foreground'>
                      本周期剩余额度
                    </span>
                    <span className='font-mono font-medium'>
                      <Amount
                        atoms={subscription.remaining_atoms}
                        currency={subscription.currency}
                      />{' '}
                      /{' '}
                      <Amount
                        atoms={subscription.allowance_atoms}
                        currency={subscription.currency}
                      />
                    </span>
                  </div>
                  <div className='h-2 w-full overflow-hidden rounded-full bg-muted'>
                    <div
                      className='h-full bg-primary transition-all'
                      style={{
                        width: `${atomsShare(subscription.remaining_atoms, subscription.allowance_atoms)}%`,
                      }}
                    />
                  </div>
                </div>
                <DetailList
                  items={[
                    {
                      label: '账期开始',
                      value: formatDateTime(subscription.period_start),
                    },
                    {
                      label: '账期结束',
                      value: formatDateTime(subscription.period_end),
                    },
                    {
                      label: '下次额度重置',
                      value: formatDateTime(
                        subscription.next_allowance_reset_at
                      ),
                    },
                  ]}
                />
              </div>
            )
          }
        </QueryContent>
      </SectionCard>

      <SectionCard
        title={`可用订阅套餐（${currency}）`}
        description={`仅展示与当前${scopeLabel}结算币种一致的订阅计划。`}
        actions={
          canManageBilling && availableProviders.length > 0 ? (
            <div className='flex items-center gap-2'>
              <Label htmlFor='sub-provider' className='text-xs'>
                支付渠道
              </Label>
              <Select
                value={activeProvider ?? ''}
                onValueChange={(value) => setProvider(value as PaymentProvider)}
              >
                <SelectTrigger id='sub-provider' className='h-8 w-36 text-xs'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableProviders.map((item) => (
                    <SelectItem key={item} value={item}>
                      {statusLabel('paymentProvider', item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : undefined
        }
      >
        {providersQuery.isSuccess && availableProviders.length === 0 && (
          <Alert className='mb-4'>
            <AlertTitle>平台暂未配置在线支付渠道</AlertTitle>
            <AlertDescription>
              当前无法通过在线收银台开通新订阅，请联系平台管理员配置支付渠道。
            </AlertDescription>
          </Alert>
        )}
        {checkoutMutation.isError && (
          <div className='mb-4'>
            <ErrorAlert error={checkoutMutation.error} write />
          </div>
        )}
        {checkoutTarget && (
          <Alert className='mb-4' data-testid='subscription-checkout-alert'>
            <AlertTitle>
              {checkoutTarget.kind === 'wechat'
                ? '微信扫码支付链接已生成'
                : '订阅支付链接已生成'}
            </AlertTitle>
            <AlertDescription className='mt-2 flex flex-wrap items-center justify-between gap-2'>
              <CopyableText
                value={checkoutTarget.url}
                className='max-w-full font-mono text-xs break-all'
              />
              {checkoutTarget.kind === 'http' ? (
                <Button size='sm' asChild>
                  <a
                    href={checkoutTarget.url}
                    target='_blank'
                    rel='noopener noreferrer'
                  >
                    前往完成订阅 <ExternalLink className='size-3.5' />
                  </a>
                </Button>
              ) : (
                <span className='text-xs text-muted-foreground'>
                  请复制上方微信支付二维码链接，在微信客户端中完成订阅支付
                </span>
              )}
            </AlertDescription>
          </Alert>
        )}
        <QueryContent query={plansQuery}>
          {({ items }) => {
            const matching = items.filter((plan) => plan.currency === currency)
            if (matching.length === 0) {
              return (
                <p className='text-sm text-muted-foreground'>
                  当前暂无适用于 {currency} 的订阅套餐。
                </p>
              )
            }
            return (
              <div className='grid gap-4 md:grid-cols-2 xl:grid-cols-3'>
                {matching.map((plan) => {
                  const isCurrent =
                    subQuery.data?.subscription?.plan_id === plan.id &&
                    subQuery.data.subscription.status === 'ACTIVE'
                  return (
                    <Card key={plan.id} className='flex flex-col'>
                      <CardHeader>
                        <div className='flex items-start justify-between gap-2'>
                          <div>
                            <CardTitle className='text-base'>
                              {plan.name}
                            </CardTitle>
                            <CardDescription className='font-mono text-xs'>
                              {plan.code}
                            </CardDescription>
                          </div>
                          <Badge variant='outline'>
                            {statusLabel('billingCycle', plan.billing_cycle)}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className='flex-1 space-y-2'>
                        <div className='text-2xl font-bold'>
                          {formatFiatCents(
                            plan.price_fiat_cents,
                            plan.price_fiat_currency,
                            byCode
                          )}
                          <span className='ms-1 text-xs font-normal text-muted-foreground'>
                            / {plan.billing_cycle === 'YEARLY' ? '年' : '月'}
                          </span>
                        </div>
                        <div className='rounded-md bg-muted/40 p-2.5 text-xs'>
                          <div className='text-muted-foreground'>周期额度</div>
                          <div className='mt-0.5 font-mono text-sm font-semibold'>
                            <Amount
                              atoms={plan.allowance_atoms}
                              currency={plan.currency}
                            />
                          </div>
                          <div className='mt-1 text-muted-foreground'>
                            重置频率：
                            {statusLabel('resetInterval', plan.reset_interval)}
                          </div>
                        </div>
                      </CardContent>
                      <CardFooter className='border-t pt-3'>
                        <Button
                          className='w-full'
                          variant={isCurrent ? 'secondary' : 'default'}
                          disabled={
                            providersLoading ||
                            !canManageBilling ||
                            !activeProvider ||
                            isCurrent ||
                            checkoutMutation.isPending
                          }
                          onClick={() => checkoutMutation.mutate(plan.id)}
                        >
                          <Sparkles />
                          {providersLoading
                            ? '正在加载支付渠道…'
                            : isCurrent
                              ? '当前生效套餐'
                              : canManageBilling
                                ? '订阅此套餐'
                                : '仅管理员可订阅'}
                        </Button>
                      </CardFooter>
                    </Card>
                  )
                })}
              </div>
            )
          }}
        </QueryContent>
      </SectionCard>

      {confirmCancel && (
        <ConfirmAction
          title='取消当前订阅'
          description={`确认立即取消当前${scopeLabel}的生效订阅吗？取消后本周期剩余订阅额度将立即清零（不再续期），已有的现金余额与赠金不受影响。`}
          confirmText='确认取消订阅'
          destructive
          successText='订阅已取消，剩余周期额度已回收'
          refresh={[
            'client-subscription',
            'client-wallet',
            'client-transactions',
          ]}
          onConfirm={() =>
            commerceApi.cancelSubscription(orgId, {
              reason: 'client_self_cancel',
            })
          }
          onClose={() => setConfirmCancel(false)}
        />
      )}
    </div>
  )
}
