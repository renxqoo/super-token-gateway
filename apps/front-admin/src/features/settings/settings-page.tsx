import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Save } from 'lucide-react'
import { toast } from 'sonner'
import {
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  decimalToAtoms,
  formatBpsPercent,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
  resolveSettlementCurrency,
  type CurrencyRegistry,
} from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

function readAtomsSetting(
  raw: unknown,
  currency: SettlementCurrency,
  registry: CurrencyRegistry,
  fallback = '0'
): string {
  if (typeof raw === 'string' && /^-?[0-9]+$/.test(raw)) {
    return atomsToDecimal(raw, currency, { registry })
  }
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    return atomsToDecimal(String(raw), currency, { registry })
  }
  return fallback
}

function readBonusMap(
  raw: unknown,
  codes: readonly string[],
  registry: CurrencyRegistry
): Record<string, string> {
  const source =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const result: Record<string, string> = {}
  for (const code of codes) {
    result[code] = readAtomsSetting(source[code], code, registry, '0')
  }
  return result
}

function SettingsForm({ settings }: { settings: PlatformSettingsMap }) {
  const queryClient = useQueryClient()
  const { currencies, settlementCurrencies, registry } = useCurrencies()

  const extraSettlementCurrencies = useMemo(
    () =>
      settlementCurrencies.filter(
        (item) =>
          item.code !== 'USD' &&
          item.code !== 'CNY' &&
          item.code !== 'POINTS'
      ),
    [settlementCurrencies]
  )

  const [defaultCurrency, setDefaultCurrency] = useState<SettlementCurrency>(
    resolveSettlementCurrency(
      typeof settings.default_settlement_currency === 'string'
        ? settings.default_settlement_currency
        : 'USD'
    )
  )
  const [reportingBaseCurrency, setReportingBaseCurrency] = useState<string>(
    resolveSettlementCurrency(
      typeof settings.reporting_base_currency === 'string'
        ? settings.reporting_base_currency
        : 'USD'
    )
  )
  const [pointsPerUsd, setPointsPerUsd] = useState(
    String(settings.points_per_usd ?? 1000)
  )
  const [cnyPerUsdBps, setCnyPerUsdBps] = useState(
    String(settings.cny_per_usd_bps ?? 72_500)
  )
  const [signupBonusUsd, setSignupBonusUsd] = useState(() =>
    readAtomsSetting(settings.signup_bonus_usd_atoms, 'USD', registry, '0')
  )
  const [signupBonusCny, setSignupBonusCny] = useState(() =>
    readAtomsSetting(settings.signup_bonus_cny_atoms, 'CNY', registry, '0')
  )
  const [signupBonusPoints, setSignupBonusPoints] = useState(() =>
    readAtomsSetting(
      settings.signup_bonus_points_atoms,
      'POINTS',
      registry,
      '0'
    )
  )
  const [extraBonuses, setExtraBonuses] = useState<Record<string, string>>(() =>
    readBonusMap(
      settings.signup_bonus_by_currency,
      extraSettlementCurrencies.map((c) => c.code),
      registry
    )
  )
  const [referralRateBps, setReferralRateBps] = useState(
    String(settings.referral_rate_bps ?? 0)
  )
  const [minBalUsd, setMinBalUsd] = useState(() =>
    readAtomsSetting(
      settings.global_min_balance_usd_atoms,
      'USD',
      registry,
      '0'
    )
  )
  const [minBalCny, setMinBalCny] = useState(() =>
    readAtomsSetting(
      settings.global_min_balance_cny_atoms,
      'CNY',
      registry,
      '0'
    )
  )
  const [minBalPoints, setMinBalPoints] = useState(() =>
    readAtomsSetting(
      settings.global_min_balance_points_atoms,
      'POINTS',
      registry,
      '0'
    )
  )

  const [defaultMinBalance, setDefaultMinBalance] = useState(() =>
    readAtomsSetting(
      settings.default_min_balance_atoms,
      resolveSettlementCurrency(
        typeof settings.default_settlement_currency === 'string'
          ? settings.default_settlement_currency
          : 'USD'
      ),
      registry,
      '0'
    )
  )
  const [reservationOutputCap, setReservationOutputCap] = useState(
    String(settings.reservation_output_cap_tokens ?? 16_384)
  )

  const [errorBurstThreshold, setErrorBurstThreshold] = useState(
    String(settings.usage_monitor_error_burst_threshold ?? 50)
  )
  const [spendSpikeMultiplier, setSpendSpikeMultiplier] = useState(
    String(settings.usage_monitor_spend_spike_multiplier ?? 5)
  )
  const [highRejectRateBps, setHighRejectRateBps] = useState(
    String(settings.usage_monitor_high_reject_rate_bps ?? 3000)
  )
  const [highRejectMinRequests, setHighRejectMinRequests] = useState(
    String(settings.usage_monitor_high_reject_min_requests ?? 20)
  )

  const [smtpEnabled, setSmtpEnabled] = useState(Boolean(settings.smtp_enabled))
  const [smtpHost, setSmtpHost] = useState(
    typeof settings.smtp_host === 'string' ? settings.smtp_host : ''
  )
  const [smtpPort, setSmtpPort] = useState(
    typeof settings.smtp_port === 'number' ? String(settings.smtp_port) : '587'
  )
  const [smtpUser, setSmtpUser] = useState(
    typeof settings.smtp_user === 'string' ? settings.smtp_user : ''
  )
  const [smtpPass, setSmtpPass] = useState('')
  const [clearSmtpPass, setClearSmtpPass] = useState(false)
  const [smtpFrom, setSmtpFrom] = useState(
    typeof settings.smtp_from === 'string' ? settings.smtp_from : ''
  )
  const [smtpSecure, setSmtpSecure] = useState(Boolean(settings.smtp_secure))
  const [error, setError] = useState<string | null>(null)

  const smtpPassConfigured = Boolean(settings.smtp_pass_configured)

  const mutation = useMutation({
    mutationFn: () => {
      const pts = Number(pointsPerUsd)
      const cnyBps = Number(cnyPerUsdBps)
      const refBps = Number(referralRateBps)
      const resCap = Number(reservationOutputCap)
      const errBurst = Number(errorBurstThreshold)
      const spikeMult = Number(spendSpikeMultiplier)
      const rejectBps = Number(highRejectRateBps)
      const rejectMin = Number(highRejectMinRequests)

      if (!Number.isInteger(pts) || pts < 1 || pts > 1_000_000_000) {
        throw new Error('points_per_usd 必须为 1–1,000,000,000 整数')
      }
      if (!Number.isInteger(cnyBps) || cnyBps < 1_000 || cnyBps > 1_000_000) {
        throw new Error('cny_per_usd_bps 必须为 1,000–1,000,000 整数')
      }
      if (!Number.isInteger(refBps) || refBps < 0 || refBps > 10_000) {
        throw new Error('referral_rate_bps 必须为 0–10,000 整数')
      }
      if (!Number.isInteger(resCap) || resCap < 64 || resCap > 1_000_000) {
        throw new Error('预扣输出 Token 上限必须为 64–1,000,000 整数')
      }
      if (!Number.isInteger(errBurst) || errBurst < 1 || errBurst > 1_000_000) {
        throw new Error('高频报错阈值必须为 1–1,000,000 整数')
      }
      if (!Number.isFinite(spikeMult) || spikeMult < 1 || spikeMult > 1_000) {
        throw new Error('费用突增倍率必须为 1–1,000 数值')
      }
      if (!Number.isInteger(rejectBps) || rejectBps < 100 || rejectBps > 10_000) {
        throw new Error('高拒绝率阈值 bps 必须为 100–10,000 整数')
      }
      if (!Number.isInteger(rejectMin) || rejectMin < 1 || rejectMin > 1_000_000) {
        throw new Error('高拒绝率最小采样请求数必须为 1–1,000,000 整数')
      }

      let parsedSmtpPort: number | null = null
      if (smtpPort.trim()) {
        const portNum = Number(smtpPort.trim())
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) {
          throw new Error('SMTP 端口必须为 1–65535 整数')
        }
        parsedSmtpPort = portNum
      }

      if (
        !isValidCurrencyAmount(signupBonusUsd, 'USD', {
          allowZero: true,
          registry,
        })
      ) {
        throw new Error('注册赠金（USD）格式无效')
      }
      if (
        !isValidCurrencyAmount(signupBonusCny, 'CNY', {
          allowZero: true,
          registry,
        })
      ) {
        throw new Error('注册赠金（CNY）格式无效')
      }
      if (
        !isValidCurrencyAmount(signupBonusPoints, 'POINTS', {
          allowZero: true,
          registry,
        })
      ) {
        throw new Error('注册赠金（POINTS）格式无效')
      }
      if (
        !isValidCurrencyAmount(minBalUsd, 'USD', { allowZero: true, registry })
      ) {
        throw new Error('全局最低余额（USD）格式无效')
      }
      if (
        !isValidCurrencyAmount(minBalCny, 'CNY', { allowZero: true, registry })
      ) {
        throw new Error('全局最低余额（CNY）格式无效')
      }
      if (
        !isValidCurrencyAmount(minBalPoints, 'POINTS', {
          allowZero: true,
          registry,
        })
      ) {
        throw new Error('全局最低余额（POINTS）格式无效')
      }
      if (
        !isValidCurrencyAmount(defaultMinBalance, defaultCurrency, {
          allowZero: true,
          registry,
        })
      ) {
        throw new Error(`新组织默认最低余额（${defaultCurrency}）格式无效`)
      }

      const bonusByCurrency: Record<string, string> = {
        USD: decimalToAtoms(signupBonusUsd, 'USD', {
          allowZero: true,
          registry,
        }),
        CNY: decimalToAtoms(signupBonusCny, 'CNY', {
          allowZero: true,
          registry,
        }),
        POINTS: decimalToAtoms(signupBonusPoints, 'POINTS', {
          allowZero: true,
          registry,
        }),
      }
      for (const cur of extraSettlementCurrencies) {
        const rawVal = extraBonuses[cur.code] ?? '0'
        if (
          !isValidCurrencyAmount(rawVal, cur.code, {
            allowZero: true,
            registry,
          })
        ) {
          throw new Error(`注册赠金（${cur.code}）格式无效`)
        }
        bonusByCurrency[cur.code] = decimalToAtoms(rawVal, cur.code, {
          allowZero: true,
          registry,
        })
      }

      const payload: UpdatePlatformSettingsInput = {
        default_settlement_currency: defaultCurrency,
        reporting_base_currency: reportingBaseCurrency,
        points_per_usd: pts,
        cny_per_usd_bps: cnyBps,
        signup_bonus_usd_atoms: bonusByCurrency.USD,
        signup_bonus_cny_atoms: bonusByCurrency.CNY,
        signup_bonus_points_atoms: bonusByCurrency.POINTS,
        signup_bonus_by_currency: bonusByCurrency,
        referral_rate_bps: refBps,
        global_min_balance_usd_atoms: decimalToAtoms(minBalUsd, 'USD', {
          allowZero: true,
          registry,
        }),
        global_min_balance_cny_atoms: decimalToAtoms(minBalCny, 'CNY', {
          allowZero: true,
          registry,
        }),
        global_min_balance_points_atoms: decimalToAtoms(
          minBalPoints,
          'POINTS',
          { allowZero: true, registry }
        ),
        default_min_balance_atoms: decimalToAtoms(
          defaultMinBalance,
          defaultCurrency,
          { allowZero: true, registry }
        ),
        reservation_output_cap_tokens: resCap,
        usage_monitor_error_burst_threshold: errBurst,
        usage_monitor_spend_spike_multiplier: spikeMult,
        usage_monitor_high_reject_rate_bps: rejectBps,
        usage_monitor_high_reject_min_requests: rejectMin,
        smtp_enabled: smtpEnabled,
        smtp_host: smtpHost.trim() ? smtpHost.trim() : null,
        smtp_port: parsedSmtpPort,
        smtp_user: smtpUser.trim() ? smtpUser.trim() : null,
        smtp_from: smtpFrom.trim() ? smtpFrom.trim() : null,
        smtp_secure: smtpSecure,
      }

      if (clearSmtpPass) {
        payload.smtp_pass = null
      } else if (smtpPass.length > 0) {
        payload.smtp_pass = smtpPass
      }

      return opsApi.updateSettings(payload)
    },
    onSuccess: () => {
      toast.success('平台全局设置已保存并刷新网关配置纪元')
      setSmtpPass('')
      setClearSmtpPass(false)
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-settings'] })
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
        mutation.mutate()
      }}
      className='space-y-6'
    >
      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue='general' className='space-y-4'>
        <TabsList className='flex-wrap'>
          <TabsTrigger value='general'>多币种与注册赠金</TabsTrigger>
          <TabsTrigger value='risk'>风控与预扣策略</TabsTrigger>
          <TabsTrigger value='monitor'>异常用量监控阈值</TabsTrigger>
          <TabsTrigger value='smtp'>SMTP 邮件配置</TabsTrigger>
        </TabsList>

        <TabsContent value='general' className='space-y-6'>
          <SectionCard
            title='多币种与报表基准'
            description='配置新用户默认结算币种、经营概览统一报表基准币种及兜底换算锚定（精确版本化汇率请在「币种与汇率」管理）。'
          >
            <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-cur'>默认结算币种</Label>
                <Select
                  value={defaultCurrency}
                  onValueChange={(value) => setDefaultCurrency(value)}
                >
                  <SelectTrigger id='st-cur'>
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
                <Label htmlFor='st-reporting'>报表基准币种</Label>
                <Select
                  value={reportingBaseCurrency}
                  onValueChange={setReportingBaseCurrency}
                >
                  <SelectTrigger id='st-reporting'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {currencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-pts'>
                  每 1 USD 对应积分数（points_per_usd）
                </Label>
                <Input
                  id='st-pts'
                  type='number'
                  value={pointsPerUsd}
                  onChange={(event) => setPointsPerUsd(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-cny'>
                  CNY/USD 兜底汇率 bps（当前{' '}
                  {Number.isFinite(Number(cnyPerUsdBps))
                    ? (Number(cnyPerUsdBps) / 10_000).toFixed(4)
                    : '—'}
                  ）
                </Label>
                <Input
                  id='st-cny'
                  type='number'
                  value={cnyPerUsdBps}
                  onChange={(event) => setCnyPerUsdBps(event.target.value)}
                />
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title='多币种注册赠金与返佣'
            description='按组织结算币种配置注册自动赠金、推广返佣比例以及全局最低余额风控阈值。'
          >
            <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-bonus-cny'>新注册赠金（CNY ¥）</Label>
                <Input
                  id='st-bonus-cny'
                  value={signupBonusCny}
                  onChange={(event) => setSignupBonusCny(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-bonus-usd'>新注册赠金（USD $）</Label>
                <Input
                  id='st-bonus-usd'
                  value={signupBonusUsd}
                  onChange={(event) => setSignupBonusUsd(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-bonus-pts'>新注册赠金（POINTS pts）</Label>
                <Input
                  id='st-bonus-pts'
                  value={signupBonusPoints}
                  onChange={(event) => setSignupBonusPoints(event.target.value)}
                />
              </div>
              {extraSettlementCurrencies.map((cur) => (
                <div key={cur.code} className='grid gap-1.5'>
                  <Label htmlFor={`st-bonus-${cur.code}`}>
                    新注册赠金（{cur.code} {cur.symbol}）
                  </Label>
                  <Input
                    id={`st-bonus-${cur.code}`}
                    value={extraBonuses[cur.code] ?? '0'}
                    onChange={(event) =>
                      setExtraBonuses((prev) => ({
                        ...prev,
                        [cur.code]: event.target.value,
                      }))
                    }
                  />
                </div>
              ))}
              <div className='grid gap-1.5'>
                <Label htmlFor='st-ref-bps'>
                  推广返佣比例 bps（当前{' '}
                  {Number.isFinite(Number(referralRateBps))
                    ? formatBpsPercent(Number(referralRateBps))
                    : '—'}
                  ）
                </Label>
                <Input
                  id='st-ref-bps'
                  type='number'
                  value={referralRateBps}
                  onChange={(event) => setReferralRateBps(event.target.value)}
                />
              </div>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value='risk'>
          <SectionCard
            title='风控与预扣策略'
            description='配置各币种全局最低余额阈值、新组织默认最低余额及单次推理最大预扣输出 Token 封顶。'
          >
            <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-min-cny'>全局最低余额（CNY ¥）</Label>
                <Input
                  id='st-min-cny'
                  value={minBalCny}
                  onChange={(event) => setMinBalCny(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-min-usd'>全局最低余额（USD $）</Label>
                <Input
                  id='st-min-usd'
                  value={minBalUsd}
                  onChange={(event) => setMinBalUsd(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-min-pts'>全局最低余额（POINTS pts）</Label>
                <Input
                  id='st-min-pts'
                  value={minBalPoints}
                  onChange={(event) => setMinBalPoints(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-default-min'>
                  新组织默认最低余额（{defaultCurrency}）
                </Label>
                <Input
                  id='st-default-min'
                  value={defaultMinBalance}
                  onChange={(event) => setDefaultMinBalance(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-res-cap'>
                  预扣输出 Token 上限（reservation_output_cap_tokens）
                </Label>
                <Input
                  id='st-res-cap'
                  type='number'
                  value={reservationOutputCap}
                  onChange={(event) =>
                    setReservationOutputCap(event.target.value)
                  }
                />
              </div>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value='monitor'>
          <SectionCard
            title='异常用量监控阈值'
            description='配置 Worker 滑动窗口巡检的费用突增倍率、高频报错次数与高拒绝率触发阈值。'
          >
            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-um-err'>
                  高频报错阈值（usage_monitor_error_burst_threshold）
                </Label>
                <Input
                  id='st-um-err'
                  type='number'
                  value={errorBurstThreshold}
                  onChange={(event) =>
                    setErrorBurstThreshold(event.target.value)
                  }
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-um-spike'>
                  费用突增倍率（usage_monitor_spend_spike_multiplier）
                </Label>
                <Input
                  id='st-um-spike'
                  type='number'
                  step='0.1'
                  value={spendSpikeMultiplier}
                  onChange={(event) =>
                    setSpendSpikeMultiplier(event.target.value)
                  }
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-um-reject-bps'>
                  高拒绝率阈值 bps（当前{' '}
                  {Number.isFinite(Number(highRejectRateBps))
                    ? formatBpsPercent(Number(highRejectRateBps))
                    : '—'}
                  ）
                </Label>
                <Input
                  id='st-um-reject-bps'
                  type='number'
                  value={highRejectRateBps}
                  onChange={(event) => setHighRejectRateBps(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-um-reject-min'>
                  高拒绝率最小采样请求数（usage_monitor_high_reject_min_requests）
                </Label>
                <Input
                  id='st-um-reject-min'
                  type='number'
                  value={highRejectMinRequests}
                  onChange={(event) =>
                    setHighRejectMinRequests(event.target.value)
                  }
                />
              </div>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value='smtp'>
          <SectionCard
            title='SMTP 邮件配置'
            description='配置客户告警邮件与通知投递所用的 SMTP 服务器凭据；密码采用信封加密存储，留空表示保持原密码不变。'
            actions={
              smtpPassConfigured ? (
                <Badge variant='secondary'>已配置 SMTP 密码</Badge>
              ) : (
                <Badge variant='outline'>未配置 SMTP 密码</Badge>
              )
            }
          >
            <div className='space-y-4'>
              <div className='grid gap-4 sm:grid-cols-2'>
                <div className='flex items-center justify-between rounded-md border px-3 py-2'>
                  <Label htmlFor='st-smtp-enabled'>启用 SMTP 邮件投递</Label>
                  <Switch
                    id='st-smtp-enabled'
                    checked={smtpEnabled}
                    onCheckedChange={setSmtpEnabled}
                  />
                </div>
                <div className='flex items-center justify-between rounded-md border px-3 py-2'>
                  <Label htmlFor='st-smtp-secure'>启用 TLS / SSL（smtp_secure）</Label>
                  <Switch
                    id='st-smtp-secure'
                    checked={smtpSecure}
                    onCheckedChange={setSmtpSecure}
                  />
                </div>
              </div>
              <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='st-smtp-host'>SMTP 主机（smtp_host）</Label>
                  <Input
                    id='st-smtp-host'
                    value={smtpHost}
                    onChange={(event) => setSmtpHost(event.target.value)}
                    placeholder='smtp.example.com'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='st-smtp-port'>SMTP 端口（smtp_port）</Label>
                  <Input
                    id='st-smtp-port'
                    type='number'
                    value={smtpPort}
                    onChange={(event) => setSmtpPort(event.target.value)}
                    placeholder='587'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='st-smtp-from'>发件人地址（smtp_from）</Label>
                  <Input
                    id='st-smtp-from'
                    value={smtpFrom}
                    onChange={(event) => setSmtpFrom(event.target.value)}
                    placeholder='alerts@example.com'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='st-smtp-user'>SMTP 用户名（smtp_user）</Label>
                  <Input
                    id='st-smtp-user'
                    value={smtpUser}
                    onChange={(event) => setSmtpUser(event.target.value)}
                  />
                </div>
                <div className='grid gap-1.5 sm:col-span-2'>
                  <Label htmlFor='st-smtp-pass'>
                    SMTP 密码（smtp_pass，留空保持不变）
                  </Label>
                  <Input
                    id='st-smtp-pass'
                    type='password'
                    value={smtpPass}
                    disabled={clearSmtpPass}
                    onChange={(event) => setSmtpPass(event.target.value)}
                    placeholder={
                      smtpPassConfigured ? '已加密保存，如需替换请输入新密码' : '输入 SMTP 密码'
                    }
                  />
                </div>
              </div>
              {smtpPassConfigured && (
                <div className='flex items-center justify-between rounded-md border px-3 py-2'>
                  <Label htmlFor='st-smtp-clear'>清除已保存的 SMTP 密码</Label>
                  <Switch
                    id='st-smtp-clear'
                    checked={clearSmtpPass}
                    onCheckedChange={setClearSmtpPass}
                  />
                </div>
              )}
            </div>
          </SectionCard>
        </TabsContent>
      </Tabs>

      <div className='flex justify-end'>
        <Button type='submit' disabled={mutation.isPending}>
          <Save className='size-4' />
          {mutation.isPending ? '保存中…' : '保存平台设置'}
        </Button>
      </div>
    </form>
  )
}

export function SettingsPage() {
  const settingsQuery = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => opsApi.getSettings(),
  })

  return (
    <PageLayout
      title='平台全局设置'
      description='统一管理多币种与报表基准、注册赠金、风控预扣策略、异常用量监控阈值与 SMTP 邮件投递配置。'
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <SettingsForm key={JSON.stringify(settings)} settings={settings} />
        )}
      </QueryContent>
    </PageLayout>
  )
}
