import { useState } from 'react'
import {
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveSettlementCurrency,
} from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Save } from 'lucide-react'
import {
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { parseRiskControlSettingsInput } from './risk-control-settings-helpers'
import { RiskControlSettingsSection } from './risk-control-settings-section'
import {
  readAtomsSetting,
  usePlatformSettingsQuery,
  useSavePlatformSettings,
} from './settings-shared'

const RISK_FORM_ID = 'settings-risk-form'

function RiskSettingsForm({
  settings,
  onPendingChange,
}: {
  settings: PlatformSettingsMap
  onPendingChange: (pending: boolean) => void
}) {
  const { registry } = useCurrencies()
  const defaultCurrency = resolveSettlementCurrency(
    typeof settings.default_settlement_currency === 'string'
      ? settings.default_settlement_currency
      : 'USD'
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
      defaultCurrency,
      registry,
      '0'
    )
  )
  const [reservationOutputCap, setReservationOutputCap] = useState(
    String(settings.reservation_output_cap_tokens ?? 16_384)
  )
  const [defaultOrgRpm, setDefaultOrgRpm] = useState(
    settings.default_org_rpm ? String(settings.default_org_rpm) : ''
  )
  const [defaultOrgTpm, setDefaultOrgTpm] = useState(
    settings.default_org_tpm ? String(settings.default_org_tpm) : ''
  )
  const [authFailLimit, setAuthFailLimit] = useState(
    String(settings.gateway_ip_auth_fail_limit ?? 30)
  )
  const [authBlockSec, setAuthBlockSec] = useState(
    String(settings.gateway_ip_auth_block_sec ?? 300)
  )
  const [ipRpmLimit, setIpRpmLimit] = useState(
    String(settings.gateway_ip_rpm_limit ?? 0)
  )
  const [enterpriseOnboardingMode, setEnterpriseOnboardingMode] = useState<
    'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
  >(
    settings.enterprise_onboarding_mode === 'AUTO' ||
      settings.enterprise_onboarding_mode === 'ADMIN_ONLY'
      ? settings.enterprise_onboarding_mode
      : 'APPROVAL'
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useSavePlatformSettings({
    successMessage: '风控与准入策略已保存并刷新网关配置纪元',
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
    const resCap = Number(reservationOutputCap)
    if (!Number.isInteger(resCap) || resCap < 64 || resCap > 1_000_000) {
      throw new Error('预扣输出 Token 上限必须为 64–1,000,000 整数')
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

    const riskSettings = parseRiskControlSettingsInput({
      defaultOrgRpm,
      defaultOrgTpm,
      authFailLimit,
      authBlockSec,
      ipRpmLimit,
    })

    return {
      global_min_balance_usd_atoms: decimalToAtoms(minBalUsd, 'USD', {
        allowZero: true,
        registry,
      }),
      global_min_balance_cny_atoms: decimalToAtoms(minBalCny, 'CNY', {
        allowZero: true,
        registry,
      }),
      global_min_balance_points_atoms: decimalToAtoms(minBalPoints, 'POINTS', {
        allowZero: true,
        registry,
      }),
      default_min_balance_atoms: decimalToAtoms(
        defaultMinBalance,
        defaultCurrency,
        { allowZero: true, registry }
      ),
      reservation_output_cap_tokens: resCap,
      ...riskSettings,
      enterprise_onboarding_mode: enterpriseOnboardingMode,
    }
  }

  return (
    <form
      id={RISK_FORM_ID}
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

      <SectionCard
        title='余额防刷与预扣策略'
        description='配置各币种全局最低余额阈值、新组织默认最低余额及单次推理最大预扣输出 Token 封顶。'
      >
        <div className='grid grid-cols-1 items-start gap-x-6 gap-y-5 md:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-min-cny'>全局最低余额（CNY ¥）</Label>
            <div className='relative'>
              <span className='font-mono-tabular pointer-events-none absolute inset-s-3 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-[var(--text-muted)]'>
                ¥
              </span>
              <Input
                id='st-min-cny'
                value={minBalCny}
                onChange={(event) => setMinBalCny(event.target.value)}
                className='font-mono-tabular ps-7 pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                CNY
              </span>
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='st-min-usd'>全局最低余额（USD $）</Label>
            <div className='relative'>
              <span className='font-mono-tabular pointer-events-none absolute inset-s-3 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-[var(--text-muted)]'>
                $
              </span>
              <Input
                id='st-min-usd'
                value={minBalUsd}
                onChange={(event) => setMinBalUsd(event.target.value)}
                className='font-mono-tabular ps-7 pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                USD
              </span>
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='st-min-pts'>全局最低余额（POINTS pts）</Label>
            <div className='relative'>
              <Input
                id='st-min-pts'
                value={minBalPoints}
                onChange={(event) => setMinBalPoints(event.target.value)}
                className='font-mono-tabular pe-14 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                pts
              </span>
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='st-default-min'>
              新组织默认最低余额（{defaultCurrency}）
            </Label>
            <div className='relative'>
              <Input
                id='st-default-min'
                value={defaultMinBalance}
                onChange={(event) => setDefaultMinBalance(event.target.value)}
                className='font-mono-tabular pe-16 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                {defaultCurrency}
              </span>
            </div>
          </div>

          <div className='grid gap-1.5 md:max-w-md'>
            <Label htmlFor='st-res-cap'>预扣输出 Token 上限</Label>
            <div className='relative'>
              <Input
                id='st-res-cap'
                type='number'
                value={reservationOutputCap}
                onChange={(event) =>
                  setReservationOutputCap(event.target.value)
                }
                className='font-mono-tabular pe-16 font-semibold'
              />
              <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                tokens
              </span>
            </div>
            <p className='text-[12px] text-[var(--text-muted)]'>
              未显式传 max_tokens 的请求按此上限计算单次最大预扣金额。
            </p>
          </div>
        </div>
      </SectionCard>

      <RiskControlSettingsSection
        defaultOrgRpm={defaultOrgRpm}
        onDefaultOrgRpmChange={setDefaultOrgRpm}
        defaultOrgTpm={defaultOrgTpm}
        onDefaultOrgTpmChange={setDefaultOrgTpm}
        authFailLimit={authFailLimit}
        onAuthFailLimitChange={setAuthFailLimit}
        authBlockSec={authBlockSec}
        onAuthBlockSecChange={setAuthBlockSec}
        ipRpmLimit={ipRpmLimit}
        onIpRpmLimitChange={setIpRpmLimit}
        enterpriseOnboardingMode={enterpriseOnboardingMode}
        onEnterpriseOnboardingModeChange={setEnterpriseOnboardingMode}
      />
    </form>
  )
}

export function RiskSettingsPage() {
  const settingsQuery = usePlatformSettingsQuery()
  const [saving, setSaving] = useState(false)

  return (
    <PageLayout
      title='风控与准入策略'
      description='管理最低余额阈值、单次预扣封顶、默认组织 RPM/TPM 限流、L0 边缘 IP 防护与组织客户开通策略。'
      actions={
        <div className='flex flex-col items-end gap-1'>
          <Button
            type='submit'
            form={RISK_FORM_ID}
            disabled={!settingsQuery.data || saving}
          >
            <Save className='size-4' aria-hidden='true' />
            <span>{saving ? '保存中…' : '保存风控策略'}</span>
          </Button>
          <span className='text-[11.5px] text-[var(--text-muted)]'>
            保存后自动刷新网关 Epoch
          </span>
        </div>
      }
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <RiskSettingsForm
            key={JSON.stringify(settings)}
            settings={settings}
            onPendingChange={setSaving}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
