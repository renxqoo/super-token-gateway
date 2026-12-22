import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Save } from 'lucide-react'
import { toast } from 'sonner'
import { type PlatformSettingsMap } from '@/api/ops'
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
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      const pts = Number(pointsPerUsd)
      const cnyBps = Number(cnyPerUsdBps)
      const refBps = Number(referralRateBps)
      if (!Number.isInteger(pts) || pts < 1 || pts > 1_000_000_000) {
        throw new Error('points_per_usd 必须为 1–1,000,000,000 整数')
      }
      if (!Number.isInteger(cnyBps) || cnyBps < 1_000 || cnyBps > 1_000_000) {
        throw new Error('cny_per_usd_bps 必须为 1,000–1,000,000 整数')
      }
      if (!Number.isInteger(refBps) || refBps < 0 || refBps > 10_000) {
        throw new Error('referral_rate_bps 必须为 0–10,000 整数')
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

      return opsApi.updateSettings({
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
      })
    },
    onSuccess: () => {
      toast.success('平台全局设置已保存并刷新网关配置纪元')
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
        title='多币种注册赠金与风控阈值'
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
      description='统一管理默认结算币种、报表基准币种、注册赠金、推广返佣比例与最低余额风控阈值。'
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <SettingsForm key={JSON.stringify(settings)} settings={settings} />
        )}
      </QueryContent>
    </PageLayout>
  )
}
