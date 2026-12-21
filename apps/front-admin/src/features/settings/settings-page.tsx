import { useState } from 'react'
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
  isValidCurrencyAmount,
  resolveSettlementCurrency,
} from '@/lib/money'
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
  fallback = '0'
): string {
  if (typeof raw === 'string' && /^-?[0-9]+$/.test(raw)) {
    return atomsToDecimal(raw, currency)
  }
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    return atomsToDecimal(String(raw), currency)
  }
  return fallback
}

function SettingsForm({ settings }: { settings: PlatformSettingsMap }) {
  const queryClient = useQueryClient()
  const [defaultCurrency, setDefaultCurrency] = useState<SettlementCurrency>(
    resolveSettlementCurrency(
      typeof settings.default_settlement_currency === 'string'
        ? settings.default_settlement_currency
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
    readAtomsSetting(settings.signup_bonus_usd_atoms, 'USD', '0')
  )
  const [signupBonusPoints, setSignupBonusPoints] = useState(() =>
    readAtomsSetting(settings.signup_bonus_points_atoms, 'POINTS', '0')
  )
  const [referralRateBps, setReferralRateBps] = useState(
    String(settings.referral_rate_bps ?? 0)
  )
  const [minBalUsd, setMinBalUsd] = useState(() =>
    readAtomsSetting(settings.global_min_balance_usd_atoms, 'USD', '0')
  )
  const [minBalPoints, setMinBalPoints] = useState(() =>
    readAtomsSetting(settings.global_min_balance_points_atoms, 'POINTS', '0')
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
      if (!isValidCurrencyAmount(signupBonusUsd, 'USD', { allowZero: true })) {
        throw new Error('注册赠金（USD）格式无效')
      }
      if (
        !isValidCurrencyAmount(signupBonusPoints, 'POINTS', { allowZero: true })
      ) {
        throw new Error('注册赠金（POINTS）格式无效')
      }
      if (!isValidCurrencyAmount(minBalUsd, 'USD', { allowZero: true })) {
        throw new Error('全局最低余额（USD）格式无效')
      }
      if (!isValidCurrencyAmount(minBalPoints, 'POINTS', { allowZero: true })) {
        throw new Error('全局最低余额（POINTS）格式无效')
      }

      return opsApi.updateSettings({
        default_settlement_currency: defaultCurrency,
        points_per_usd: pts,
        cny_per_usd_bps: cnyBps,
        signup_bonus_usd_atoms: decimalToAtoms(signupBonusUsd, 'USD', {
          allowZero: true,
        }),
        signup_bonus_points_atoms: decimalToAtoms(signupBonusPoints, 'POINTS', {
          allowZero: true,
        }),
        referral_rate_bps: refBps,
        global_min_balance_usd_atoms: decimalToAtoms(minBalUsd, 'USD', {
          allowZero: true,
        }),
        global_min_balance_points_atoms: decimalToAtoms(
          minBalPoints,
          'POINTS',
          { allowZero: true }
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
        title='币种与换算锚定'
        description='配置新用户注册默认结算币种及积分/人民币换算比例。'
      >
        <div className='grid gap-4 sm:grid-cols-3'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-cur'>默认结算币种</Label>
            <Select
              value={defaultCurrency}
              onValueChange={(value) =>
                setDefaultCurrency(value as SettlementCurrency)
              }
            >
              <SelectTrigger id='st-cur'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='USD'>USD（9 位精度美元）</SelectItem>
                <SelectItem value='POINTS'>POINTS（6 位精度积分）</SelectItem>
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
              CNY/USD 汇率 bps（当前{' '}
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
        title='增长奖励与风控阈值'
        description='配置注册自动赠金、邀请返佣比例以及双币种全局最低余额要求。'
      >
        <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-bonus-usd'>新注册赠金（USD）</Label>
            <Input
              id='st-bonus-usd'
              value={signupBonusUsd}
              onChange={(event) => setSignupBonusUsd(event.target.value)}
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-bonus-pts'>新注册赠金（POINTS）</Label>
            <Input
              id='st-bonus-pts'
              value={signupBonusPoints}
              onChange={(event) => setSignupBonusPoints(event.target.value)}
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
          <div className='grid gap-1.5'>
            <Label htmlFor='st-min-usd'>全局最低余额（USD）</Label>
            <Input
              id='st-min-usd'
              value={minBalUsd}
              onChange={(event) => setMinBalUsd(event.target.value)}
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-min-pts'>全局最低余额（POINTS）</Label>
            <Input
              id='st-min-pts'
              value={minBalPoints}
              onChange={(event) => setMinBalPoints(event.target.value)}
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
      description='统一管理平台默认结算币种、汇率锚定、注册赠金、推广返佣比例与最低余额风控阈值。'
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <SettingsForm key={JSON.stringify(settings)} settings={settings} />
        )}
      </QueryContent>
    </PageLayout>
  )
}
