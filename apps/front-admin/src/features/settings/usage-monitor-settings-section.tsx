import {
  currencyDecimalsFor,
  decimalToAtoms,
  formatBpsPercent,
  groupThousands,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { type SettlementCurrency } from '@gateway/kernel'

function tryFormatAtomsPreview(
  amount: string,
  currency: SettlementCurrency,
  registry: CurrencyRegistry
): string | null {
  try {
    return groupThousands(
      decimalToAtoms(amount, currency, { allowZero: false, registry })
    )
  } catch {
    return null
  }
}

export function UsageMonitorSettingsSection({
  defaultCurrency,
  registry,
  errorBurstThreshold,
  onErrorBurstThresholdChange,
  spendSpikeMultiplier,
  onSpendSpikeMultiplierChange,
  spendSpikeMinAmount,
  onSpendSpikeMinAmountChange,
  highRejectRateBps,
  onHighRejectRateBpsChange,
  highRejectMinRequests,
  onHighRejectMinRequestsChange,
  ipBlockBurstThreshold,
  onIpBlockBurstThresholdChange,
}: {
  defaultCurrency: SettlementCurrency
  registry: CurrencyRegistry
  errorBurstThreshold: string
  onErrorBurstThresholdChange: (value: string) => void
  spendSpikeMultiplier: string
  onSpendSpikeMultiplierChange: (value: string) => void
  spendSpikeMinAmount: string
  onSpendSpikeMinAmountChange: (value: string) => void
  highRejectRateBps: string
  onHighRejectRateBpsChange: (value: string) => void
  highRejectMinRequests: string
  onHighRejectMinRequestsChange: (value: string) => void
  ipBlockBurstThreshold: string
  onIpBlockBurstThresholdChange: (value: string) => void
}) {
  const atomsPreview = tryFormatAtomsPreview(
    spendSpikeMinAmount,
    defaultCurrency,
    registry
  )
  const currencyDecimals = currencyDecimalsFor(defaultCurrency, registry)
  const rejectPercentText = Number.isFinite(Number(highRejectRateBps))
    ? formatBpsPercent(Number(highRejectRateBps))
    : '—'

  return (
    <SectionCard
      title='异常用量监控阈值'
      description='配置 Worker 滑动窗口巡检的费用突增倍率、单分钟最低触发金额、高频报错次数、高拒绝率与 IP 白名单突发拦截阈值。'
    >
      <div className='grid grid-cols-1 items-start gap-x-6 gap-y-5 md:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-um-err'>高频报错阈值</Label>
          <div className='relative'>
            <Input
              id='st-um-err'
              type='number'
              value={errorBurstThreshold}
              onChange={(event) =>
                onErrorBurstThresholdChange(event.target.value)
              }
              className='font-mono-tabular pe-18 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              次/分钟
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            单分钟 5xx 或 402 报错次数达到阈值触发 ERROR_BURST，默认 20 次。
          </p>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-um-spike'>费用突增倍率</Label>
          <div className='relative'>
            <Input
              id='st-um-spike'
              type='number'
              step='0.1'
              value={spendSpikeMultiplier}
              onChange={(event) =>
                onSpendSpikeMultiplierChange(event.target.value)
              }
              className='font-mono-tabular pe-12 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              倍
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            单分钟消费超过过去 24 小时分钟均值的倍率触发 SPEND_SPIKE，默认 5
            倍。
          </p>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-um-spike-min'>
            费用突增最低触发金额（{defaultCurrency}）
          </Label>
          <div className='relative'>
            <Input
              id='st-um-spike-min'
              value={spendSpikeMinAmount}
              onChange={(event) =>
                onSpendSpikeMinAmountChange(event.target.value)
              }
              className='font-mono-tabular pe-16 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              {defaultCurrency}
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            单分钟消费达到该金额底线后才触发费用突增（避免低流量误报）。
            {atomsPreview
              ? `当前折算：${atomsPreview} atoms（${defaultCurrency} 精度 ${currencyDecimals} 位）。`
              : `请输入大于 0 的有效金额（最多 ${currencyDecimals} 位小数）。`}
          </p>
        </div>

        <div className='grid gap-1.5'>
          <div className='flex items-center justify-between gap-2'>
            <Label htmlFor='st-um-reject-bps'>高拒绝率阈值（基点）</Label>
            <span className='font-mono-tabular text-[12px] font-semibold text-[var(--brand-text)]'>
              {rejectPercentText}
            </span>
          </div>
          <div className='relative'>
            <Input
              id='st-um-reject-bps'
              type='number'
              value={highRejectRateBps}
              onChange={(event) =>
                onHighRejectRateBpsChange(event.target.value)
              }
              className='font-mono-tabular pe-14 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              bps
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            单分钟 4xx/5xx 拒绝占比达到阈值触发 HIGH_REJECT_RATE，默认 5000
            基点（50%）。
          </p>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-um-reject-min'>高拒绝率最小采样请求数</Label>
          <div className='relative'>
            <Input
              id='st-um-reject-min'
              type='number'
              value={highRejectMinRequests}
              onChange={(event) =>
                onHighRejectMinRequestsChange(event.target.value)
              }
              className='font-mono-tabular pe-14 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              次
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            单分钟总请求数达到该样本量后才评估高拒绝率，默认 20 次。
          </p>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-um-ip-burst'>
            IP 白名单突发拦截阈值（次/分钟）
          </Label>
          <div className='relative'>
            <Input
              id='st-um-ip-burst'
              type='number'
              value={ipBlockBurstThreshold}
              onChange={(event) =>
                onIpBlockBurstThresholdChange(event.target.value)
              }
              className='font-mono-tabular pe-18 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              次/分钟
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            单分钟内 ip_not_allowed 拦截次数达到阈值触发 IP_BLOCK_BURST，默认 10
            次。
          </p>
        </div>
      </div>
    </SectionCard>
  )
}
