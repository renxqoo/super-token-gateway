import { type Dimension } from '@gateway/ai/values'
import {
  currencyBadgeLabel,
  formatCurrencyAtoms,
  formatPerMillionRate,
  formatPerUnitRate,
  parseRatePerMillionNumber,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  type FormulaSpec,
  type Rational,
  type SettlementCurrency,
} from '@gateway/kernel'
import { type PublicRateCardView } from '@/api/marketplace'
import {
  basisLabels,
  dimensionLabel,
  formatAtomRationalRate,
  formatQuantizer,
  operationLabel,
} from './model-pricing-format'
import {
  RateCardCliffTable,
  RateCardMatrixTable,
  RateCardProgressiveSection,
} from './rate-card-tables'

function formatFormulaSummaryRate(
  raw: string,
  unitLabel: string | undefined,
  currency: string,
  currencies?: CurrencyCatalog
): string {
  const unit = unitLabel?.trim() || '1M'
  if (parseRatePerMillionNumber(raw) === null) return raw
  return unit === '1M'
    ? formatPerMillionRate(raw, currency, currencies)
    : formatPerUnitRate(raw, currency, unit, currencies)
}

function RateCardFormulaSection({
  formula,
  currency,
  currencies,
}: {
  formula: FormulaSpec
  currency: string
  currencies?: CurrencyCatalog
}) {
  const summary = formula.display_summary
  return (
    <div className='space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3 text-xs'>
      {(summary?.prompt || summary?.completion || summary?.unit_label) && (
        <div className='space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5'>
          {summary.prompt && (
            <div className='flex items-baseline justify-between gap-2'>
              <span className='text-[var(--text-muted)]'>参考输入单价</span>
              <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                {formatFormulaSummaryRate(
                  summary.prompt,
                  summary.unit_label,
                  currency,
                  currencies
                )}
              </span>
            </div>
          )}
          {summary.completion && (
            <div className='flex items-baseline justify-between gap-2'>
              <span className='text-[var(--text-muted)]'>参考输出单价</span>
              <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                {formatFormulaSummaryRate(
                  summary.completion,
                  summary.unit_label,
                  currency,
                  currencies
                )}
              </span>
            </div>
          )}
          {summary.unit_label && (
            <div className='flex items-baseline justify-between gap-2'>
              <span className='text-[var(--text-muted)]'>计费单位</span>
              <span className='font-medium text-[var(--text-primary)]'>
                {summary.unit_label}
              </span>
            </div>
          )}
        </div>
      )}
      {formula.mode === 'cost_plus' ? (
        <p className='text-[var(--text-secondary)]'>
          按上游实时成本与平台加成规则动态核算，最终费用以实际结算账单为准。
        </p>
      ) : (
        <div className='space-y-2'>
          <p className='text-[var(--text-secondary)]'>
            按自定义公式实时计费，实际费用按请求参数与用量结算（结算币种：
            {currency}）。
          </p>
          <details className='rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2'>
            <summary className='cursor-pointer text-[12px] font-medium text-[var(--text-secondary)] select-none hover:text-[var(--text-primary)]'>
              查看计费公式源码
            </summary>
            <pre className='mt-2 overflow-x-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-[var(--text-primary)]'>
              {formula.expr}
            </pre>
          </details>
        </div>
      )}
    </div>
  )
}

