import {
  Ban,
  CopyPlus,
  Eye,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  XCircle,
} from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import {
  type PriceVersionLifecycleStatus,
  type PriceVersionView,
} from '@/api/pricing'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms, type CurrencyRegistry } from '@/lib/money'
import { operationLabel, summarizePriceVersion } from '@/lib/pricing'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { TableCell, TableRow } from '@/components/ui/table'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import { type PriceVersionDialogMode } from './pricing-version-scope-header'

export function resolveLifecycleStatus(
  entry: PriceVersionView
): PriceVersionLifecycleStatus {
  if (entry.lifecycle_status) return entry.lifecycle_status
  if (entry.cancelled_at) return 'CANCELLED'
  const now = Date.now()
  if (Date.parse(entry.effective_from) > now) return 'SCHEDULED'
  if (entry.effective_to && Date.parse(entry.effective_to) <= now) {
    return 'RETIRED'
  }
  return 'ACTIVE'
}

export function estimateSameCurrencyMarginPct(
  customer: PriceVersionView,
  supplier: PriceVersionView | undefined
): number | null {
  if (!supplier || customer.currency !== supplier.currency) return null
  const cIn = customer.rates.input_tokens
  const sIn = supplier.rates.input_tokens
  const cOut = customer.rates.output_tokens
  const sOut = supplier.rates.output_tokens
  if (!cIn || !sIn || !cOut || !sOut) return null
  const toVal = (r: { numerator: string; denominator: string }) =>
    Number(r.numerator) / Number(r.denominator)
  const custSample = toVal(cIn) * 4 + toVal(cOut)
  const supSample = toVal(sIn) * 4 + toVal(sOut)
  if (
    !Number.isFinite(custSample) ||
    !Number.isFinite(supSample) ||
    custSample <= 0
  ) {
    return null
  }
  return ((custSample - supSample) / custSample) * 100
}

type Props = {
  entry: PriceVersionView
  lifecycleStatus: PriceVersionLifecycleStatus
  marginPct: number | null
  model: AdminModel | undefined
  modelLabel: string
  registry: CurrencyRegistry
  onOpenDialog: (
    mode: PriceVersionDialogMode,
    version: PriceVersionView
  ) => void
  onInspectFormula: (version: PriceVersionView) => void
  onCancelScheduled: (version: PriceVersionView) => void
  onRetireActive: (version: PriceVersionView) => void
}

