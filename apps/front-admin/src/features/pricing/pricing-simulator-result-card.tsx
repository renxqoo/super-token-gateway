import { Fragment } from 'react'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { type Rational } from '@gateway/kernel'
import { AlertTriangle, CheckCircle2, Scale } from 'lucide-react'
import {
  type SimulatePricingResponse,
  type SimulatedSideResult,
} from '@/api/pricing'
import { dimensionLabel, formatRationalDisplay } from '@/lib/pricing'
import { StatusBadge } from '@/components/display/status-badge'

function ceilAtomsFromRational(numStr: string, denStr: string): string {
  const num = BigInt(numStr)
  const den = BigInt(denStr)
  if (num <= 0n || den <= 0n) return '0'
  return ((num + den - 1n) / den).toString()
}

function formatFxRateText(
  rate: Rational | string | null | undefined
): string | null {
  if (!rate) return null
  if (typeof rate === 'string') return rate.trim() || null
  if (
    typeof rate === 'object' &&
    'numerator' in rate &&
    'denominator' in rate
  ) {
    return formatRationalDisplay(rate.numerator, rate.denominator).decimal
  }
  return null
}

function pureModifierMultiplier(side: SimulatedSideResult): {
  numerator: string
  denominator: string
} {
  const fx = side.atom_fx_rate ?? side.fx_rate
  if (!fx) return side.combined_multiplier
  const fxNum = BigInt(fx.numerator)
  const fxDen = BigInt(fx.denominator)
  if (fxNum <= 0n || fxDen <= 0n) return side.combined_multiplier
  return {
    numerator: (BigInt(side.combined_multiplier.numerator) * fxDen).toString(),
    denominator: (
      BigInt(side.combined_multiplier.denominator) * fxNum
    ).toString(),
  }
}

type Props = {
  result: SimulatePricingResponse
  registry: CurrencyRegistry
}