export function RateCardBlock({
  card,
  orgCurrency,
  currencies,
  isPersonal,
}: {
  card: PublicRateCardView
  orgCurrency: SettlementCurrency
  currencies?: CurrencyCatalog
  isPersonal?: boolean
}) {
  const spec = card.pricing_spec
  const baseRateEntries = Object.entries(card.rates).filter(
    (entry): entry is [Dimension, Rational] => entry[1] !== undefined
  )
  const matrix = spec.matrix ?? []
  const progressiveEntries = Object.entries(spec.progressive ?? {}).filter(
    ([, bands]) => bands && bands.length > 0
  )
  const cardQuantizerEntries = Object.entries(spec.quantizers ?? {}).filter(
    ([, q]) => Boolean(q?.min_units || q?.step)
  )

  return (
    <div
      data-testid={`rate-card-${card.id}`}
      className='space-y-3 rounded-lg border p-3.5 wrap-anywhere'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-sm font-semibold'>
            {operationLabel(card.operation)}
          </span>
          <Badge variant='outline' className='font-mono text-[11px]'>
            {currencyBadgeLabel(card.currency, currencies)}
          </Badge>
          {card.currency === orgCurrency && (
            <Badge variant='secondary' className='text-[10px]'>
              {isPersonal ? '匹配当前账户币种' : '匹配当前组织币种'}
            </Badge>
          )}
          {spec.formula && (
            <Badge variant='brand' className='text-[10px]'>
              {spec.formula.mode === 'cost_plus' ? '成本加成公式' : '公式计价'}
            </Badge>
          )}
        </div>
        <div className='flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]'>
          <span>{basisLabels[card.basis]}</span>
          <span>·</span>
          <span className='font-mono'>v{card.version}</span>
        </div>
      </div>

      {spec.formula && (
        <RateCardFormulaSection
          formula={spec.formula}
          currency={card.currency}
          currencies={currencies}
        />
      )}

      {(baseRateEntries.length > 0 || spec.reasoning_rate) && (
        <div className='space-y-1.5 rounded-md bg-muted/30 p-2.5'>
          {baseRateEntries.map(([dim, rate]) => {
            const qText = formatQuantizer(spec.quantizers?.[dim], dim)
            return (
              <div
                key={dim}
                className='flex flex-wrap items-baseline justify-between gap-2 text-xs'
              >
                <span className='inline-flex items-center gap-1.5 text-muted-foreground'>
                  <span>{dimensionLabel(dim)}</span>
                  {qText && (
                    <Badge variant='outline' className='h-4 px-1 text-[10px]'>
                      {qText}
                    </Badge>
                  )}
                </span>
                <span className='font-mono font-medium'>
                  {formatAtomRationalRate(rate, dim, card.currency, currencies)}
                </span>
              </div>
            )
          })}
          {spec.reasoning_rate && (
            <div className='flex flex-wrap items-baseline justify-between gap-2 text-xs'>
              <span className='text-muted-foreground'>
                {dimensionLabel('reasoning_tokens')}
              </span>
              <span className='font-mono font-medium'>
                {formatAtomRationalRate(
                  spec.reasoning_rate,
                  'reasoning_tokens',
                  card.currency,
                  currencies
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {matrix.length > 0 && (
        <RateCardMatrixTable
          matrix={matrix}
          currency={card.currency}
          currencies={currencies}
        />
      )}

      {spec.cliff && (
        <RateCardCliffTable
          cliff={spec.cliff}
          currency={card.currency}
          currencies={currencies}
        />
      )}

      {progressiveEntries.length > 0 && (
        <RateCardProgressiveSection
          entries={progressiveEntries}
          currency={card.currency}
          currencies={currencies}
        />
      )}

      {(spec.min_charge_atoms ||
        spec.max_charge_atoms ||
        cardQuantizerEntries.length > 0) && (
        <div className='flex flex-wrap gap-1.5 border-t pt-2.5 text-xs'>
          {spec.min_charge_atoms && (
            <Badge variant='outline' className='font-mono text-[11px]'>
              单笔保底：
              {formatCurrencyAtoms(spec.min_charge_atoms, card.currency, {
                catalog: currencies,
              })}
            </Badge>
          )}
          {spec.max_charge_atoms && (
            <Badge variant='outline' className='font-mono text-[11px]'>
              单笔封顶：
              {formatCurrencyAtoms(spec.max_charge_atoms, card.currency, {
                catalog: currencies,
              })}
            </Badge>
          )}
          {cardQuantizerEntries.map(([dim, q]) => {
            const text = formatQuantizer(q, dim)
            if (!text) return null
            return (
              <Badge
                key={dim}
                variant='outline'
                className='font-mono text-[11px]'
              >
                {dimensionLabel(dim)}：{text}
              </Badge>
            )
          })}
        </div>
      )}
    </div>
  )
}
