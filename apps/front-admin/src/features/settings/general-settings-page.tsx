import { useMemo, useState } from 'react'
import { type SettlementCurrency } from '@gateway/kernel'
import { Save } from 'lucide-react'
import {
  type EffectiveFxSummary,
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import {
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
import { EffectiveFxInfoStrip } from './effective-fx-info-strip'
import {
  readAtomsSetting,
  usePlatformSettingsQuery,
  useSavePlatformSettings,
} from './settings-shared'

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

function GeneralSettingsForm({
  settings,
  effectiveFx,
}: {
  settings: PlatformSettingsMap
  effectiveFx?: EffectiveFxSummary
}) {
  const { currencies, settlementCurrencies, registry } = useCurrencies()
  const extraSettlementCurrencies = useMemo(
    () =>
      settlementCurrencies.filter(
        (item) =>
          item.code !== 'USD' && item.code !== 'CNY' && item.code !== 'POINTS'
      ),
    [settlementCurrencies]
  )

  const initialDefaultCurrency = resolveSettlementCurrency(
    typeof settings.default_settlement_currency === 'string'
      ? settings.default_settlement_currency
      : 'USD'
  )
  const [defaultCurrency, setDefaultCurrency] = useState<SettlementCurrency>(
    initialDefaultCurrency
  )
  const [reportingBaseCurrency, setReportingBaseCurrency] = useState<string>(
    resolveSettlementCurrency(
      typeof settings.reporting_base_currency === 'string'
        ? settings.reporting_base_currency
        : 'USD'
    )
  )
  const initialPointsPerUsd = String(settings.points_per_usd ?? 1000)
  const [pointsPerUsd, setPointsPerUsd] = useState(initialPointsPerUsd)
  const resolvedEffectiveFx: EffectiveFxSummary = effectiveFx ?? {
    usd_to_points: {
      rate_numerator: initialPointsPerUsd,
      rate_denominator: '1',
      source: 'fallback',
      effective_from: null,
    },
    usd_to_cny: null,
  }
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
  const [error, setError] = useState<string | null>(null)

  const mutation = useSavePlatformSettings({
    successMessage: '基础币种与注册赠金设置已保存',
    invalidateFx: true,
    onSuccess: () => setError(null),
    onError: setError,
  })

  function buildPayload(): UpdatePlatformSettingsInput {
    const pointsChanged = pointsPerUsd.trim() !== initialPointsPerUsd
    const pts = Number(pointsPerUsd)
    const refBps = Number(referralRateBps)

    if (
      pointsChanged &&
      (!Number.isInteger(pts) || pts < 1 || pts > 1_000_000_000)
    ) {
      throw new Error('每 1 USD 对应积分数必须为 1–1,000,000,000 整数')
    }
    if (!Number.isInteger(refBps) || refBps < 0 || refBps > 10_000) {
      throw new Error('推广返佣比例必须为 0–10,000 基点整数')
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

    const bonusByCurrency: Record<string, string> = {
      USD: decimalToAtoms(signupBonusUsd, 'USD', { allowZero: true, registry }),
      CNY: decimalToAtoms(signupBonusCny, 'CNY', { allowZero: true, registry }),
      POINTS: decimalToAtoms(signupBonusPoints, 'POINTS', {
        allowZero: true,
        registry,
      }),
    }
    for (const cur of extraSettlementCurrencies) {
      const rawVal = extraBonuses[cur.code] ?? '0'
      if (
        !isValidCurrencyAmount(rawVal, cur.code, { allowZero: true, registry })
      ) {
        throw new Error(`注册赠金（${cur.code}）格式无效`)
      }
      bonusByCurrency[cur.code] = decimalToAtoms(rawVal, cur.code, {
        allowZero: true,
        registry,
      })
    }

    return {
      default_settlement_currency: defaultCurrency,
      reporting_base_currency: reportingBaseCurrency,
      ...(pointsChanged ? { points_per_usd: pts } : {}),
      signup_bonus_usd_atoms: bonusByCurrency.USD,
      signup_bonus_cny_atoms: bonusByCurrency.CNY,
      signup_bonus_points_atoms: bonusByCurrency.POINTS,
      signup_bonus_by_currency: bonusByCurrency,
      referral_rate_bps: refBps,
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
        mutation.mutate(buildPayload)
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
        description='配置新用户默认结算币种、经营概览统一报表基准币种与积分换算比例；全部法币与积分汇率统一由「币种与汇率」版本表生效。'
      >
        <div className='grid gap-4 sm:grid-cols-3'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-cur'>默认结算币种</Label>
            <Select value={defaultCurrency} onValueChange={setDefaultCurrency}>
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
            <Label htmlFor='st-pts'>每 1 USD 对应积分数</Label>
            <Input
              id='st-pts'
              type='number'
              value={pointsPerUsd}
              onChange={(event) => setPointsPerUsd(event.target.value)}
            />
          </div>
        </div>
        <EffectiveFxInfoStrip effectiveFx={resolvedEffectiveFx} />
      </SectionCard>

      <SectionCard
        title='多币种注册赠金与返佣'
        description='按客户结算币种配置新注册自动赠金以及推广返佣比例。'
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
              推广返佣比例（基点，当前{' '}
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
          {mutation.isPending ? '保存中…' : '保存基础设置'}
        </Button>
      </div>
    </form>
  )
}

export function GeneralSettingsPage() {
  const settingsQuery = usePlatformSettingsQuery()

  return (
    <PageLayout
      title='基础与赠金设置'
      description='管理平台默认结算币种、报表基准币种、积分换算比例、注册赠金与推广返佣配置。'
    >
      <QueryContent query={settingsQuery}>
        {({ settings, effective_fx }) => (
          <GeneralSettingsForm
            key={JSON.stringify({ settings, effective_fx })}
            settings={settings}
            effectiveFx={effective_fx}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
