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
  return (
    <div className='space-y-3'>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <div className='grid min-w-0 gap-1.5'>
          <Label htmlFor='pv-model'>目标模型</Label>
          <Select value={modelId} onValueChange={onModelChange}>
            <SelectTrigger id='pv-model' className='w-full min-w-0'>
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
          <Label htmlFor='pv-operation'>适用操作</Label>
          <Select
            value={operation}
            onValueChange={(value) =>
              onOperationChange(value as PricingOperation)
            }
          >
            <SelectTrigger id='pv-operation' className='w-full min-w-0'>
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
          <Label htmlFor='pv-side'>定价侧别</Label>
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
          <Label htmlFor='pv-currency'>计价币种</Label>
          <Select value={currency} onValueChange={onCurrencyChange}>
            <SelectTrigger id='pv-currency' className='w-full min-w-0'>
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
        <div className='flex items-start gap-2 rounded-md border bg-muted/25 px-3 py-2 text-xs text-muted-foreground'>
          <Info className='mt-0.5 size-3.5 shrink-0 text-primary' />
          <div className='min-w-0 flex-1 space-y-0.5'>
            <span className='font-medium text-foreground'>当前生效参考：</span>
            <div className='flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[11px]'>
              {modelActiveVersions.slice(0, 4).map((ver) => (
                <span key={ver.id}>
                  {ver.side === 'CUSTOMER' ? '客户售价' : '上游成本'} (
                  {ver.currency} · {ver.operation}):{' '}
                  {summarizePriceVersion(ver, registry).slice(0, 2).join(' / ')}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