export function PricingVersionTableRow({
  entry,
  lifecycleStatus,
  marginPct,
  model,
  modelLabel,
  registry,
  onOpenDialog,
  onInspectFormula,
  onCancelScheduled,
  onRetireActive,
}: Props) {
  const lines = summarizePriceVersion(entry, registry)
  const hasBounds =
    entry.pricing_spec.min_charge_atoms !== undefined ||
    entry.pricing_spec.max_charge_atoms !== undefined
  const isNegative = marginPct !== null && marginPct < 0
  const isInactive =
    lifecycleStatus === 'SUPERSEDED' ||
    lifecycleStatus === 'RETIRED' ||
    lifecycleStatus === 'CANCELLED'
  const primaryLine = lines[0] ?? '—'
  const secondaryLines = lines.slice(1)

  return (
    <TableRow
      className={cn(
        isNegative &&
          'bg-[var(--status-danger-bg)]/35 hover:bg-[var(--status-danger-bg)]/55',
        isInactive && 'opacity-80'
      )}
    >
      <TableCell className='py-3.5'>
        <div className='flex flex-wrap items-center gap-2'>
          {entry.model_id && (
            <ProviderBadge
              provider={
                model?.provider_family ?? model?.public_id ?? entry.model_id
              }
            />
          )}
          <span className='font-mono-tabular text-[13.5px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
            {modelLabel}
          </span>
          <span className='font-mono-tabular shrink-0 rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-[var(--text-secondary)]'>
            v{entry.version}
          </span>
          <StatusBadge
            domain='priceVersionLifecycle'
            value={lifecycleStatus}
            dot
          />
        </div>
        <div className='mt-1.5 flex flex-wrap items-center gap-1.5'>
          {entry.basis !== 'PROVIDER_USAGE' && (
            <Badge
              variant='secondary'
              className='font-mono-tabular text-[11px]'
            >
              {entry.basis}
            </Badge>
          )}
          {entry.pricing_spec.formula && (
            <Badge variant='brand' className='text-[11px]'>
              {entry.pricing_spec.formula.mode === 'cost_plus'
                ? '成本加成'
                : '公式'}
            </Badge>
          )}
          {entry.pricing_spec.formula?.async_calibrate && (
            <Badge variant='info' className='text-[11px]'>
              异步校准
            </Badge>
          )}
          {marginPct !== null && (
            <Badge
              variant={
                isNegative
                  ? 'destructive'
                  : marginPct > 0
                    ? 'success'
                    : 'secondary'
              }
              className='font-mono-tabular text-[11px] font-semibold'
              title='按 4:1 输入输出比例估算的同币种参考毛利率'
            >
              参考毛利{' '}
              {marginPct > 0
                ? `+${marginPct.toFixed(1)}%`
                : `${marginPct.toFixed(1)}%`}
            </Badge>
          )}
          {entry.side === 'SUPPLIER' && !entry.pricing_spec.formula && (
            <Badge variant='secondary' className='text-[11px]'>
              基准成本
            </Badge>
          )}
        </div>
      </TableCell>

      <TableCell className='py-3.5'>
        <div className='flex items-center gap-1.5'>
          <StatusBadge domain='pricingSide' value={entry.side} />
          <StatusBadge
            domain='currency'
            value={entry.currency}
            className='font-mono-tabular font-semibold'
          />
        </div>
        <div className='mt-1.5'>
          <span className='font-mono-tabular inline-flex rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11.5px] whitespace-nowrap text-[var(--text-secondary)]'>
            {operationLabel(entry.operation)}
          </span>
        </div>
      </TableCell>

      <TableCell className='py-3.5'>
        <div
          className='font-mono-tabular max-w-md truncate text-[13px] font-medium text-[var(--text-primary)]'
          title={primaryLine}
        >
          {primaryLine}
        </div>
        {secondaryLines.length > 0 && (
          <div className='font-mono-tabular mt-1 space-y-0.5 text-[11.5px] text-[var(--text-muted)]'>
            {secondaryLines.map((line, index) => (
              <div key={index}>{line}</div>
            ))}
          </div>
        )}
        {(hasBounds ||
          (entry.pricing_spec.quantizers &&
            Object.keys(entry.pricing_spec.quantizers).length > 0)) && (
          <div className='mt-1.5 flex flex-wrap gap-1'>
            {entry.pricing_spec.quantizers &&
              Object.keys(entry.pricing_spec.quantizers).length > 0 && (
                <Badge variant='secondary' className='text-[10.5px]'>
                  量化起算
                </Badge>
              )}
            {hasBounds && (
              <Badge
                variant='secondary'
                className='font-mono-tabular text-[10.5px]'
              >
                {entry.pricing_spec.min_charge_atoms
                  ? `保底 ${formatCurrencyAtoms(entry.pricing_spec.min_charge_atoms, entry.currency, { registry })}`
                  : ''}
                {entry.pricing_spec.min_charge_atoms &&
                entry.pricing_spec.max_charge_atoms
                  ? ' / '
                  : ''}
                {entry.pricing_spec.max_charge_atoms
                  ? `封顶 ${formatCurrencyAtoms(entry.pricing_spec.max_charge_atoms, entry.currency, { registry })}`
                  : ''}
              </Badge>
            )}
          </div>
        )}
      </TableCell>

      <TableCell className='py-3.5 whitespace-nowrap'>
        <div>
          <StatusBadge domain='pricingSource' value={entry.source} />
        </div>
        <div className='font-mono-tabular mt-1.5 text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
          {formatDateTime(entry.effective_from)}
        </div>
        {lifecycleStatus === 'ACTIVE' && entry.effective_to && (
          <div className='font-mono-tabular mt-0.5 text-[11px] font-medium whitespace-nowrap text-[var(--status-warning)]'>
            将于 {formatDateTime(entry.effective_to)} 停用
          </div>
        )}
        {lifecycleStatus === 'RETIRED' && entry.effective_to && (
          <div className='font-mono-tabular mt-0.5 text-[11px] whitespace-nowrap text-[var(--status-warning)]'>
            停用于 {formatDateTime(entry.effective_to)}
          </div>
        )}
        {lifecycleStatus === 'CANCELLED' && entry.cancelled_at && (
          <div className='font-mono-tabular mt-0.5 text-[11px] whitespace-nowrap text-[var(--status-danger)]'>
            撤销于 {formatDateTime(entry.cancelled_at)}
          </div>
        )}
      </TableCell>

      <TableCell className='w-px py-3.5 text-right whitespace-nowrap'>
        <div className='inline-flex items-center justify-end gap-1.5'>
          {entry.pricing_spec.formula && (
            <Button
              type='button'
              size='sm'
              variant='ghost'
              className='hover-brand-soft h-7 px-2.5 text-[12.5px] font-medium text-[var(--brand-text)] hover:text-[var(--brand-text)]'
              onClick={() => onInspectFormula(entry)}
            >
              <Eye className='size-3.5' /> 查看公式
            </Button>
          )}

          {lifecycleStatus === 'ACTIVE' && (
            <>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 px-2.5 text-[12.5px]'
                onClick={() => onOpenDialog('adjust', entry)}
              >
                <Pencil className='size-3.5' /> 调价
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type='button'
                    size='sm'
                    variant='ghost'
                    className='h-7 w-7 p-0'
                    aria-label={`更多操作 ${modelLabel} v${entry.version}`}
                  >
                    <MoreHorizontal className='size-4' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end'>
                  <DropdownMenuItem
                    onSelect={() => onOpenDialog('clone_scope', entry)}
                  >
                    <CopyPlus className='size-3.5' />
                    另存为其他币种/操作
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant='destructive'
                    onSelect={() => onRetireActive(entry)}
                  >
                    <Ban className='size-3.5' />
                    停用价卡
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}

          {lifecycleStatus === 'SCHEDULED' && (
            <>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 px-2.5 text-[12.5px]'
                onClick={() => onOpenDialog('revise', entry)}
              >
                <Pencil className='size-3.5' /> 修改预约
              </Button>
              <Button
                type='button'
                size='sm'
                variant='ghost'
                className='h-7 px-2.5 text-[12.5px] text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                onClick={() => onCancelScheduled(entry)}
              >
                <XCircle className='size-3.5' /> 撤销预约
              </Button>
            </>
          )}

          {lifecycleStatus === 'RETIRED' && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              className='h-7 px-2.5 text-[12.5px]'
              onClick={() => onOpenDialog('adjust', entry)}
            >
              <RotateCcw className='size-3.5' /> 重新定价
            </Button>
          )}

          {(lifecycleStatus === 'SUPERSEDED' ||
            lifecycleStatus === 'CANCELLED') && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              className='h-7 px-2.5 text-[12.5px]'
              onClick={() => onOpenDialog('adjust', entry)}
            >
              <RotateCcw className='size-3.5' /> 基于此版本调价
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  )
}
