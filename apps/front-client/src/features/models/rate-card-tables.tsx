import { type Dimension } from '@gateway/ai/values'
import {
  formatCurrencyAtoms,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import {
  type CliffRule,
  type MatrixEntry,
  type ProgressiveBand,
  type Rational,
} from '@gateway/kernel'
import { Layers } from 'lucide-react'
import {
  attrKeyLabel,
  dimensionLabel,
  formatAtomRationalRate,
  formatAttrValue,
  formatQuantizer,
} from './model-pricing-format'

function collectMatrixAttributeKeys(matrix: readonly MatrixEntry[]): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const entry of matrix) {
    for (const key of Object.keys(entry.match)) {
      if (!seen.has(key)) {
        seen.add(key)
        keys.push(key)
      }
    }
  }
  return keys
}

function RatePairsCell({
  rates,
  reasoningRate,
  currency,
  currencies,
}: {
  rates: Partial<Record<Dimension, Rational>>
  reasoningRate: Rational | undefined
  currency: string
  currencies?: CurrencyCatalog
}) {
  const entries = Object.entries(rates).filter(
    (entry): entry is [Dimension, Rational] => entry[1] !== undefined
  )
  return (
    <div className='space-y-1'>
      {entries.map(([dim, rate]) => (
        <div
          key={dim}
          className='flex flex-wrap items-baseline justify-between gap-2 text-xs'
        >
          <span className='text-muted-foreground'>{dimensionLabel(dim)}</span>
          <span className='font-mono font-medium'>
            {formatAtomRationalRate(rate, dim, currency, currencies)}
          </span>
        </div>
      ))}
      {reasoningRate && (
        <div className='flex flex-wrap items-baseline justify-between gap-2 text-xs'>
          <span className='text-muted-foreground'>
            {dimensionLabel('reasoning_tokens')}
          </span>
          <span className='font-mono font-medium'>
            {formatAtomRationalRate(
              reasoningRate,
              'reasoning_tokens',
              currency,
              currencies
            )}
          </span>
        </div>
      )}
    </div>
  )
}

export function RateCardMatrixTable({
  matrix,
  currency,
  currencies,
}: {
  matrix: readonly MatrixEntry[]
  currency: string
  currencies?: CurrencyCatalog
}) {
  const attrKeys = collectMatrixAttributeKeys(matrix)
  const hasMatrixQuantizers = matrix.some(
    (entry) =>
      entry.quantizers !== undefined && Object.keys(entry.quantizers).length > 0
  )
  const hasMatrixClamps = matrix.some(
    (entry) =>
      entry.min_charge_atoms !== undefined ||
      entry.max_charge_atoms !== undefined
  )
  return (
    <div className='space-y-1.5'>
      <div className='text-xs font-medium text-muted-foreground'>
        规格属性定价矩阵
      </div>
      <div className='overflow-x-auto rounded-md border'>
        <Table>
          <TableHeader>
            <TableRow>
              {attrKeys.map((key) => (
                <TableHead key={key} className='h-8 text-xs'>
                  {attrKeyLabel(key)}
                </TableHead>
              ))}
              <TableHead className='h-8 text-xs'>单价</TableHead>
              {hasMatrixQuantizers && (
                <TableHead className='h-8 text-xs'>起算 / 步长</TableHead>
              )}
              {hasMatrixClamps && (
                <TableHead className='h-8 text-xs'>保底 / 封顶</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {matrix.map((entry, idx) => {
              const rowQuantizers = Object.entries(entry.quantizers ?? {})
                .map(([dim, q]) => formatQuantizer(q, dim))
                .filter((item): item is string => Boolean(item))
              return (
                <TableRow key={idx}>
                  {attrKeys.map((key) => (
                    <TableCell key={key} className='py-2 font-mono text-xs'>
                      {entry.match[key] !== undefined
                        ? formatAttrValue(key, entry.match[key]!)
                        : '—'}
                    </TableCell>
                  ))}
                  <TableCell className='py-2'>
                    <RatePairsCell
                      rates={entry.rates}
                      reasoningRate={entry.reasoning_rate}
                      currency={currency}
                      currencies={currencies}
                    />
                  </TableCell>
                  {hasMatrixQuantizers && (
                    <TableCell className='py-2 font-mono text-xs text-muted-foreground'>
                      {rowQuantizers.length > 0
                        ? rowQuantizers.join('；')
                        : '—'}
                    </TableCell>
                  )}
                  {hasMatrixClamps && (
                    <TableCell className='py-2 font-mono text-xs text-muted-foreground'>
                      {entry.min_charge_atoms || entry.max_charge_atoms ? (
                        <div className='space-y-0.5'>
                          {entry.min_charge_atoms && (
                            <div>
                              保底{' '}
                              {formatCurrencyAtoms(
                                entry.min_charge_atoms,
                                currency,
                                { catalog: currencies }
                              )}
                            </div>
                          )}
                          {entry.max_charge_atoms && (
                            <div>
                              封顶{' '}
                              {formatCurrencyAtoms(
                                entry.max_charge_atoms,
                                currency,
                                { catalog: currencies }
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

export function RateCardCliffTable({
  cliff,
  currency,
  currencies,
}: {
  cliff: CliffRule
  currency: string
  currencies?: CurrencyCatalog
}) {
  return (
    <div className='space-y-1.5'>
      <div className='flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
        <Layers className='size-3.5' />
        <span>
          长上下文阶梯价（按{' '}
          {cliff.driver.map((d) => dimensionLabel(d)).join(' + ')} 之和分档）
        </span>
      </div>
      <div className='overflow-x-auto rounded-md border'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className='h-8 text-xs'>触发门槛</TableHead>
              <TableHead className='h-8 text-xs'>档位费率</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cliff.tiers.map((tier, idx) => (
              <TableRow key={idx}>
                <TableCell className='py-2 font-mono text-xs whitespace-nowrap'>
                  ≥ {BigInt(tier.min_driver).toLocaleString('zh-CN')}
                </TableCell>
                <TableCell className='py-2'>
                  <RatePairsCell
                    rates={tier.rates}
                    reasoningRate={tier.reasoning_rate}
                    currency={currency}
                    currencies={currencies}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

export function RateCardProgressiveSection({
  entries,
  currency,
  currencies,
}: {
  entries: [string, readonly ProgressiveBand[] | undefined][]
  currency: string
  currencies?: CurrencyCatalog
}) {
  return (
    <div className='space-y-1.5'>
      <div className='text-xs font-medium text-muted-foreground'>
        累进分段费率
      </div>
      <div className='space-y-1.5 rounded-md border p-2.5 text-xs'>
        {entries.map(([dim, bands]) => (
          <div key={dim} className='space-y-1'>
            <div className='font-medium'>{dimensionLabel(dim)}</div>
            {bands!.map((band, idx) => {
              const prev = idx > 0 ? bands![idx - 1]!.up_to : '0'
              const rangeLabel = band.up_to
                ? `${prev} – ${band.up_to}`
                : `> ${prev}`
              return (
                <div
                  key={idx}
                  className='flex items-baseline justify-between gap-2 font-mono'
                >
                  <span className='text-muted-foreground'>{rangeLabel}</span>
                  <span>
                    {formatAtomRationalRate(
                      band.rate,
                      dim,
                      currency,
                      currencies
                    )}
                  </span>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
