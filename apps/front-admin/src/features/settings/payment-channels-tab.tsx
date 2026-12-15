import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  systemSettingsApi,
  type AdminSystemSetting,
  type TestSystemSettingResult,
} from '@/api/system-settings'
import { describeError } from '@/lib/api-error'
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
import { IntegrationCard } from './integration-card'
import { SecretField, type SecretDraftValue } from './secret-field'

type Props = {
  settingsByKey: Map<string, AdminSystemSetting>
}

const STRIPE_METHOD_LABELS: Array<{
  key: string
  label: string
  desc: string
}> = [
  { key: 'card', label: '信用卡 / 借记卡', desc: 'Visa / Mastercard / Amex' },
  { key: 'wechat_pay', label: '微信支付', desc: 'WeChat Pay 扫码支付' },
  { key: 'alipay', label: '支付宝', desc: 'Alipay 跳转 / 扫码支付' },
  { key: 'google_pay', label: 'Google Pay', desc: 'Chrome / Android 钱包' },
  { key: 'apple_pay', label: 'Apple Pay', desc: 'Safari / iOS 钱包' },
  { key: 'paypal', label: 'PayPal', desc: 'PayPal 账户结算' },
]

function parseCsvList(raw: string, upper = false): string[] {
  return raw
    .split(',')
    .map((s) => (upper ? s.trim().toUpperCase() : s.trim().toLowerCase()))
    .filter(Boolean)
}

function StripeCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const readMethods = (cfg: Record<string, unknown>) => {
    const raw = (cfg.methods ?? {}) as Record<string, boolean>
    return {
      card: Boolean(raw.card ?? true),
      wechat_pay: Boolean(raw.wechat_pay ?? false),
      alipay: Boolean(raw.alipay ?? false),
      google_pay: Boolean(raw.google_pay ?? false),
      apple_pay: Boolean(raw.apple_pay ?? false),
      paypal: Boolean(raw.paypal ?? false),
    }
  }

  const [enabled, setEnabled] = useState(setting.enabled)
  const [mode, setMode] = useState<'test' | 'live'>(
    setting.config.mode === 'live' ? 'live' : 'test'
  )
  const [accountId, setAccountId] = useState(
    String(setting.config.account_id ?? '')
  )
  const [publishableKey, setPublishableKey] = useState(
    String(setting.config.publishable_key ?? '')
  )
  const [secretKey, setSecretKey] = useState<SecretDraftValue>(undefined)
  const [webhookSecret, setWebhookSecret] =
    useState<SecretDraftValue>(undefined)
  const [methods, setMethods] = useState(() => readMethods(setting.config))
  const [currenciesText, setCurrenciesText] = useState(
    Array.isArray(setting.config.currencies)
      ? setting.config.currencies.join(', ')
      : 'USD'
  )
  const [minMinor, setMinMinor] = useState(
    String(setting.config.min_amount_minor ?? 500)
  )
  const [maxMinor, setMaxMinor] = useState(
    String(setting.config.max_amount_minor ?? 1_000_000)
  )
  const [stepMinor, setStepMinor] = useState(
    String(setting.config.step_minor ?? 100)
  )
  const [feeMode, setFeeMode] = useState<'merchant_absorbs' | 'customer_pays'>(
    setting.config.fee_mode === 'customer_pays'
      ? 'customer_pays'
      : 'merchant_absorbs'
  )
  const [feeBps, setFeeBps] = useState(String(setting.config.fee_bps ?? 0))
  const [fixedFeeMinor, setFixedFeeMinor] = useState(
    String(setting.config.fixed_fee_minor ?? 0)
  )
  const [err, setErr] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TestSystemSettingResult | null>(
    null
  )

  const buildPayload = () => {
    const secrets: Record<string, string | null | undefined> = {}
    if (secretKey !== undefined) secrets.secret_key = secretKey
    if (webhookSecret !== undefined) secrets.webhook_secret = webhookSecret
    const currencies = parseCsvList(currenciesText, true)
    return {
      enabled,
      config: {
        mode,
        account_id: accountId.trim(),
        publishable_key: publishableKey.trim(),
        methods,
        currencies: currencies.length > 0 ? currencies : ['USD'],
        min_amount_minor: Number(minMinor) || 500,
        max_amount_minor: Number(maxMinor) || 1_000_000,
        step_minor: Number(stepMinor) || 100,
        fee_mode: feeMode,
        fee_bps: Number(feeBps) || 0,
        fixed_fee_minor: Number(fixedFeeMinor) || 0,
      },
      ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
    }
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('payment', 'stripe', {
        ...buildPayload(),
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      setSecretKey(undefined)
      setWebhookSecret(undefined)
      toast.success('Stripe 支付配置已保存')
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  const testMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.test('payment', 'stripe', buildPayload()),
    onSuccess: (res) => setTestResult(res.data),
    onError: (e) => setErr(describeError(e).message),
  })

  return (
    <IntegrationCard
      setting={setting}
      enabled={enabled}
      onEnabledChange={setEnabled}
      endpointLabel='Stripe Webhook 回调地址'
      endpointPath={
        setting.webhook_path ?? '/api/v1/integrations/payments/stripe/webhook'
      }
      saving={saveMutation.isPending}
      testing={testMutation.isPending}
      onSave={() => saveMutation.mutate()}
      onTest={() => testMutation.mutate()}
      testResult={testResult}
      errorMessage={err}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-mode'>运行模式</Label>
          <Select
            value={mode}
            onValueChange={(v) => setMode(v === 'live' ? 'live' : 'test')}
          >
            <SelectTrigger id='stripe-mode'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='test'>测试模式 (test / sk_test_)</SelectItem>
              <SelectItem value='live'>生产模式 (live / sk_live_)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1.5'>
          <Label htmlFor='stripe-account-id'>Account ID (可选)</Label>
          <Input
            id='stripe-account-id'
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            placeholder='acct_...'
            className='font-mono text-xs'
          />
        </div>

        <div className='space-y-1.5'>
          <Label htmlFor='stripe-pk'>Publishable Key</Label>
          <Input
            id='stripe-pk'
            value={publishableKey}
            onChange={(e) => setPublishableKey(e.target.value)}
            placeholder={mode === 'live' ? 'pk_live_...' : 'pk_test_...'}
            className='font-mono text-xs'
          />
        </div>

        <div className='space-y-1.5'>
          <Label htmlFor='stripe-currencies'>支持币种 (逗号分隔 ISO 3位)</Label>
          <Input
            id='stripe-currencies'
            value={currenciesText}
            onChange={(e) => setCurrenciesText(e.target.value)}
            placeholder='USD, CNY, EUR'
            className='font-mono text-xs'
          />
        </div>

        <SecretField
          id='stripe-sk'
          label='Secret Key'
          mask={setting.secrets.secret_key}
          value={secretKey}
          onChange={setSecretKey}
          placeholder={mode === 'live' ? 'sk_live_...' : 'sk_test_...'}
        />

        <SecretField
          id='stripe-whsec'
          label='Webhook Signing Secret'
          mask={setting.secrets.webhook_secret}
          value={webhookSecret}
          onChange={setWebhookSecret}
          placeholder='whsec_...'
        />
      </div>

      <div className='space-y-2'>
        <Label className='text-sm font-medium'>
          Stripe 子支付方式开关 (前台仅展示已开启项)
        </Label>
        <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
          {STRIPE_METHOD_LABELS.map((item) => (
            <label
              key={item.key}
              className='flex items-center justify-between rounded-md border p-3'
            >
              <div>
                <div className='text-sm font-medium'>{item.label}</div>
                <div className='text-xs text-muted-foreground'>{item.desc}</div>
              </div>
              <Switch
                checked={methods[item.key as keyof typeof methods]}
                onCheckedChange={(checked) =>
                  setMethods((prev) => ({ ...prev, [item.key]: checked }))
                }
              />
            </label>
          ))}
        </div>
      </div>

      <div className='grid gap-4 sm:grid-cols-3'>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-min'>最低金额 (分/minor)</Label>
          <Input
            id='stripe-min'
            type='number'
            min={100}
            value={minMinor}
            onChange={(e) => setMinMinor(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-max'>最高金额 (分/minor)</Label>
          <Input
            id='stripe-max'
            type='number'
            min={100}
            value={maxMinor}
            onChange={(e) => setMaxMinor(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-step'>金额步进 (分/minor)</Label>
          <Input
            id='stripe-step'
            type='number'
            min={1}
            value={stepMinor}
            onChange={(e) => setStepMinor(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-fee-mode'>手续费承担方式</Label>
          <Select
            value={feeMode}
            onValueChange={(v) =>
              setFeeMode(
                v === 'customer_pays' ? 'customer_pays' : 'merchant_absorbs'
              )
            }
          >
            <SelectTrigger id='stripe-fee-mode'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='merchant_absorbs'>商户承担</SelectItem>
              <SelectItem value='customer_pays'>
                客户承担 (附加手续费)
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-fee-bps'>比例费率 (bps, 290=2.9%)</Label>
          <Input
            id='stripe-fee-bps'
            type='number'
            min={0}
            max={2000}
            value={feeBps}
            onChange={(e) => setFeeBps(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='stripe-fixed-fee'>固定附加费 (分/minor)</Label>
          <Input
            id='stripe-fixed-fee'
            type='number'
            min={0}
            value={fixedFeeMinor}
            onChange={(e) => setFixedFeeMinor(e.target.value)}
          />
        </div>
      </div>
    </IntegrationCard>
  )
}

function NowPaymentsCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const [enabled, setEnabled] = useState(setting.enabled)
  const [sandbox, setSandbox] = useState(
    Boolean(setting.config.sandbox ?? false)
  )
  const [apiKey, setApiKey] = useState<SecretDraftValue>(undefined)
  const [ipnSecret, setIpnSecret] = useState<SecretDraftValue>(undefined)
  const [currenciesText, setCurrenciesText] = useState(
    Array.isArray(setting.config.currencies)
      ? setting.config.currencies.join(', ')
      : 'usdttrc20, usdterc20, usdcsol, usdcerc20'
  )
  const [minMinor, setMinMinor] = useState(
    String(setting.config.min_amount_minor ?? 1000)
  )
  const [maxMinor, setMaxMinor] = useState(
    String(setting.config.max_amount_minor ?? 5_000_000)
  )
  const [feeMode, setFeeMode] = useState<'merchant_absorbs' | 'customer_pays'>(
    setting.config.fee_mode === 'customer_pays'
      ? 'customer_pays'
      : 'merchant_absorbs'
  )
  const [creditBasis, setCreditBasis] = useState<
    'gross_order' | 'net_settlement'
  >(
    setting.config.credit_basis === 'net_settlement'
      ? 'net_settlement'
      : 'gross_order'
  )
  const [err, setErr] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TestSystemSettingResult | null>(
    null
  )

  const buildPayload = () => {
    const secrets: Record<string, string | null | undefined> = {}
    if (apiKey !== undefined) secrets.api_key = apiKey
    if (ipnSecret !== undefined) secrets.ipn_secret = ipnSecret
    const currencies = parseCsvList(currenciesText, false)
    return {
      enabled,
      config: {
        sandbox,
        currencies:
          currencies.length > 0
            ? currencies
            : ['usdttrc20', 'usdterc20', 'usdcsol'],
        min_amount_minor: Number(minMinor) || 1000,
        max_amount_minor: Number(maxMinor) || 5_000_000,
        fee_mode: feeMode,
        credit_basis: creditBasis,
      },
      ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
    }
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('payment', 'nowpayments', {
        ...buildPayload(),
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      setApiKey(undefined)
      setIpnSecret(undefined)
      toast.success('NOWPayments 加密支付配置已保存')
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  const testMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.test('payment', 'nowpayments', buildPayload()),
    onSuccess: (res) => setTestResult(res.data),
    onError: (e) => setErr(describeError(e).message),
  })

  return (
    <IntegrationCard
      setting={setting}
      enabled={enabled}
      onEnabledChange={setEnabled}
      endpointLabel='NOWPayments IPN 回调地址'
      endpointPath={
        setting.webhook_path ??
        '/api/v1/integrations/payments/nowpayments/webhook'
      }
      saving={saveMutation.isPending}
      testing={testMutation.isPending}
      onSave={() => saveMutation.mutate()}
      onTest={() => testMutation.mutate()}
      testResult={testResult}
      errorMessage={err}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        <SecretField
          id='np-api-key'
          label='API Key'
          mask={setting.secrets.api_key}
          value={apiKey}
          onChange={setApiKey}
        />
        <SecretField
          id='np-ipn-secret'
          label='IPN Secret'
          mask={setting.secrets.ipn_secret}
          value={ipnSecret}
          onChange={setIpnSecret}
        />
        <div className='space-y-1.5'>
          <Label htmlFor='np-currencies'>支持加密币种 (逗号分隔)</Label>
          <Input
            id='np-currencies'
            value={currenciesText}
            onChange={(e) => setCurrenciesText(e.target.value)}
            placeholder='usdttrc20, usdterc20, usdcsol, usdcerc20'
            className='font-mono text-xs'
          />
        </div>
        <div className='flex items-center justify-between rounded-md border p-3'>
          <div>
            <Label className='text-sm'>Sandbox 测试环境</Label>
            <p className='text-xs text-muted-foreground'>
              启用后请求 api-sandbox.nowpayments.io
            </p>
          </div>
          <Switch checked={sandbox} onCheckedChange={setSandbox} />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='np-min'>最低金额 (分/minor)</Label>
          <Input
            id='np-min'
            type='number'
            min={100}
            value={minMinor}
            onChange={(e) => setMinMinor(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='np-max'>最高金额 (分/minor)</Label>
          <Input
            id='np-max'
            type='number'
            min={100}
            value={maxMinor}
            onChange={(e) => setMaxMinor(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='np-fee-mode'>网络费承担方式</Label>
          <Select
            value={feeMode}
            onValueChange={(v) =>
              setFeeMode(
                v === 'customer_pays' ? 'customer_pays' : 'merchant_absorbs'
              )
            }
          >
            <SelectTrigger id='np-fee-mode'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='merchant_absorbs'>商户承担</SelectItem>
              <SelectItem value='customer_pays'>客户承担</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='np-credit-basis'>入账基准</Label>
          <Select
            value={creditBasis}
            onValueChange={(v) =>
              setCreditBasis(
                v === 'net_settlement' ? 'net_settlement' : 'gross_order'
              )
            }
          >
            <SelectTrigger id='np-credit-basis'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='gross_order'>按订单应付总额入账</SelectItem>
              <SelectItem value='net_settlement'>按实际到账净额入账</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </IntegrationCard>
  )
}

export function PaymentChannelsTab({ settingsByKey }: Props) {
  const stripe = settingsByKey.get('payment/stripe')
  const nowpayments = settingsByKey.get('payment/nowpayments')

  return (
    <div className='space-y-6'>
      {stripe && (
        <StripeCard key={`stripe-${stripe.version}`} setting={stripe} />
      )}
      {nowpayments && (
        <NowPaymentsCard
          key={`nowpayments-${nowpayments.version}`}
          setting={nowpayments}
        />
      )}
    </div>
  )
}
