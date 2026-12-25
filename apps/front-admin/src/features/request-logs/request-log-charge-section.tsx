import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { JsonView } from '@gateway/console-ui/display/json-view'
import {
  SplitBar,
  type SplitBarSegment,
} from '@gateway/console-ui/display/split-bar'
import {
  formatCurrencyAtoms,
  resolveSettlementCurrency,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
import { RotateCcw } from 'lucide-react'
import { type AdminUsageCharge } from '@/api/observability'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

export function RequestLogChargeSection({
  charge,
  onRefund,
}: {
  charge: AdminUsageCharge | null
  onRefund: (charge: AdminUsageCharge) => void
}) {
  const { registry } = useCurrencies()
  const refundableAtoms = charge
    ? BigInt(charge.customer_cost_atoms) - BigInt(charge.refunded_atoms)
    : 0n

  const splitSegments: SplitBarSegment[] = charge
    ? (() => {
        const curr = resolveSettlementCurrency(charge.customer_currency)
        return [
          {
            key: 'sub',
            label: '套餐',
            amount: Number(BigInt(charge.sub_deducted_atoms)),
            displayValue: formatCurrencyAtoms(charge.sub_deducted_atoms, curr, {
              registry,
            }),
            color: 'var(--chart-series-1)',
          },
          {
            key: 'grant',
            label: '赠金',
            amount: Number(BigInt(charge.grant_deducted_atoms)),
            displayValue: formatCurrencyAtoms(
              charge.grant_deducted_atoms,
              curr,
              { registry }
            ),
            color: 'var(--chart-series-2)',
          },
          {
            key: 'cash',
            label: '现金',
            amount: Number(BigInt(charge.cash_deducted_atoms)),
            displayValue: formatCurrencyAtoms(
              charge.cash_deducted_atoms,
              curr,
              { registry }
            ),
            color: 'var(--chart-series-3)',
          },
        ]
      })()
    : []

  return (
    <>
      <section className='token-card space-y-4 p-4'>
        <div className='flex items-start justify-between gap-3'>
          <div className='min-w-0 space-y-1'>
            <div className='flex items-center gap-2'>
              <h3 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                关联计费账单
              </h3>
              {charge && (
                <StatusBadge
                  domain='usageChargeStatus'
                  value={charge.status}
                  dot
                />
              )}
            </div>
            {charge && (
              <CopyableText
                value={charge.id}
                className='text-[11.5px] text-[var(--text-muted)]'
              />
            )}
          </div>
          {charge && refundableAtoms > 0n && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              className='border-[var(--brand-border)] text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
              onClick={() => onRefund(charge)}
            >
              <RotateCcw className='size-3.5' /> 单笔退款
            </Button>
          )}
        </div>

        {charge ? (
          <div className='space-y-4'>
            <div className='token-well grid grid-cols-2 gap-3 p-3 sm:grid-cols-4'>
              <div>
                <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                  输入 Token
                </div>
                <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                  {Number(charge.input_tokens).toLocaleString()}
                </div>
              </div>
              <div>
                <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                  输出 Token
                </div>
                <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                  {Number(charge.output_tokens).toLocaleString()}
                </div>
              </div>
              <div>
                <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                  缓存命中
                </div>
                <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                  {Number(charge.cache_read_tokens).toLocaleString()}
                </div>
              </div>
              <div>
                <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                  思考 Token
                </div>
                <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                  {Number(charge.reasoning_tokens).toLocaleString()}
                </div>
              </div>
            </div>

            <div className='space-y-2'>
              <div className='flex flex-wrap items-center justify-between gap-2 text-[12.5px]'>
                <span className='font-medium text-[var(--text-secondary)]'>
                  扣费构成{' '}
                  <Amount
                    atoms={charge.customer_cost_atoms}
                    currency={charge.customer_currency}
                    registry={registry}
                    className='font-semibold text-[var(--text-primary)]'
                  />
                  {BigInt(charge.refunded_atoms) > 0n && (
                    <span className='ml-2 text-[11.5px] text-[var(--status-warning)]'>
                      已退{' '}
                      <Amount
                        atoms={charge.refunded_atoms}
                        currency={charge.customer_currency}
                        registry={registry}
                      />
                    </span>
                  )}
                </span>
                <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                  上游成本{' '}
                  <Amount
                    atoms={charge.supplier_cost_usd_atoms}
                    currency='USD'
                    registry={registry}
                    className='font-semibold text-[var(--text-primary)]'
                  />
                  {charge.customer_currency === 'USD' &&
                    (() => {
                      const marginAtoms =
                        BigInt(charge.customer_cost_atoms) -
                        BigInt(charge.refunded_atoms) -
                        BigInt(charge.supplier_cost_usd_atoms)
                      return (
                        <>
                          {' · 毛利 '}
                          <Amount
                            atoms={marginAtoms}
                            currency='USD'
                            showSign
                            registry={registry}
                            className={cn(
                              'font-semibold',
                              marginAtoms >= 0n
                                ? 'text-[var(--status-success)]'
                                : 'text-[var(--status-danger)]'
                            )}
                          />
                        </>
                      )
                    })()}
                  {BigInt(charge.subsidy_atoms) > 0n && (
                    <>
                      {' · 补贴 '}
                      <Amount
                        atoms={charge.subsidy_atoms}
                        currency={charge.customer_currency}
                        registry={registry}
                        className='font-semibold text-[var(--status-warning)]'
                      />
                    </>
                  )}
                </span>
              </div>
              <SplitBar segments={splitSegments} />
            </div>
          </div>
        ) : (
          <p className='text-[12.5px] text-[var(--text-muted)]'>
            该请求未产生计费账单记录。
          </p>
        )}
      </section>

      {charge?.pricing_snapshot && (
        <section className='space-y-2'>
          <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
            计费快照{' '}
            <span className='font-mono-tabular text-[12px] font-normal text-[var(--text-muted)]'>
              pricing_snapshot
            </span>
          </h3>
          <JsonView title='pricing_snapshot' value={charge.pricing_snapshot} />
        </section>
      )}
    </>
  )
}
