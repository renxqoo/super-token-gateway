import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveSettlementCurrency,
} from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Save, ShieldAlert } from 'lucide-react'
import {
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import {
  readAtomsSetting,
  usePlatformSettingsQuery,
  useSavePlatformSettings,
} from './settings-shared'
import { UsageMonitorSettingsSection } from './usage-monitor-settings-section'

const MONITOR_FORM_ID = 'settings-monitor-form'

function MonitorSettingsForm({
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

  const [errorBurstThreshold, setErrorBurstThreshold] = useState(
    String(settings.usage_monitor_error_burst_threshold ?? 20)
  )
  const [spendSpikeMultiplier, setSpendSpikeMultiplier] = useState(
    String(settings.usage_monitor_spend_spike_multiplier ?? 5)
  )
  const [spendSpikeMinAmount, setSpendSpikeMinAmount] = useState(() =>
    readAtomsSetting(
      settings.usage_monitor_spend_spike_min_atoms ?? '1000000',
      defaultCurrency,
      registry,
      '0.001'
    )
  )
  const [highRejectRateBps, setHighRejectRateBps] = useState(
    String(settings.usage_monitor_high_reject_rate_bps ?? 5000)
  )
  const [highRejectMinRequests, setHighRejectMinRequests] = useState(
    String(settings.usage_monitor_high_reject_min_requests ?? 20)
  )
  const [ipBlockBurstThreshold, setIpBlockBurstThreshold] = useState(
    String(settings.usage_monitor_ip_block_burst_threshold ?? 10)
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useSavePlatformSettings({
    successMessage: '异常用量监控阈值已保存并刷新网关配置纪元',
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
    const errBurst = Number(errorBurstThreshold)
    const spikeMult = Number(spendSpikeMultiplier)
    const rejectBps = Number(highRejectRateBps)
    const rejectMin = Number(highRejectMinRequests)
    const ipBurst = Number(ipBlockBurstThreshold)

    if (!Number.isInteger(errBurst) || errBurst < 1 || errBurst > 1_000_000) {
      throw new Error('高频报错阈值必须为 1–1,000,000 整数')
    }
    if (!Number.isFinite(spikeMult) || spikeMult < 1 || spikeMult > 1_000) {
      throw new Error('费用突增倍率必须为 1–1,000 数值')
    }
    if (
      !isValidCurrencyAmount(spendSpikeMinAmount, defaultCurrency, {
        allowZero: false,
        registry,
      })
    ) {
      throw new Error(
        `费用突增最低触发金额（${defaultCurrency}）必须为大于 0 的有效数值`
      )
    }
    if (!Number.isInteger(rejectBps) || rejectBps < 100 || rejectBps > 10_000) {
      throw new Error('高拒绝率阈值必须为 100–10,000 基点整数')
    }
    if (
      !Number.isInteger(rejectMin) ||
      rejectMin < 1 ||
      rejectMin > 1_000_000
    ) {
      throw new Error('高拒绝率最小采样请求数必须为 1–1,000,000 整数')
    }
    if (!Number.isInteger(ipBurst) || ipBurst < 1 || ipBurst > 1_000_000) {
      throw new Error('IP 白名单拦截突增阈值必须为 1–1,000,000 整数')
    }

    return {
      usage_monitor_error_burst_threshold: errBurst,
      usage_monitor_spend_spike_multiplier: spikeMult,
      usage_monitor_spend_spike_min_atoms: decimalToAtoms(
        spendSpikeMinAmount,
        defaultCurrency,
        { allowZero: false, registry }
      ),
      usage_monitor_high_reject_rate_bps: rejectBps,
      usage_monitor_high_reject_min_requests: rejectMin,
      usage_monitor_ip_block_burst_threshold: ipBurst,
    }
  }

  return (
    <form
      id={MONITOR_FORM_ID}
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

      <UsageMonitorSettingsSection
        defaultCurrency={defaultCurrency}
        registry={registry}
        errorBurstThreshold={errorBurstThreshold}
        onErrorBurstThresholdChange={setErrorBurstThreshold}
        spendSpikeMultiplier={spendSpikeMultiplier}
        onSpendSpikeMultiplierChange={setSpendSpikeMultiplier}
        spendSpikeMinAmount={spendSpikeMinAmount}
        onSpendSpikeMinAmountChange={setSpendSpikeMinAmount}
        highRejectRateBps={highRejectRateBps}
        onHighRejectRateBpsChange={setHighRejectRateBps}
        highRejectMinRequests={highRejectMinRequests}
        onHighRejectMinRequestsChange={setHighRejectMinRequests}
        ipBlockBurstThreshold={ipBlockBurstThreshold}
        onIpBlockBurstThresholdChange={setIpBlockBurstThreshold}
      />
    </form>
  )
}

export function MonitorSettingsPage() {
  const settingsQuery = usePlatformSettingsQuery()
  const [saving, setSaving] = useState(false)

  return (
    <PageLayout
      title='监控阈值设置'
      description='配置 Worker 滑动窗口异常用量巡检的费用突增、高频报错、高拒绝率与 IP 突发拦截触发阈值。'
      actions={
        <div className='flex flex-col items-end gap-1'>
          <div className='flex items-center gap-2'>
            <Button type='button' variant='outline' asChild>
              <Link to='/usage-monitor'>
                <ShieldAlert className='size-4' aria-hidden='true' />
                <span>查看异常监控</span>
              </Link>
            </Button>
            <Button
              type='submit'
              form={MONITOR_FORM_ID}
              disabled={!settingsQuery.data || saving}
            >
              <Save className='size-4' aria-hidden='true' />
              <span>{saving ? '保存中…' : '保存监控阈值'}</span>
            </Button>
          </div>
          <span className='text-[11.5px] text-[var(--text-muted)]'>
            保存后自动刷新网关 Epoch
          </span>
        </div>
      }
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <MonitorSettingsForm
            key={JSON.stringify(settings)}
            settings={settings}
            onPendingChange={setSaving}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
