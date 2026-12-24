import { type PricingSide } from '@gateway/kernel'
import { Info, Lock } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import {
  formatCurrencyOptionLabel,
  formatCurrencyShortLabel,
  type CurrencyMeta,
  type CurrencyRegistry,
} from '@/lib/money'
import { OPERATION_OPTIONS, summarizePriceVersion } from '@/lib/pricing'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { WILDCARD_MODEL } from './pricing-version-payload'

export type PriceVersionDialogMode =
  'create' | 'adjust' | 'revise' | 'clone_scope'

export const DIALOG_MODE_COPY: Record<
  PriceVersionDialogMode,
  {
    readonly title: string
    readonly submitLabel: string
    readonly effectiveLabel: string
    readonly successToast: string
  }
> = {
  create: {
    title: '新建标准价目版本 · V11 精确有理数引擎',
    submitLabel: '发布价目版本',
    effectiveLabel: '生效时间（留空立即生效）',
    successToast: '新价目版本已发布并刷新网关配置纪元',
  },
  adjust: {
    title: '调价发布新版本 · V11 精确有理数引擎',
    submitLabel: '发布新版本',
    effectiveLabel: '生效时间（留空立即生效）',
    successToast: '新价目版本已发布并自动替代旧版',
  },
  revise: {
    title: '修改预约价目 · V11 精确有理数引擎',
    submitLabel: '保存预约修订',
    effectiveLabel: '预约生效时间（须晚于当前时间）',
    successToast: '已原子撤销原预约并发布新预约版本',
  },
  clone_scope: {
    title: '另存为其他币种/操作 · V11 精确有理数引擎',
    submitLabel: '发布价目版本',
    effectiveLabel: '生效时间（留空立即生效）',
    successToast: '新维度价目版本已发布并刷新网关配置纪元',
  },
}

type Props = {
  mode: PriceVersionDialogMode
  initialVersion?: PriceVersionView | null
  scopeLocked: boolean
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
  mode,
  initialVersion,
  scopeLocked,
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
  const scopeVersions = modelActiveVersions.filter(
    (ver) =>
      ver.operation === operation &&
      ver.side === side &&
      ver.currency === currency
  )
  const maxScopeVersion = Math.max(
    initialVersion?.version ?? 0,
    ...scopeVersions.map((ver) => ver.version)
  )
  const nextVersion = maxScopeVersion + 1

  return (
    <div className='space-y-3'>
      {mode === 'adjust' && initialVersion && (
        <Alert className='border-[var(--brand-border)] bg-[var(--brand-soft)]/50 text-[var(--text-primary)]'>
          <Info className='size-4 text-[var(--brand-primary)]' />
          <AlertDescription className='text-[12.5px]'>
            价目版本不可原地篡改以保障历史账单可追溯，本次保存将发布新版本{' '}
            <span className='font-mono-tabular font-semibold'>
              v{nextVersion}
            </span>{' '}
            自动替代{' '}
            <span className='font-mono-tabular font-semibold'>
              v{initialVersion.version}
            </span>
            。
          </AlertDescription>
        </Alert>
      )}

      {mode === 'revise' && initialVersion && (
        <Alert className='border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--text-primary)]'>
          <Info className='size-4 text-[var(--status-info)]' />
          <AlertDescription className='text-[12.5px]'>
            保存将原子撤销原预约{' '}
            <span className='font-mono-tabular font-semibold'>
              v{initialVersion.version}
            </span>{' '}
            并生成新预约{' '}
            <span className='font-mono-tabular font-semibold'>
              v{nextVersion}
            </span>
            ，模型/操作/侧别/币种保持不变。
          </AlertDescription>
        </Alert>
      )}

      {scopeLocked && (
        <div className='flex items-center gap-2 text-[12px] text-[var(--text-secondary)]'>
          <Badge variant='secondary' className='gap-1 text-[11px]'>
            <Lock className='size-3' /> 维度已锁定
          </Badge>
          <span>如需调整币种或操作，请使用「另存为其他币种/操作」。</span>
        </div>
      )}

      <div className='grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4'>
        <div className='grid min-w-0 gap-1.5'>
          <Label
            htmlFor='pv-model'
            className='text-[12px] font-semibold text-[var(--text-secondary)]'
          >
            目标模型
          </Label>
          <Select
            value={modelId}
            onValueChange={onModelChange}
            disabled={scopeLocked}
          >
            <SelectTrigger
              id='pv-model'
              aria-label='目标模型'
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
            disabled={scopeLocked}
          >
            <SelectTrigger
              id='pv-operation'
              aria-label='适用操作'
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
            disabled={scopeLocked}
          >
            <SelectTrigger
              id='pv-side'
              aria-label='定价侧别'
              className='w-full min-w-0'
            >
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
          <Select
            value={currency}
            onValueChange={onCurrencyChange}
            disabled={scopeLocked}
          >
            <SelectTrigger
              id='pv-currency'
              aria-label='计价币种'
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
          {maxScopeVersion > 0 && (
            <span className='font-mono-tabular shrink-0 text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
              下一版本将自动递增为 v{nextVersion}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
