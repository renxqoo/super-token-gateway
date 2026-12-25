import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commerceApi } from '@/api'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import {
  currencySelectLabel,
  formatFiatCents,
  formatWithCurrencySymbol,
  parseFiatToCents,
  resolveCurrencyMetadata,
  type CurrencyRegistryEntry,
} from '@gateway/console-ui/lib/money'
import {
  isWechatPayUri,
  safeExternalHttpUrl,
} from '@gateway/console-ui/lib/safe-url'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Loader2, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import {
  type FiatCurrency,
  type PaymentProvider,
  type PaymentProviderCapability,
} from '@/api/commerce'
import { describeError } from '@/lib/api-error'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { type BillingTab } from './billing-page'
import {
  TopUpCheckoutAlert,
  type LatestCheckoutState,
} from './topup-checkout-alert'
import { TopUpOrdersSection } from './topup-orders-section'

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

function resolveSelectableFiats(
  provider: PaymentProvider | null,
  capabilities: readonly PaymentProviderCapability[] | undefined,
  fiatPaymentCurrencies: readonly CurrencyRegistryEntry[],
  byCode: Readonly<Record<string, CurrencyRegistryEntry>>
): CurrencyRegistryEntry[] {
  if (!provider || !capabilities) return [...fiatPaymentCurrencies]
  const cap = capabilities.find((item) => item.id === provider)
  if (!cap || cap.supported_fiat_currencies.length === 0) {
    return [...fiatPaymentCurrencies]
  }
  const supportedSet = new Set(
    cap.supported_fiat_currencies.map((code) => code.toUpperCase())
  )
  const filtered = fiatPaymentCurrencies.filter((item) =>
    supportedSet.has(item.code.toUpperCase())
  )
  if (filtered.length > 0) return filtered
  return cap.supported_fiat_currencies.map((code) =>
    resolveCurrencyMetadata(code, byCode)
  )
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
  const [latestCheckout, setLatestCheckout] =
    useState<LatestCheckoutState | null>(null)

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

  const selectableFiatCurrencies = useMemo(
    () =>
      resolveSelectableFiats(
        activeProvider,
        providersQuery.data?.providers,
        fiatPaymentCurrencies,
        byCode
      ),
    [activeProvider, providersQuery.data, fiatPaymentCurrencies, byCode]
  )

  const fiatCurrency = useMemo(() => {
    if (
      selectableFiatCurrencies.some(
        (item) => item.code === selectedFiatCurrency
      )
    ) {
      return selectedFiatCurrency
    }
    return (
      selectableFiatCurrencies[0]?.code ??
      fiatPaymentCurrencies[0]?.code ??
      'USD'
    )
  }, [selectableFiatCurrencies, selectedFiatCurrency, fiatPaymentCurrencies])

  const activeFiatMeta = resolveCurrencyMetadata(fiatCurrency, byCode)
  const presets = presetAmountsFor(fiatCurrency, activeFiatMeta.minor_digits)
  const parsedCents = parseFiatToCents(amountInput, activeFiatMeta.minor_digits)

  function handleProviderChange(nextProvider: PaymentProvider) {
    setProvider(nextProvider)
    const nextFiats = resolveSelectableFiats(
      nextProvider,
      providersQuery.data?.providers,
      fiatPaymentCurrencies,
      byCode
    )
    if (
      nextFiats.length > 0 &&
      !nextFiats.some((item) => item.code === selectedFiatCurrency)
    ) {
      const nextFiat = nextFiats[0]!
      setSelectedFiatCurrency(nextFiat.code)
      const nextPresets = presetAmountsFor(nextFiat.code, nextFiat.minor_digits)
      setAmountInput(nextPresets[1] ?? nextPresets[0] ?? '50')
    }
  }

  const topupMutation = useMutation({
    mutationFn: () => {
      if (providersLoading || !activeProvider) {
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
                  disabled={providersLoading}
                  onValueChange={(value) =>
                    handleProviderChange(value as PaymentProvider)
                  }
                >
                  <SelectTrigger id='topup-provider'>
                    <SelectValue
                      placeholder={
                        providersLoading ? '加载支付渠道中…' : '选择支付渠道'
                      }
                    />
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
                  disabled={
                    providersLoading || selectableFiatCurrencies.length === 0
                  }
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
                    {selectableFiatCurrencies.map((item) => (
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
                    {formatWithCurrencySymbol(preset, fiatCurrency, {
                      catalog: byCode,
                    })}
                  </Button>
                ))}
              </div>
              <Button
                disabled={
                  providersLoading ||
                  !activeProvider ||
                  parsedCents === null ||
                  topupMutation.isPending
                }
                onClick={() => topupMutation.mutate()}
              >
                {providersLoading ? (
                  <Loader2 className='animate-spin' />
                ) : (
                  <Wallet />
                )}
                {providersLoading
                  ? '正在加载支付渠道…'
                  : topupMutation.isPending
                    ? '正在创建支付单…'
                    : parsedCents !== null
                      ? `立即充值 ${formatFiatCents(parsedCents, fiatCurrency, byCode)}`
                      : '请输入有效金额'}
              </Button>
            </div>

            {topupMutation.isError && (
              <ErrorAlert error={topupMutation.error} write />
            )}

            {latestCheckout && <TopUpCheckoutAlert checkout={latestCheckout} />}
          </div>
        )}
      </SectionCard>

      <TopUpOrdersSection
        orgId={orgId}
        canManageBilling={canManageBilling}
        currencies={byCode}
      />
    </div>
  )
}