export function PricingSimulatorResultCard({ result, registry }: Props) {
  const modMul = pureModifierMultiplier(result.customer)
  const modMulDisplay = formatRationalDisplay(
    modMul.numerator,
    modMul.denominator
  )
  const grossMarginAtoms =
    result.margin?.gross_margin_atoms !== null &&
    result.margin?.gross_margin_atoms !== undefined
      ? BigInt(result.margin.gross_margin_atoms)
      : null
  const isNegative =
    Boolean(result.margin?.is_negative_margin) ||
    (grossMarginAtoms !== null && grossMarginAtoms < 0n)
  const isBreakEven = !isNegative && grossMarginAtoms === 0n
  const hasPositiveMargin =
    !isNegative && grossMarginAtoms !== null && grossMarginAtoms > 0n
  const supplierFxApplied = Boolean(result.margin?.supplier_fx_applied)
  const supplierFxRateText = formatFxRateText(result.margin?.supplier_fx_rate)
  const convertedSupplierAtoms =
    result.margin?.supplier_cost_in_customer_currency_atoms ??
    (supplierFxApplied ? result.margin?.normalized_supplier_atoms : null) ??
    null

  return (
    <div className='space-y-5'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
          试算结果 ·{' '}
          <span className='font-mono-tabular text-[13px] font-medium text-[var(--text-secondary)]'>
            {formatDateTime(result.rated_at, true)}
          </span>
        </h2>
        {isNegative ? (
          <Badge variant='destructive' className='gap-1 font-semibold'>
            <AlertTriangle className='size-3.5' /> 负毛利警告
          </Badge>
        ) : isBreakEven ? (
          <Badge variant='warning' className='gap-1 font-semibold'>
            <Scale className='size-3.5' /> 保本 (0.00%)
          </Badge>
        ) : hasPositiveMargin ? (
          <Badge variant='success' className='gap-1 font-semibold'>
            <CheckCircle2 className='size-3.5' /> 正毛利安全
          </Badge>
        ) : null}
      </div>

      <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
        <div className='rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
          <div className='text-[12px] font-medium text-[var(--text-muted)]'>
            客户应收（{result.customer.currency}）
          </div>
          <div className='font-kpi-tabular mt-1.5 text-[22px] leading-tight font-bold whitespace-nowrap text-[var(--text-primary)]'>
            {formatCurrencyAtoms(
              result.customer.total_atoms,
              result.customer.currency,
              { registry }
            )}
          </div>
          <div className='font-mono-tabular mt-1 text-[11.5px] text-[var(--text-muted)]'>
            {result.customer.reservation_atoms
              ? `预扣估算：${formatCurrencyAtoms(result.customer.reservation_atoms, result.customer.currency, { registry })}`
              : `基础价卡币种：${result.customer.base_currency}`}
          </div>
        </div>

        <div className='rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
          <div className='text-[12px] font-medium text-[var(--text-muted)]'>
            上游成本（{result.supplier?.currency ?? '未配置'}）
          </div>
          <div className='font-kpi-tabular mt-1.5 text-[22px] leading-tight font-bold whitespace-nowrap text-[var(--text-secondary)]'>
            {result.supplier
              ? formatCurrencyAtoms(
                  result.supplier.total_atoms,
                  result.supplier.currency,
                  { registry }
                )
              : '未匹配上游价卡'}
          </div>
          <div className='font-mono-tabular mt-1 text-[11.5px] text-[var(--text-muted)]'>
            {supplierFxApplied && convertedSupplierAtoms
              ? `≈ ${formatCurrencyAtoms(convertedSupplierAtoms, result.customer.currency, { registry })}`
              : result.margin?.supplier_usd_atoms &&
                  result.supplier?.currency !== 'USD'
                ? `折合 USD：${formatCurrencyAtoms(result.margin.supplier_usd_atoms, 'USD', { registry })}`
                : result.supplier
                  ? `基础价卡币种：${result.supplier.base_currency}`
                  : '仅展示客户侧计费结果'}
          </div>
        </div>

        <div
          className={cn(
            'rounded-xl border p-4',
            isNegative
              ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]'
              : isBreakEven
                ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)]'
                : hasPositiveMargin
                  ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]'
          )}
        >
          <div
            className={cn(
              'text-[12px] font-medium',
              isNegative
                ? 'text-[var(--status-danger)]'
                : isBreakEven
                  ? 'text-[var(--status-warning)]'
                  : hasPositiveMargin
                    ? 'text-[var(--status-success)]'
                    : 'text-[var(--text-muted)]'
            )}
          >
            预计毛利 / 毛利率
          </div>
          <div
            className={cn(
              'font-kpi-tabular mt-1.5 text-[22px] leading-tight font-bold whitespace-nowrap',
              isNegative
                ? 'text-[var(--status-danger)]'
                : isBreakEven
                  ? 'text-[var(--status-warning)]'
                  : hasPositiveMargin
                    ? 'text-[var(--status-success)]'
                    : 'text-[var(--text-primary)]'
            )}
          >
            {result.margin?.gross_margin_atoms !== null &&
            result.margin?.gross_margin_atoms !== undefined
              ? formatCurrencyAtoms(
                  result.margin.gross_margin_atoms,
                  result.margin.customer_currency,
                  { showSign: true, registry }
                )
              : '不可比较'}
          </div>
          <div
            className={cn(
              'font-mono-tabular mt-1 text-[11.5px] font-semibold',
              isNegative
                ? 'text-[var(--status-danger)]'
                : isBreakEven
                  ? 'text-[var(--status-warning)]'
                  : hasPositiveMargin
                    ? 'text-[var(--status-success)]'
                    : 'font-normal text-[var(--text-muted)]'
            )}
          >
            {result.margin?.margin_bps !== null &&
            result.margin?.margin_bps !== undefined
              ? `毛利率 ${(Number(result.margin.margin_bps) / 100).toFixed(2)}%`
              : (result.margin?.reason ?? '缺少可比汇率或上游价卡')}
          </div>
        </div>

        <div className='rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] p-4'>
          <div className='text-[12px] font-medium text-[var(--brand-on-soft)]'>
            调价规则倍率
          </div>
          <div className='font-kpi-tabular mt-1.5 text-[22px] leading-tight font-bold whitespace-nowrap text-[var(--brand-on-soft)]'>
            {modMulDisplay.decimal}x
          </div>
          <div className='font-mono-tabular mt-1 text-[11.5px] text-[var(--brand-on-soft)] opacity-90'>
            {result.customer.fx_rate
              ? `FX 汇率：${formatRationalDisplay(result.customer.fx_rate.numerator, result.customer.fx_rate.denominator).decimal}（${result.customer.base_currency} → ${result.customer.currency}）`
              : supplierFxApplied && result.supplier
                ? supplierFxRateText
                  ? `上游成本折算：${supplierFxRateText}（${result.supplier.currency} → ${result.customer.currency}）`
                  : `上游成本折算（${result.supplier.currency} → ${result.customer.currency}）`
                : `精确分数 ${modMulDisplay.fraction} · 同币种直算`}
          </div>
        </div>
      </div>

      {isNegative && (
        <Alert variant='destructive'>
          <AlertTriangle className='size-4' />
          <AlertTitle>负毛利告警</AlertTitle>
          <AlertDescription className='text-[12px]'>
            当前条件下客户应收低于上游成本，每笔调用将产生亏损；请检查峰谷折扣、客户覆盖或基础价卡。
          </AlertDescription>
        </Alert>
      )}

      <div className='space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
        <p className='text-[12px] font-semibold text-[var(--text-secondary)]'>
          生效调价链路 (Applied Modifiers Chain)
        </p>
        {result.customer.applied_modifiers.length === 0 ? (
          <p className='text-[12px] text-[var(--text-muted)]'>
            客户侧未命中峰谷或定向调价规则，按标准价卡 1.0x 计费。
          </p>
        ) : (
          <div className='flex flex-wrap items-center gap-2 text-[12px]'>
            {result.customer.applied_modifiers.map((mod, idx) => (
              <Fragment key={mod.id}>
                {idx > 0 && (
                  <span className='font-mono-tabular font-bold text-[var(--text-muted)]'>
                    ×
                  </span>
                )}
                <span className='inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-medium text-[var(--text-primary)]'>
                  <StatusBadge domain='modifierLayer' value={mod.layer} />
                  <span>
                    {mod.name ??
                      (mod.kind === 'EXACT_RATE_CARD'
                        ? '客户专属价卡覆盖'
                        : '客户专属折扣覆盖')}
                  </span>
                  {mod.multiplier && (
                    <span className='font-mono-tabular font-semibold text-[var(--brand-text)]'>
                      {
                        formatRationalDisplay(
                          mod.multiplier.numerator,
                          mod.multiplier.denominator
                        ).decimal
                      }
                      x
                    </span>
                  )}
                </span>
              </Fragment>
            ))}
            <span className='font-mono-tabular font-bold text-[var(--text-muted)]'>
              =
            </span>
            <span className='font-mono-tabular rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3 py-1.5 font-bold text-[var(--brand-on-soft)]'>
              {modMulDisplay.decimal}x
            </span>
          </div>
        )}
      </div>

      <div className='space-y-2'>
        <p className='text-[13px] font-semibold text-[var(--text-primary)]'>
          逐维度费用明细（客户侧 · {result.customer.currency}）
        </p>
        {result.customer.components.length === 0 ? (
          <p className='text-[12px] text-[var(--text-muted)]'>无计费明细项。</p>
        ) : (
          <div className='overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>计费维度</TableHead>
                  <TableHead>计价曲线</TableHead>
                  <TableHead className='text-right'>原始用量</TableHead>
                  <TableHead className='text-right'>量化后用量</TableHead>
                  <TableHead className='text-right'>费用贡献</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.customer.components.map((comp, idx) => (
                  <TableRow key={`${comp.dimension}-${idx}`} className='h-12'>
                    <TableCell className='text-[12.5px] font-medium whitespace-nowrap'>
                      {dimensionLabel(comp.dimension)}
                      <span className='font-mono-tabular ml-1.5 text-[11px] text-[var(--text-muted)]'>
                        ({comp.dimension})
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant='outline'
                        className='font-mono-tabular text-[10.5px]'
                      >
                        {comp.curve}
                      </Badge>
                    </TableCell>
                    <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                      {comp.raw_quantity}
                    </TableCell>
                    <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                      {comp.quantized_quantity}
                    </TableCell>
                    <TableCell className='font-mono-tabular text-right text-[12.5px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                      {formatCurrencyAtoms(
                        ceilAtomsFromRational(comp.numerator, comp.denominator),
                        result.customer.currency,
                        { registry }
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow className='bg-[var(--bg-surface-subtle)]'>
                  <TableCell
                    colSpan={4}
                    className='text-[12.5px] font-semibold text-[var(--text-secondary)]'
                  >
                    <span>客户应收合计（{result.customer.currency}）</span>
                    {result.customer.clamped_by === 'MIN_CHARGE' && (
                      <Badge variant='info' className='ml-2 text-[10.5px]'>
                        已触发最低收费保护
                      </Badge>
                    )}
                    {result.customer.clamped_by === 'MAX_CHARGE' && (
                      <Badge variant='warning' className='ml-2 text-[10.5px]'>
                        已触发最高封顶限制
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className='font-mono-tabular text-right text-[13px] font-bold whitespace-nowrap text-[var(--text-primary)]'>
                    {formatCurrencyAtoms(
                      result.customer.total_atoms,
                      result.customer.currency,
                      { registry }
                    )}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  )
}
