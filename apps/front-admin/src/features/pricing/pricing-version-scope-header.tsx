import { type PricingSide } from '@gateway/kernel'
import { Info } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import {
  formatCurrencyOptionLabel,
  formatCurrencyShortLabel,
  type CurrencyMeta,
  type CurrencyRegistry,
} from '@/lib/money'
import { OPERATION_OPTIONS, summarizePriceVersion } from '@/lib/pricing'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { WILDCARD_MODEL } from './pricing-version-payload'

type Props = {
  models: readonly AdminModel[]
  modelId: string
  operation: PricingOperation
  side: PricingSide
  currency: string
  availableCurrencies: readonly CurrencyMeta[]
  activeCurrencyMeta: CurrencyMeta | undefined
  modelActiveVersions: readonly PriceVersionView[]
  registry: CurrencyRegistry
  onModelChange: (modelId: string) => void
  onOperationChange: (operation: PricingOperation) => void
  onSideChange: (side: PricingSide) => void
  onCurrencyChange: (currency: string) => void
}

export function PricingVersionScopeHeader({
  models,
  modelId,
  operation,
  side,
  currency,
  availableCurrencies,
  activeCurrencyMeta,
  modelActiveVersions,
  registry,
  onModelChange,
  onOperationChange,
  onSideChange,
  onCurrencyChange,
}: Props) {
  const maxVersion = modelActiveVersions.reduce(
    (max, ver) => Math.max(max, ver.version),
    0
  )

  return (
    <div className='space-y-3'>
      <div className='grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4'>
        <div className='grid min-w-0 gap-1.5'>
          <Label
            htmlFor='pv-model'
            className='text-[12px] font-semibold text-[var(--text-secondary)]'
          >
            目标模型
          </Label>
          <Select value={modelId} onValueChange={onModelChange}>
            <SelectTrigger
              id='pv-model'
              className='font-mono-tabular w-full min-w-0'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={WILDCARD_MODEL}>全部模型 (*)</SelectItem>
              {models.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.public_id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='grid min-w-0 gap-1.5'>
          <Label
            htmlFor='pv-operation'
            className='text-[12px] font-semibold text-[var(--text-secondary)]'
          >
            适用操作
          </Label>
          <Select
            value={operation}
            onValueChange={(value) =>
              onOperationChange(value as PricingOperation)
            }
          >
            <SelectTrigger
              id='pv-operation'
              className='font-mono-tabular w-full min-w-0'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {OPERATION_OPTIONS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='grid min-w-0 gap-1.5'>
          <Label
            htmlFor='pv-side'
            className='text-[12px] font-semibold text-[var(--text-secondary)]'
          >
            定价侧别
          </Label>
          <Select
            value={side}
            onValueChange={(value) => onSideChange(value as PricingSide)}
          >
            <SelectTrigger id='pv-side' className='w-full min-w-0'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='CUSTOMER'>客户售价 (CUSTOMER)</SelectItem>
              <SelectItem value='SUPPLIER'>供应商成本 (SUPPLIER)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className='grid min-w-0 gap-1.5'>
          <Label
            htmlFor='pv-currency'
            className='text-[12px] font-semibold text-[var(--text-secondary)]'
          >
            计价币种
          </Label>
          <Select value={currency} onValueChange={onCurrencyChange}>
            <SelectTrigger
              id='pv-currency'
              className='font-mono-tabular w-full min-w-0'
            >
              <SelectValue>
                {activeCurrencyMeta
                  ? formatCurrencyShortLabel(activeCurrencyMeta)
                  : currency}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {availableCurrencies.map((item) => (
                <SelectItem key={item.code} value={item.code}>
                  {formatCurrencyOptionLabel(item)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {modelActiveVersions.length > 0 && (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2 text-[12px]'>
          <div className='flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1'>
            <span className='inline-flex items-center gap-1.5 font-semibold whitespace-nowrap text-[var(--text-secondary)]'>
              <Info className='size-3.5 shrink-0 text-[var(--brand-primary)]' />
              生效参考：
            </span>
            {modelActiveVersions.slice(0, 3).map((ver, idx) => (
              <span
                key={ver.id}
                className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-primary)]'
              >
                {idx > 0 && (
                  <span className='text-[var(--border-strong)]'>·</span>
                )}
                <span>
                  {ver.side === 'CUSTOMER' ? '客户售价' : '上游成本'} (
                  {ver.currency} · {ver.operation} · v{ver.version}):{' '}
                  {summarizePriceVersion(ver, registry).slice(0, 2).join(' / ')}
                </span>
              </span>
            ))}
          </div>
          {maxVersion > 0 && (
            <span className='font-mono-tabular shrink-0 text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
              下一版本将自动递增为 v{maxVersion + 1}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
