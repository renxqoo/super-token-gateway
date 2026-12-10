import { useMemo } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowRightLeft, PiggyBank, Scale } from 'lucide-react'
import { type SummaryCurrency } from '@/api/finance'
import { billingUnitLabel } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import {
  buildCashflowStructure,
  buildProfitWaterfall,
  formatSignedPercent,
  formatSmallRatioLabel,
} from './overview-metrics'

function PoolRow({
  label,
  atoms,
  currency,
  barPct,
  barClass,
  pending,
}: {
  label: string
  atoms: string | null
  currency: string
  barPct: number
  barClass: string
  pending?: boolean
}) {
  return (
    <div className='space-y-1'>
      <div className='flex items-center justify-between gap-2 text-xs'>
        <span className='text-muted-foreground'>{label}</span>
        <span className='font-mono font-medium tabular-nums'>
          {pending ? (
            <span className='text-amber-700 dark:text-amber-400'>待折算</span>
          ) : (
            <Amount atoms={atoms} currency={currency} compact />
          )}
        </span>
      </div>
      <div className='h-2 w-full overflow-hidden rounded-full bg-muted'>
        {pending ? (
          <div className='h-full w-full rounded-full border border-dashed border-amber-500/50 bg-amber-500/10' />
        ) : (
          <div
            className={cn('h-full rounded-full transition-all', barClass)}
            style={{ width: `${Math.min(100, Math.max(0, barPct))}%` }}
          />
        )}
      </div>
    </div>
  )
}

