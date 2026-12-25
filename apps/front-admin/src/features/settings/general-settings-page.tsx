import { useMemo, useState } from 'react'
import {
  decimalToAtoms,
  formatBpsPercent,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
  resolveSettlementCurrency,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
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
import { type SettlementCurrency } from '@gateway/kernel'
import { Save } from 'lucide-react'
import {
  type EffectiveFxSummary,
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { EffectiveFxInfoStrip } from './effective-fx-info-strip'
import {
  readAtomsSetting,
  usePlatformSettingsQuery,
  useSavePlatformSettings,
} from './settings-shared'

const GENERAL_FORM_ID = 'settings-general-form'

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
  onPendingChange,
}: {
  settings: PlatformSettingsMap
  effectiveFx?: EffectiveFxSummary
  onPendingChange: (pending: boolean) => void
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
    onSuccess: () => {
      setError(null)
      onPendingChange(false)
    },
    onError: (msg) => {
      setError(msg)
      onPendingChange(false)
    },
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

  const refPercentText = Number.isFinite(Number(referralRateBps))
    ? formatBpsPercent(Number(referralRateBps))
    : '—'

  return (
    <form
      id={GENERAL_FORM_ID}
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
        onPendingChange(true)
        mutation.mutate(buildPayload)
      }}
      className='space-y-6'
    >
      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <EffectiveFxInfoStrip effectiveFx={resolvedEffectiveFx} />

      <SectionCard
        title='多币种与报表基准'
        description='配置新开户默认结算币种、全平台财务报表统一折算基准及积分锚定比率。'
      >
        <div className='grid grid-cols-1 items-start gap-x-6 gap-y-5 md:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-cur'>默认结算币种</Label>
            <Select value={defaultCurrency} onValueChange={setDefaultCurrency}>
              <SelectTrigger id='st-cur' className='w-full'>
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
            <p className='text-[12px] text-[var(--text-muted)]'>
              新注册个人客户及未指定币种的组织客户默认采用此币种。
            </p>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-reporting'>报表基准币种</Label>
            <Select
              value={reportingBaseCurrency}
              onValueChange={setReportingBaseCurrency}
            >
              <SelectTrigger id='st-reporting' className='w-full'>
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
            <p className='text-[12px] text-[var(--text-muted)]'>
              用于经营概览、资金守恒核账及全平台汇总视图折算。
            </p>
          </div>
          <div className='grid gap-1.5 md:col-span-2 md:max-w-md'>
            <Label htmlFor='st-pts'>每 1 USD 对应积分数</Label>
            <div className='relative'>
              <Input
                id='st-pts'
                type='number'
                value={pointsPerUsd}
                onChange={(event) => setPointsPerUsd(event.target.value)}
                className='font-mono-tabular pe-18 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                POINTS
              </span>
            </div>
            <p className='text-[12px] text-[var(--text-muted)]'>
              修改并保存将自动发布新汇率版本，历史账单与发票保持原快照。
            </p>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title='多币种注册赠金与返佣'
        description='按客户结算币种自动发放一次性体验赠金，并配置推广返佣比例。'
      >
        <div className='grid grid-cols-1 items-start gap-x-6 gap-y-5 md:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-bonus-cny'>新注册赠金（CNY ¥）</Label>
            <div className='relative'>
              <span className='font-mono-tabular pointer-events-none absolute inset-s-3 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-[var(--text-muted)]'>
                ¥
              </span>
              <Input
                id='st-bonus-cny'
                value={signupBonusCny}
                onChange={(event) => setSignupBonusCny(event.target.value)}
                className='font-mono-tabular ps-7 pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                CNY
              </span>
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='st-bonus-usd'>新注册赠金（USD $）</Label>
            <div className='relative'>
              <span className='font-mono-tabular pointer-events-none absolute inset-s-3 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-[var(--text-muted)]'>
                $
              </span>
              <Input
                id='st-bonus-usd'
                value={signupBonusUsd}
                onChange={(event) => setSignupBonusUsd(event.target.value)}
                className='font-mono-tabular ps-7 pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                USD
              </span>
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='st-bonus-pts'>新注册赠金（POINTS pts）</Label>
            <div className='relative'>
              <Input
                id='st-bonus-pts'
                value={signupBonusPoints}
                onChange={(event) => setSignupBonusPoints(event.target.value)}
                className='font-mono-tabular pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                pts
              </span>
            </div>
          </div>

          {extraSettlementCurrencies.map((cur) => (
            <div key={cur.code} className='grid gap-1.5'>
              <Label htmlFor={`st-bonus-${cur.code}`}>
                新注册赠金（{cur.code} {cur.symbol}）
              </Label>
              <div className='relative'>
                <Input
                  id={`st-bonus-${cur.code}`}
                  value={extraBonuses[cur.code] ?? '0'}
                  onChange={(event) =>
                    setExtraBonuses((prev) => ({
                      ...prev,
                      [cur.code]: event.target.value,
                    }))
                  }
                  className='font-mono-tabular pe-16 font-semibold'
                />
                <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                  {cur.code}
                </span>
              </div>
            </div>
          ))}

          <div className='grid gap-1.5'>
            <div className='flex items-center justify-between gap-2'>
              <Label htmlFor='st-ref-bps'>推广返佣比例（基点）</Label>
              <span className='font-mono-tabular text-[12px] font-semibold text-[var(--brand-text)]'>
                {refPercentText}
              </span>
            </div>
            <div className='relative'>
              <Input
                id='st-ref-bps'
                type='number'
                value={referralRateBps}
                onChange={(event) => setReferralRateBps(event.target.value)}
                className='font-mono-tabular pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                bps
              </span>
            </div>
            <p className='text-[12px] text-[var(--text-muted)]'>
              500 bps = 5.00%，受邀客户完成触发事件后实时计入推广人钱包。
            </p>
          </div>
        </div>
      </SectionCard>
    </form>
  )
}

export function GeneralSettingsPage() {
  const settingsQuery = usePlatformSettingsQuery()
  const [saving, setSaving] = useState(false)

  return (
    <PageLayout
      title='基础与赠金设置'
      description='管理平台默认结算币种、报表基准币种、积分换算比例、注册赠金与推广返佣配置。'
      actions={
        <div className='flex flex-col items-end gap-1'>
          <Button
            type='submit'
            form={GENERAL_FORM_ID}
            disabled={!settingsQuery.data || saving}
          >
            <Save className='size-4' aria-hidden='true' />
            <span>{saving ? '保存中…' : '保存基础设置'}</span>
          </Button>
          <span className='text-[11.5px] text-[var(--text-muted)]'>
            保存后自动刷新网关 Epoch
          </span>
        </div>
      }
    >
      <QueryContent query={settingsQuery}>
        {({ settings, effective_fx }) => (
          <GeneralSettingsForm
            key={JSON.stringify({ settings, effective_fx })}
            settings={settings}
            effectiveFx={effective_fx}
            onPendingChange={setSaving}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
