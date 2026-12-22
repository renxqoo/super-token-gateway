import { AlertTriangle, Calculator } from 'lucide-react'
import {
  type SimulatePricingResponse,
  type SimulatedSideResult,
} from '@/api/pricing'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms, type CurrencyRegistry } from '@/lib/money'
import { dimensionLabel, formatRationalDisplay } from '@/lib/pricing'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'

function ceilAtomsFromRational(numStr: string, denStr: string): string {
  const num = BigInt(numStr)
  const den = BigInt(denStr)
  if (num <= 0n || den <= 0n) return '0'
  return ((num + den - 1n) / den).toString()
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

  return (
    <div className='space-y-4 border-t pt-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex items-center gap-2 text-sm font-semibold'>
          <Calculator className='size-4 text-primary' />
          <span>试算结果</span>
          <span className='font-mono text-xs font-normal text-muted-foreground'>
            计费时间：{formatDateTime(result.rated_at, true)}
          </span>
        </div>
        {result.margin?.is_negative_margin && (
          <Badge variant='destructive' className='gap-1'>
            <AlertTriangle className='size-3.5' /> 负毛利警告
          </Badge>
        )}
      </div>

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <StatCard
          label={`客户应收（${result.customer.currency}）`}
          value={formatCurrencyAtoms(
            result.customer.total_atoms,
            result.customer.currency,
            { registry }
          )}
          hint={
            result.customer.reservation_atoms
              ? `预扣估算：${formatCurrencyAtoms(result.customer.reservation_atoms, result.customer.currency, { registry })}`
              : `基础价卡币种：${result.customer.base_currency}`
          }
        />
        <StatCard
          label={`上游成本（${result.supplier?.currency ?? '未配置'}）`}
          value={
            result.supplier
              ? formatCurrencyAtoms(
                  result.supplier.total_atoms,
                  result.supplier.currency,
                  { registry }
                )
              : '未匹配上游价卡'
          }
          hint={
            result.margin?.supplier_usd_atoms &&
            result.supplier?.currency !== 'USD'
              ? `折合 USD：${formatCurrencyAtoms(result.margin.supplier_usd_atoms, 'USD', { registry })}`
              : result.supplier
                ? `基础价卡币种：${result.supplier.base_currency}`
                : undefined
          }
        />
        <StatCard
          label='预计毛利 / 毛利率'
          value={
            result.margin?.gross_margin_atoms ? (
              <span
                className={
                  result.margin.is_negative_margin
                    ? 'text-destructive'
                    : undefined
                }
              >
                {formatCurrencyAtoms(
                  result.margin.gross_margin_atoms,
                  result.margin.customer_currency,
                  { showSign: true, registry }
                )}
              </span>
            ) : (
              '不可比较'
            )
          }
          hint={
            result.margin?.margin_bps
              ? `毛利率 ${(Number(result.margin.margin_bps) / 100).toFixed(2)}%`
              : (result.margin?.reason ?? '缺少可比汇率或上游价卡')
          }
        />
        <StatCard
          label='调价规则倍率'
          value={`${modMulDisplay.decimal}x`}
          hint={
            result.customer.fx_rate
              ? `FX 汇率：${formatRationalDisplay(result.customer.fx_rate.numerator, result.customer.fx_rate.denominator).decimal}（${result.customer.base_currency} → ${result.customer.currency}）`
              : '同币种直算（无 FX 折算）'
          }
        />
      </div>

      {result.margin?.is_negative_margin && (
        <Alert variant='destructive'>
          <AlertTriangle className='size-4' />
          <AlertTitle>负毛利告警</AlertTitle>
          <AlertDescription className='text-xs'>
            当前条件下客户应收低于上游成本，每笔调用将产生亏损；请检查峰谷折扣、客户覆盖或基础价卡。
          </AlertDescription>
        </Alert>
      )}

      <div className='space-y-2'>
        <p className='text-xs font-semibold'>
          命中调价规则（Applied Modifiers）
        </p>
        {result.customer.applied_modifiers.length === 0 ? (
          <p className='text-xs text-muted-foreground'>
            客户侧未命中峰谷或定向调价规则，按标准价卡 1.0x 计费。
          </p>
        ) : (
          <div className='flex flex-wrap gap-2'>
            {result.customer.applied_modifiers.map((mod) => (
              <div
                key={mod.id}
                className='flex items-center gap-1.5 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs'
              >
                <StatusBadge domain='modifierLayer' value={mod.layer} />
                <span className='font-medium'>{mod.name ?? mod.id}</span>
                {mod.multiplier && (
                  <Badge variant='secondary' className='font-mono text-[11px]'>
                    {
                      formatRationalDisplay(
                        mod.multiplier.numerator,
                        mod.multiplier.denominator
                      ).decimal
                    }
                    x
                  </Badge>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className='space-y-2'>
        <p className='text-xs font-semibold'>
          逐维度费用明细（客户侧 · {result.customer.currency}）
        </p>
        {result.customer.components.length === 0 ? (
          <p className='text-xs text-muted-foreground'>无计费明细项。</p>
        ) : (
          <div className='overflow-x-auto rounded-md border'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>计费维度</TableHead>
                  <TableHead>计价曲线</TableHead>
                  <TableHead>原始用量</TableHead>
                  <TableHead>量化后用量</TableHead>
                  <TableHead className='text-right'>费用贡献</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.customer.components.map((comp, idx) => (
                  <TableRow key={`${comp.dimension}-${idx}`}>
                    <TableCell className='text-xs font-medium'>
                      {dimensionLabel(comp.dimension)}
                      <span className='ml-1.5 font-mono text-[11px] text-muted-foreground'>
                        ({comp.dimension})
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant='outline'
                        className='font-mono text-[10px]'
                      >
                        {comp.curve}
                      </Badge>
                    </TableCell>
                    <TableCell className='font-mono text-xs tabular-nums'>
                      {comp.raw_quantity}
                    </TableCell>
                    <TableCell className='font-mono text-xs tabular-nums'>
                      {comp.quantized_quantity}
                    </TableCell>
                    <TableCell className='text-right font-mono text-xs tabular-nums'>
                      {formatCurrencyAtoms(
                        ceilAtomsFromRational(comp.numerator, comp.denominator),
                        result.customer.currency,
                        { registry }
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  )
}