export function CashflowAnalytics({ summary }: { summary: SummaryCurrency }) {
  const { currency } = summary
  const unit = billingUnitLabel(currency)
  const profit = useMemo(() => buildProfitWaterfall(summary), [summary])
  const cashflow = useMemo(() => buildCashflowStructure(summary), [summary])

  const amountOf = (atoms: string | null) => (
    <Amount
      atoms={atoms}
      currency={currency}
      compact
      className='whitespace-normal'
    />
  )

  return (
    <div className='grid gap-4 lg:grid-cols-2'>
      <Card className='flex flex-col'>
        <CardHeader className='pb-2'>
          <div className='flex items-center justify-between gap-2'>
            <CardTitle className='flex items-center gap-2 text-base'>
              <Scale className='size-4 text-chart-1' />
              <span>盈利构成与回款质量</span>
            </CardTitle>
            <div className='flex items-center gap-1.5'>
              {profit.hasPendingFx && (
                <Badge
                  variant='outline'
                  className='border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300'
                >
                  含待折算项
                </Badge>
              )}
              {profit.marginRate !== null ? (
                <Badge
                  variant={profit.marginRate < 0 ? 'destructive' : 'secondary'}
                  className={cn(
                    'font-mono text-[11px] tabular-nums',
                    profit.marginRate >= 0 &&
                      'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                  )}
                >
                  毛利率 {formatSignedPercent(profit.marginRate, 1)}
                </Badge>
              ) : (
                <Badge variant='outline' className='text-[11px]'>
                  {unit}
                </Badge>
              )}
            </div>
          </div>
          <CardDescription>
            净收入 = 上游成本 + 毛利，直观查看盈利占比与客户回款（单位 {unit}）
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-1 flex-col justify-between gap-4'>
          <div
            role='img'
            aria-label={`收支与盈利结构图（${unit}）`}
            className='space-y-4'
          >
            <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/25 px-3.5 py-2.5 text-xs'>
              <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
                <span className='text-muted-foreground'>
                  客户账单{' '}
                  <Amount
                    atoms={profit.billedAtoms}
                    currency={currency}
                    compact
                    className='font-mono font-semibold text-foreground'
                  />
                </span>
                {profit.hasRefund ? (
                  <>
                    <span className='text-muted-foreground'>−</span>
                    <span className='text-amber-700 dark:text-amber-400'>
                      退款{' '}
                      <Amount
                        atoms={profit.refundedAtoms}
                        currency={currency}
                        compact
                        className='font-mono font-semibold'
                      />
                      {profit.refundRate !== null &&
                        `（${profit.refundRate.toFixed(1)}%）`}
                    </span>
                    <span className='text-muted-foreground'>=</span>
                  </>
                ) : (
                  <span className='rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300'>
                    零退款
                  </span>
                )}
              </div>
              <span className='text-muted-foreground'>
                净收入{' '}
                <Amount
                  atoms={profit.netAtoms}
                  currency={currency}
                  compact
                  className='font-mono text-sm font-bold text-foreground'
                />
              </span>
            </div>

            <div className='space-y-2.5'>
              <div className='flex items-center justify-between text-xs'>
                <span className='font-medium text-foreground'>
                  净收入盈利拆分
                </span>
                <span className='text-muted-foreground'>
                  {profit.hasPendingFx
                    ? '补齐汇率后自动呈现成本与毛利占比'
                    : profit.marginNegative
                      ? '上游成本已超过净收入（毛利倒挂）'
                      : '灰段为上游成本，绿段为平台毛利'}
                </span>
              </div>

              <div className='flex h-7 w-full overflow-hidden rounded-lg bg-muted/70'>
                {profit.hasPendingFx ? (
                  <div className='flex h-full w-full items-center justify-center rounded-lg border border-dashed border-chart-1/60 bg-chart-1/12 font-mono text-xs text-muted-foreground'>
                    净收入已入账 · 上游成本与毛利待折算
                  </div>
                ) : !profit.hasNet && profit.costBarPct === 0 ? (
                  <div className='flex h-full w-full items-center justify-center text-xs text-muted-foreground'>
                    区间暂无收支流水
                  </div>
                ) : profit.marginNegative ? (
                  <>
                    {profit.netInLossBarPct > 0 && (
                      <div
                        className='flex h-full items-center justify-center overflow-hidden bg-slate-400/55 px-2 font-mono text-[11px] font-medium text-foreground dark:bg-slate-500/55'
                        style={{ width: `${profit.netInLossBarPct}%` }}
                      >
                        {profit.netInLossBarPct >= 24 && '净收入'}
                      </div>
                    )}
                    <div
                      className='text-destructive-foreground flex h-full items-center justify-center overflow-hidden bg-destructive/85 px-2 font-mono text-[11px] font-medium'
                      style={{ width: `${profit.lossBarPct}%` }}
                    >
                      {profit.lossBarPct >= 18 && '亏损'}
                    </div>
                  </>
                ) : (
                  <>
                    {profit.costBarPct > 0 && (
                      <div
                        className='flex h-full items-center justify-center overflow-hidden bg-slate-400/55 px-2 font-mono text-[11px] font-medium text-foreground transition-all dark:bg-slate-500/55'
                        style={{ width: `${profit.costBarPct}%` }}
                      >
                        {profit.costBarPct >= 20 &&
                          `成本 ${profit.costBarPct.toFixed(1)}%`}
                      </div>
                    )}
                    {profit.marginBarPct > 0 && (
                      <div
                        className='flex h-full items-center justify-center overflow-hidden bg-emerald-500/80 px-2 font-mono text-[11px] font-semibold text-white transition-all dark:bg-emerald-500/75'
                        style={{ width: `${profit.marginBarPct}%` }}
                      >
                        {profit.marginBarPct >= 20 &&
                          `毛利 ${profit.marginBarPct.toFixed(1)}%`}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className='grid grid-cols-2 gap-3'>
                <div className='rounded-lg border bg-card/80 px-3 py-2'>
                  <div className='flex items-center justify-between text-xs text-muted-foreground'>
                    <span className='inline-flex items-center gap-1.5'>
                      <span className='size-2 rounded-[2px] bg-slate-400/70 dark:bg-slate-500/70' />
                      上游成本
                    </span>
                    {profit.costRate !== null && (
                      <span className='font-mono tabular-nums'>
                        {profit.costRate.toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <div className='mt-1 font-mono text-sm font-semibold tabular-nums'>
                    {profit.costAtoms === null ? (
                      <span className='text-muted-foreground'>待折算</span>
                    ) : (
                      <Amount
                        atoms={profit.costAtoms}
                        currency={currency}
                        compact
                      />
                    )}
                  </div>
                </div>

                <div className='rounded-lg border bg-card/80 px-3 py-2'>
                  <div className='flex items-center justify-between text-xs text-muted-foreground'>
                    <span className='inline-flex items-center gap-1.5'>
                      <span
                        className={cn(
                          'size-2 rounded-[2px]',
                          profit.marginNegative
                            ? 'bg-destructive'
                            : 'bg-emerald-500'
                        )}
                      />
                      平台毛利
                    </span>
                    {profit.marginRate !== null && (
                      <span
                        className={cn(
                          'font-mono font-medium tabular-nums',
                          profit.marginNegative
                            ? 'text-destructive'
                            : 'text-emerald-600 dark:text-emerald-400'
                        )}
                      >
                        {formatSignedPercent(profit.marginRate, 1)}
                      </span>
                    )}
                  </div>
                  <div
                    className={cn(
                      'mt-1 font-mono text-sm font-semibold tabular-nums',
                      profit.marginAtoms !== null &&
                        (profit.marginNegative
                          ? 'text-destructive'
                          : 'text-emerald-600 dark:text-emerald-400')
                    )}
                  >
                    {profit.marginAtoms === null ? (
                      <span className='text-muted-foreground'>待折算</span>
                    ) : (
                      <Amount
                        atoms={profit.marginAtoms}
                        currency={currency}
                        compact
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className='space-y-2 rounded-lg bg-muted/40 p-3'>
            <div className='flex items-center justify-between text-xs'>
              <span className='font-medium text-foreground'>
                客户回款健康度
              </span>
              <span
                className={cn(
                  'font-mono text-[11px] tabular-nums',
                  profit.collection.hasDebt
                    ? 'font-semibold text-destructive'
                    : 'text-emerald-600 dark:text-emerald-400'
                )}
              >
                {profit.collection.hasVolume
                  ? profit.collection.hasDebt
                    ? `欠款占比 ${formatSmallRatioLabel(profit.collection.debtPct, profit.collection.hasDebt)}`
                    : '100% 已结清'
                  : '暂无扣费'}
              </span>
            </div>
            <div className='flex h-2 w-full overflow-hidden rounded-full bg-muted'>
              {profit.collection.hasVolume && (
                <>
                  <div
                    className='h-full bg-emerald-500 transition-all'
                    style={{ width: `${profit.collection.fundedBarPct}%` }}
                  />
                  {profit.collection.hasDebt && (
                    <div
                      className='h-full bg-destructive transition-all'
                      style={{ width: `${profit.collection.debtBarPct}%` }}
                    />
                  )}
                </>
              )}
            </div>
            <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
              <span>
                已支付：
                <Amount
                  atoms={profit.collection.fundedAtoms}
                  currency={currency}
                  compact
                  className='font-medium text-foreground'
                />
              </span>
              <span>
                欠款：
                <Amount
                  atoms={profit.collection.debtAtoms}
                  currency={currency}
                  compact
                  className={cn(
                    'font-medium',
                    profit.collection.hasDebt
                      ? 'text-destructive'
                      : 'text-foreground'
                  )}
                />
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className='flex flex-col'>
        <CardHeader className='pb-2'>
          <div className='flex items-center justify-between gap-2'>
            <CardTitle className='flex items-center gap-2 text-base'>
              <PiggyBank className='size-4 text-chart-2' />
              <span>资金蓄水池与补贴流向</span>
            </CardTitle>
            <div className='flex items-center gap-2'>
              {cashflow.hasPendingFx && (
                <Badge
                  variant='outline'
                  className='border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300'
                >
                  上游成本待折算
                </Badge>
              )}
              <Link
                to='/finance/reconciliation'
                search={{ tab: 'customer-statements', currency }}
                className='text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground'
              >
                查看对账单
              </Link>
            </div>
          </div>
          <CardDescription>
            客户侧与上游侧分别按各自量级对比入账与消耗，避免大额充值压扁小额消费（单位{' '}
            {unit}）
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-1 flex-col justify-between gap-4'>
          <div
            role='img'
            aria-label={`资金流入与消耗对比图（${unit}）`}
            className='space-y-3.5'
          >
            <div className='space-y-2.5 rounded-lg border bg-muted/25 p-3'>
              <div className='flex items-center justify-between text-xs'>
                <span className='font-medium text-foreground'>
                  {cashflow.isPoints
                    ? '客户侧积分池（实付 vs 赠送）'
                    : '客户侧资金池（现金 vs 赠金）'}
                </span>
                {cashflow.creditMix.hasCredit ? (
                  <span className='font-mono text-[11px] text-muted-foreground tabular-nums'>
                    实付{' '}
                    {formatSmallRatioLabel(
                      cashflow.creditMix.cashPct,
                      cashflow.creditMix.hasCash
                    )}{' '}
                    · 赠送{' '}
                    {formatSmallRatioLabel(
                      cashflow.creditMix.grantPct,
                      cashflow.creditMix.hasGrant
                    )}
                  </span>
                ) : (
                  <span className='text-[11px] text-muted-foreground'>
                    区间无入账
                  </span>
                )}
              </div>

              <div className='flex h-2.5 w-full overflow-hidden rounded-full bg-muted'>
                {cashflow.creditMix.hasCredit && (
                  <>
                    <div
                      className='h-full bg-chart-1 transition-all'
                      style={{ width: `${cashflow.creditMix.cashBarPct}%` }}
                    />
                    <div
                      className='h-full bg-chart-4 transition-all'
                      style={{ width: `${cashflow.creditMix.grantBarPct}%` }}
                    />
                  </>
                )}
              </div>

              <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
                <span className='inline-flex items-center gap-1.5'>
                  <span className='size-2 rounded-full bg-chart-1' />
                  {cashflow.creditMix.cashLabel}：
                  <Amount
                    atoms={cashflow.creditMix.cashAtoms}
                    currency={currency}
                    compact
                    className='font-medium text-foreground'
                  />
                </span>
                <span className='inline-flex items-center gap-1.5'>
                  <span className='size-2 rounded-full bg-chart-4' />
                  {cashflow.creditMix.grantLabel}：
                  <Amount
                    atoms={cashflow.creditMix.grantAtoms}
                    currency={currency}
                    compact
                    className='font-medium text-foreground'
                  />
                </span>
              </div>

              <div className='flex items-center justify-between border-t pt-2 text-xs text-muted-foreground'>
                <span>
                  同期客户净消费：
                  <Amount
                    atoms={cashflow.customerPool.consumeAtoms}
                    currency={currency}
                    compact
                    className='font-mono font-medium text-foreground'
                  />
                </span>
                {cashflow.customerPool.consumeRatioPct !== null && (
                  <span className='font-mono text-[11px] tabular-nums'>
                    消费 / 入账{' '}
                    {formatSmallRatioLabel(
                      cashflow.customerPool.consumeRatioPct,
                      cashflow.customerPool.hasConsume
                    )}
                  </span>
                )}
              </div>
            </div>

            <div className='space-y-2.5 rounded-lg border bg-muted/25 p-3'>
              <div className='flex items-center justify-between text-xs'>
                <span className='font-medium text-foreground'>
                  上游侧资金池（充值 vs 成本消耗）
                </span>
                {cashflow.supplierPool.burnRatioPct !== null && (
                  <span className='font-mono text-[11px] text-muted-foreground tabular-nums'>
                    消耗 / 充值{' '}
                    {formatSmallRatioLabel(
                      cashflow.supplierPool.burnRatioPct,
                      cashflow.supplierPool.hasCost
                    )}
                  </span>
                )}
              </div>

              <PoolRow
                label='上游充值'
                atoms={cashflow.supplierPool.rechargeAtoms}
                currency={currency}
                barPct={cashflow.supplierPool.rechargeBarPct}
                barClass='bg-chart-2'
              />
              <PoolRow
                label='上游成本消耗'
                atoms={cashflow.supplierPool.costAtoms}
                currency={currency}
                barPct={cashflow.supplierPool.costBarPct}
                barClass='bg-slate-400/75 dark:bg-slate-500/75'
                pending={cashflow.supplierPool.pendingFx}
              />
            </div>
          </div>

          <div className='space-y-2 border-t pt-2.5'>
            <div className='flex flex-wrap items-center gap-3 text-xs text-muted-foreground'>
              <span className='inline-flex items-center gap-1'>
                <ArrowRightLeft className='size-3' />
                调账净额：
              </span>
              {cashflow.adjustments.map((adj) => (
                <span key={adj.key}>
                  {adj.label}{' '}
                  <Amount
                    atoms={adj.atoms}
                    currency={currency}
                    compact
                    className={cn(
                      'font-medium',
                      adj.nonZero ? 'text-foreground' : 'text-muted-foreground'
                    )}
                  />
                </span>
              ))}
            </div>

            <details className='text-xs'>
              <summary className='cursor-pointer text-muted-foreground transition-colors hover:text-foreground'>
                查看资金汇总精确明细（9 项）
              </summary>
              <div className='mt-3'>
                <DetailList
                  className='sm:grid-cols-3'
                  items={[
                    {
                      label: '客户账单',
                      value: amountOf(summary.customer_billed_atoms),
                    },
                    {
                      label: '客户退款',
                      value: amountOf(summary.customer_refunded_atoms),
                    },
                    {
                      label: '客户已支付',
                      value: amountOf(summary.customer_funded_atoms),
                    },
                    {
                      label: '客户欠款',
                      value: amountOf(summary.customer_debt_atoms),
                    },
                    {
                      label: cashflow.creditMix.cashLabel,
                      value: amountOf(summary.cash_topup_atoms),
                    },
                    {
                      label: cashflow.creditMix.grantLabel,
                      value: amountOf(summary.grant_issued_atoms),
                    },
                    {
                      label: cashflow.adjustments[0]!.label,
                      value: amountOf(summary.customer_adjustment_net_atoms),
                    },
                    {
                      label: '上游充值',
                      value: amountOf(summary.supplier_recharge_atoms),
                    },
                    {
                      label: '上游调账净额',
                      value: amountOf(summary.supplier_adjustment_net_atoms),
                    },
                  ]}
                />
              </div>
            </details>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
