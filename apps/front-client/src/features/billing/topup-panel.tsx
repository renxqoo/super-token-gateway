import { useMemo, useState } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { commerceApi } from '@/api'
import { ExternalLink, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import { type CreatedCursor } from '@/api/billing'
import {
  type FiatCurrency,
  type PaymentOrder,
  type PaymentOrderStatus,
  type PaymentProvider,
} from '@/api/commerce'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import {
  currencySelectLabel,
  formatFiatCents,
  formatFxRateSnapshot,
  parseFiatToCents,
  resolveCurrencyMetadata,
} from '@/lib/money'
import { isWechatPayUri, safeExternalHttpUrl } from '@/lib/safe-url'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { ErrorAlert } from '@/components/display/error-alert'
import { StatusBadge } from '@/components/display/status-badge'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { type BillingTab } from './billing-page'

const fallbackProviders: PaymentProvider[] = [
  'stripe',
  'alipay',
  'wechat',
  'epay',
]

function presetAmountsFor(
  currency: FiatCurrency,
  minorDigits: number
): string[] {
  if (currency === 'CNY') return ['50', '100', '500', '1000']
  if (minorDigits === 0) return ['1000', '5000', '10000', '50000']
  return ['10', '50', '100', '500']
}

type TopUpPanelProps = {
  orgId: string
  canManageBilling: boolean
  onSwitchTab?: (tab: BillingTab) => void
}

export function TopUpPanel({
  orgId,
  canManageBilling,
  onSwitchTab,
}: TopUpPanelProps) {
  const queryClient = useQueryClient()
  const { fiatPaymentCurrencies, byCode } = useCurrencies()
  const [provider, setProvider] = useState<PaymentProvider>('stripe')
  const [selectedFiatCurrency, setSelectedFiatCurrency] =
    useState<FiatCurrency>('USD')
  const [amountInput, setAmountInput] = useState('50')
  const [statusFilter, setStatusFilter] = useState<'ALL' | PaymentOrderStatus>(
    'ALL'
  )
  const [latestCheckout, setLatestCheckout] = useState<{
    order: PaymentOrder
    checkoutUrl: string
    kind: 'http' | 'wechat'
  } | null>(null)

  const providersQuery = useQuery({
    queryKey: ['client-payment-providers'],
    queryFn: () => commerceApi.listPaymentProviders(),
  })

  const availableProviders = useMemo(() => {
    if (!providersQuery.data) return fallbackProviders
    return providersQuery.data.enabled_providers
  }, [providersQuery.data])

  const activeProvider: PaymentProvider | null = useMemo(() => {
    if (availableProviders.length === 0) return null
    if (availableProviders.includes(provider)) return provider
    return availableProviders[0] ?? null
  }, [availableProviders, provider])

  const fiatCurrency = useMemo(() => {
    if (
      fiatPaymentCurrencies.some((item) => item.code === selectedFiatCurrency)
    ) {
      return selectedFiatCurrency
    }
    return fiatPaymentCurrencies[0]?.code ?? 'USD'
  }, [fiatPaymentCurrencies, selectedFiatCurrency])

  const activeFiatMeta = resolveCurrencyMetadata(fiatCurrency, byCode)
  const presets = presetAmountsFor(fiatCurrency, activeFiatMeta.minor_digits)
  const parsedCents = parseFiatToCents(amountInput, activeFiatMeta.minor_digits)
  const activeStatus = statusFilter !== 'ALL' ? statusFilter : undefined

  const ordersQuery = useInfiniteQuery({
    queryKey: ['client-orders', orgId, activeStatus],
    initialPageParam: null as CreatedCursor | null,
    queryFn: ({ pageParam }) =>
      commerceApi.listOrders(orgId, {
        limit: 30,
        ...(activeStatus ? { status: activeStatus } : {}),
        ...(pageParam ?? {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: canManageBilling,
  })

  const topupMutation = useMutation({
    mutationFn: () => {
      if (!activeProvider) {
        throw new Error('平台暂未配置可用的在线支付渠道')
      }
      if (parsedCents === null) {
        const digitsHint =
          activeFiatMeta.minor_digits === 0
            ? '整数金额'
            : `最多 ${activeFiatMeta.minor_digits} 位小数`
        throw new Error(`请输入有效的充值金额（${digitsHint}）`)
      }
      const returnUrl = `${window.location.origin}/billing?tab=topup`
      return commerceApi.createTopupOrder(orgId, {
        provider: activeProvider,
        fiat_currency: fiatCurrency,
        fiat_amount_cents: parsedCents,
        return_url: returnUrl,
        cancel_url: returnUrl,
      })
    },
    onSuccess: ({ data }) => {
      void queryClient.invalidateQueries({ queryKey: ['client-orders', orgId] })
      void queryClient.invalidateQueries({ queryKey: ['client-wallet', orgId] })
      const safeUrl = safeExternalHttpUrl(data.checkout_url)
      if (safeUrl) {
        setLatestCheckout({
          order: data.order,
          checkoutUrl: safeUrl,
          kind: 'http',
        })
        toast.success('充值订单已创建，请完成支付')
        window.open(safeUrl, '_blank', 'noopener,noreferrer')
        return
      }
      if (isWechatPayUri(data.checkout_url)) {
        setLatestCheckout({
          order: data.order,
          checkoutUrl: data.checkout_url.trim(),
          kind: 'wechat',
        })
        toast.success('微信扫码支付链接已生成，请复制后在微信中支付')
        return
      }
      setLatestCheckout(null)
      toast.error('支付链接协议不受支持，已阻止打开')
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const rows = useMemo(
    () => ordersQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [ordersQuery.data]
  )

  const orderCols = useMemo<ColumnDef<PaymentOrder>[]>(
    () => [
      {
        accessorKey: 'created_at',
        header: '创建时间',
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        accessorKey: 'kind',
        header: '类型',
        cell: ({ row }) => (
          <StatusBadge domain='orderKind' value={row.original.kind} />
        ),
      },
      {
        accessorKey: 'provider',
        header: '支付渠道',
        cell: ({ row }) => (
          <StatusBadge domain='paymentProvider' value={row.original.provider} />
        ),
      },
      {
        id: 'fiat_amount',
        header: '法币金额',
        cell: ({ row }) => (
          <span className='font-mono'>
            {formatFiatCents(
              row.original.fiat_amount_cents,
              row.original.fiat_currency,
              byCode
            )}
          </span>
        ),
      },
      {
        id: 'credit_atoms',
        header: '预计入账',
        cell: ({ row }) => {
          const fxLabel = formatFxRateSnapshot(
            row.original.fx_rate_snapshot,
            row.original.fiat_currency,
            row.original.credit_currency
          )
          return (
            <div className='space-y-0.5 text-xs'>
              <Amount
                atoms={row.original.credit_atoms}
                currency={row.original.credit_currency}
                className='font-mono'
              />
              {BigInt(row.original.bonus_atoms) > 0n && (
                <div className='text-emerald-600 dark:text-emerald-400'>
                  +{' '}
                  <Amount
                    atoms={row.original.bonus_atoms}
                    currency={row.original.credit_currency}
                    className='font-mono'
                  />{' '}
                  赠金
                </div>
              )}
              {fxLabel && (
                <div className='font-mono text-[11px] text-muted-foreground'>
                  汇率 {fxLabel}
                </div>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusBadge domain='orderStatus' value={row.original.status} />
        ),
      },
      {
        id: 'checkout',
        header: '操作',
        cell: ({ row }) => {
          if (row.original.status === 'PENDING') {
            const safeUrl = safeExternalHttpUrl(row.original.checkout_url)
            if (safeUrl) {
              return (
                <Button size='sm' variant='outline' asChild>
                  <a href={safeUrl} target='_blank' rel='noopener noreferrer'>
                    去支付 <ExternalLink className='size-3.5' />
                  </a>
                </Button>
              )
            }
            if (
              row.original.checkout_url &&
              isWechatPayUri(row.original.checkout_url)
            ) {
              return (
                <CopyableText
                  value={row.original.checkout_url.trim()}
                  className='max-w-44 font-mono text-xs'
                />
              )
            }
          }
          return (
            <span className='text-xs text-muted-foreground'>
              {row.original.paid_at
                ? formatDateTime(row.original.paid_at)
                : '—'}
            </span>
          )
        },
      },
    ],
    [byCode]
  )

  const latestFxLabel = latestCheckout?.order
    ? formatFxRateSnapshot(
        latestCheckout.order.fx_rate_snapshot,
        latestCheckout.order.fiat_currency,
        latestCheckout.order.credit_currency
      )
    : null

  return (
    <div className='space-y-6'>
      <SectionCard
        title='余额充值'
        description='选择支付渠道与法币金额创建充值订单，支持跨币种实时汇率冻结折算，支付成功后自动入账现金余额并在欠款冻结时自动解冻。'
      >
        {!canManageBilling ? (
          <Alert>
            <AlertTitle>仅组织所有者或管理员可发起充值</AlertTitle>
            <AlertDescription>
              你当前是组织普通成员，可查看历史支付订单，如需充值请联系组织管理员。
            </AlertDescription>
          </Alert>
        ) : providersQuery.isSuccess && availableProviders.length === 0 ? (
          <Alert data-testid='no-payment-providers-alert'>
            <AlertTitle>平台暂未配置在线支付通道</AlertTitle>
            <AlertDescription className='mt-1.5 flex flex-wrap items-center justify-between gap-3'>
              <span>
                当前环境未启用
                Stripe、支付宝、微信支付或易支付渠道。请通过「兑换码」充值或联系平台管理员为您人工入账。
              </span>
              {onSwitchTab && (
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  onClick={() => onSwitchTab('redeem')}
                >
                  前往兑换码充值
                </Button>
              )}
            </AlertDescription>
          </Alert>
        ) : (
          <div className='space-y-4'>
            <div className='grid gap-4 md:grid-cols-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='topup-provider'>支付渠道</Label>
                <Select
                  value={activeProvider ?? ''}
                  onValueChange={(value) =>
                    setProvider(value as PaymentProvider)
                  }
                >
                  <SelectTrigger id='topup-provider'>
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
              <div className='grid gap-1.5'>
                <Label htmlFor='topup-fiat'>支付法币</Label>
                <Select
                  value={fiatCurrency}
                  onValueChange={(value) => {
                    const nextMeta = resolveCurrencyMetadata(value, byCode)
                    setSelectedFiatCurrency(value)
                    const nextPresets = presetAmountsFor(
                      value,
                      nextMeta.minor_digits
                    )
                    setAmountInput(nextPresets[1] ?? nextPresets[0] ?? '50')
                  }}
                >
                  <SelectTrigger id='topup-fiat'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {fiatPaymentCurrencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {currencySelectLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='topup-amount'>充值金额（{fiatCurrency}）</Label>
                <Input
                  id='topup-amount'
                  value={amountInput}
                  onChange={(event) => setAmountInput(event.target.value)}
                  placeholder={
                    activeFiatMeta.minor_digits === 0 ? '5000' : '50.00'
                  }
                />
              </div>
            </div>

            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div className='flex flex-wrap gap-2'>
                {presets.map((preset) => (
                  <Button
                    key={preset}
                    type='button'
                    size='sm'
                    variant={amountInput === preset ? 'secondary' : 'outline'}
                    onClick={() => setAmountInput(preset)}
                  >
                    {activeFiatMeta.symbol}
                    {preset}
                  </Button>
                ))}
              </div>
              <Button
                disabled={
                  !activeProvider ||
                  parsedCents === null ||
                  topupMutation.isPending
                }
                onClick={() => topupMutation.mutate()}
              >
                <Wallet />
                {topupMutation.isPending
                  ? '正在创建支付单…'
                  : parsedCents !== null
                    ? `立即充值 ${formatFiatCents(parsedCents, fiatCurrency, byCode)}`
                    : '请输入有效金额'}
              </Button>
            </div>

            {topupMutation.isError && (
              <ErrorAlert error={topupMutation.error} write />
            )}

            {latestCheckout && (
              <Alert data-testid='topup-checkout-alert'>
                <AlertTitle>
                  {latestCheckout.kind === 'wechat'
                    ? '微信扫码支付链接已就绪'
                    : '支付收银台已就绪'}
                </AlertTitle>
                <AlertDescription className='mt-2 space-y-2'>
                  {(latestFxLabel ||
                    (latestCheckout.order.fiat_currency &&
                      latestCheckout.order.credit_currency &&
                      latestCheckout.order.fiat_currency !==
                        latestCheckout.order.credit_currency)) && (
                    <div
                      className='flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs'
                      data-testid='topup-fx-summary'
                    >
                      <Badge
                        variant='secondary'
                        className='font-mono text-[11px]'
                      >
                        跨币种折算
                      </Badge>
                      {latestCheckout.order.credit_atoms &&
                        latestCheckout.order.credit_currency && (
                          <span>
                            预计入账{' '}
                            <strong className='font-mono'>
                              <Amount
                                atoms={latestCheckout.order.credit_atoms}
                                currency={latestCheckout.order.credit_currency}
                              />
                            </strong>
                          </span>
                        )}
                      {latestFxLabel && (
                        <span className='font-mono text-muted-foreground'>
                          锁定汇率：{latestFxLabel}
                        </span>
                      )}
                    </div>
                  )}
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <CopyableText
                      value={latestCheckout.checkoutUrl}
                      className='max-w-full font-mono text-xs break-all'
                    />
                    {latestCheckout.kind === 'http' ? (
                      <Button size='sm' asChild>
                        <a
                          href={latestCheckout.checkoutUrl}
                          target='_blank'
                          rel='noopener noreferrer'
                        >
                          前往支付收银台 <ExternalLink className='size-3.5' />
                        </a>
                      </Button>
                    ) : (
                      <span className='text-xs text-muted-foreground'>
                        请复制上方微信支付二维码链接，在微信客户端中完成支付
                      </span>
                    )}
                  </div>
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}
      </SectionCard>

      <SectionCard
        title='支付订单历史'
        actions={
          <Select
            value={statusFilter}
            onValueChange={(value) =>
              setStatusFilter(value as 'ALL' | PaymentOrderStatus)
            }
          >
            <SelectTrigger className='w-36' aria-label='按订单状态筛选'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部状态</SelectItem>
              <SelectItem value='PENDING'>待支付</SelectItem>
              <SelectItem value='PAID'>已支付</SelectItem>
              <SelectItem value='PARTIALLY_REFUNDED'>部分退款</SelectItem>
              <SelectItem value='REFUNDED'>已退款</SelectItem>
              <SelectItem value='CHARGEBACK'>已拒付</SelectItem>
              <SelectItem value='FAILED'>支付失败</SelectItem>
              <SelectItem value='EXPIRED'>已过期</SelectItem>
            </SelectContent>
          </Select>
        }
      >
        <div className='space-y-3'>
          <DataGrid
            rows={rows}
            columns={orderCols}
            getRowId={(row) => row.id}
            loading={ordersQuery.isPending}
            emptyText='暂无支付订单记录。'
          />
          {ordersQuery.hasNextPage && (
            <div className='flex justify-center'>
              <Button
                variant='outline'
                disabled={ordersQuery.isFetchingNextPage}
                onClick={() => void ordersQuery.fetchNextPage()}
              >
                {ordersQuery.isFetchingNextPage ? '加载中…' : '加载更多订单'}
              </Button>
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  )
}
