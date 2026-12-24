import { type Dimension } from '@gateway/ai/values'
import { type Rational, type SettlementCurrency } from '@gateway/kernel'
import { Clock, Layers, Sparkles } from 'lucide-react'
import {
  type MarketplaceModelPricing,
  type PublicRateCardView,
  type PublicTimeWindowModifierView,
} from '@/api/marketplace'
import {
  currencyBadgeLabel,
  formatCurrencyAtoms,
  formatPerMillionRate,
  formatPerUnitRate,
  parseRatePerMillionNumber,
  type CurrencyCatalog,
} from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { SectionCard } from '@/components/page/section-card'
import {
  buildDisplayFallbackCard,
  isDiscountModifier,
  sortRateCards,
} from './model-pricing'
import {
  attrKeyLabel,
  basisLabels,
  dimensionLabel,
  formatAtomRationalRate,
  formatAttrValue,
  formatModifierMultiplier,
  formatQuantizer,
  formatTimeWindow,
  operationLabel,
} from './model-pricing-format'

type ModelPriceMatrixProps = {
  pricing: MarketplaceModelPricing | null
  orgCurrency: SettlementCurrency
  currencies?: CurrencyCatalog
  isPersonal?: boolean
}

function collectMatrixAttributeKeys(card: PublicRateCardView): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const entry of card.pricing_spec.matrix ?? []) {
    for (const key of Object.keys(entry.match)) {
      if (!seen.has(key)) {
        seen.add(key)
        keys.push(key)
      }
    }
  }
  return keys
}

function renderRatePairs(
  rates: Partial<Record<Dimension, Rational>>,
  reasoningRate: Rational | undefined,
  currency: string,
  currencies?: CurrencyCatalog
) {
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

function TimeWindowModifierCard({
  modifier,
}: {
  modifier: PublicTimeWindowModifierView
}) {
  const discount = isDiscountModifier(modifier)
  return (
    <div
      data-testid={`time-window-modifier-${modifier.id}`}
      className={
        modifier.active_now
          ? 'space-y-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3'
          : 'space-y-1.5 rounded-md border bg-muted/20 p-3'
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-sm font-medium'>{modifier.name}</span>
          {modifier.active_now ? (
            <Badge className='gap-1 bg-emerald-600 text-[11px] text-white hover:bg-emerald-600'>
              <Sparkles className='size-3' />
              {discount ? '闲时优惠生效中' : '当前生效中'}
            </Badge>
          ) : (
            <Badge variant='outline' className='text-[11px]'>
              非当前时段
            </Badge>
          )}
        </div>
        <Badge
          variant={modifier.active_now ? 'secondary' : 'outline'}
          className='font-mono text-xs'
        >
          {formatModifierMultiplier(modifier)}
        </Badge>
      </div>
      <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground'>
        {modifier.time_windows.map((tw, idx) => (
          <span key={idx} className='inline-flex items-center gap-1 font-mono'>
            <Clock className='size-3 shrink-0' />
            {formatTimeWindow(tw)}
          </span>
        ))}
        {modifier.match.operation && modifier.match.operation !== '*' && (
          <span>适用操作：{operationLabel(modifier.match.operation)}</span>
        )}
        {modifier.match.execution_mode && (
          <span>执行模式：{modifier.match.execution_mode}</span>
        )}
      </div>
    </div>
  )
}

function RateCardBlock({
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
  const attrKeys = collectMatrixAttributeKeys(card)
  const hasMatrixQuantizers = matrix.some(
    (entry) =>
      entry.quantizers !== undefined && Object.keys(entry.quantizers).length > 0
  )
  const hasMatrixClamps = matrix.some(
    (entry) =>
      entry.min_charge_atoms !== undefined ||
      entry.max_charge_atoms !== undefined
  )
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
        <div className='space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3 text-xs'>
          {(spec.formula.display_summary?.prompt ||
            spec.formula.display_summary?.completion ||
            spec.formula.display_summary?.unit_label) && (
            <div className='space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5'>
              {spec.formula.display_summary.prompt && (
                <div className='flex items-baseline justify-between gap-2'>
                  <span className='text-[var(--text-muted)]'>参考输入单价</span>
                  <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                    {(() => {
                      const raw = spec.formula.display_summary.prompt
                      const unit =
                        spec.formula.display_summary.unit_label?.trim() || '1M'
                      if (parseRatePerMillionNumber(raw) === null) return raw
                      return unit === '1M'
                        ? formatPerMillionRate(raw, card.currency, currencies)
                        : formatPerUnitRate(
                            raw,
                            card.currency,
                            unit,
                            currencies
                          )
                    })()}
                  </span>
                </div>
              )}
              {spec.formula.display_summary.completion && (
                <div className='flex items-baseline justify-between gap-2'>
                  <span className='text-[var(--text-muted)]'>参考输出单价</span>
                  <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                    {(() => {
                      const raw = spec.formula.display_summary.completion
                      const unit =
                        spec.formula.display_summary.unit_label?.trim() || '1M'
                      if (parseRatePerMillionNumber(raw) === null) return raw
                      return unit === '1M'
                        ? formatPerMillionRate(raw, card.currency, currencies)
                        : formatPerUnitRate(
                            raw,
                            card.currency,
                            unit,
                            currencies
                          )
                    })()}
                  </span>
                </div>
              )}
              {spec.formula.display_summary.unit_label && (
                <div className='flex items-baseline justify-between gap-2'>
                  <span className='text-[var(--text-muted)]'>计费单位</span>
                  <span className='font-medium text-[var(--text-primary)]'>
                    {spec.formula.display_summary.unit_label}
                  </span>
                </div>
              )}
            </div>
          )}
          {spec.formula.mode === 'cost_plus' ? (
            <p className='text-[var(--text-secondary)]'>
              按上游实时成本与平台加成规则动态核算，最终费用以实际结算账单为准。
            </p>
          ) : (
            <div className='space-y-2'>
              <p className='text-[var(--text-secondary)]'>
                按自定义公式实时计费，实际费用按请求参数与用量结算（结算币种：
                {card.currency}）。
              </p>
              <details className='rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2'>
                <summary className='cursor-pointer text-[12px] font-medium text-[var(--text-secondary)] select-none hover:text-[var(--text-primary)]'>
                  查看计费公式源码
                </summary>
                <pre className='mt-2 overflow-x-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-[var(--text-primary)]'>
                  {spec.formula.expr}
                </pre>
              </details>
            </div>
          )}
        </div>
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
                        {renderRatePairs(
                          entry.rates,
                          entry.reasoning_rate,
                          card.currency,
                          currencies
                        )}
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
                                    card.currency,
                                    { catalog: currencies }
                                  )}
                                </div>
                              )}
                              {entry.max_charge_atoms && (
                                <div>
                                  封顶{' '}
                                  {formatCurrencyAtoms(
                                    entry.max_charge_atoms,
                                    card.currency,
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
      )}

      {spec.cliff && (
        <div className='space-y-1.5'>
          <div className='flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
            <Layers className='size-3.5' />
            <span>
              长上下文阶梯价（按{' '}
              {spec.cliff.driver.map((d) => dimensionLabel(d)).join(' + ')}{' '}
              之和分档）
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
                {spec.cliff.tiers.map((tier, idx) => (
                  <TableRow key={idx}>
                    <TableCell className='py-2 font-mono text-xs whitespace-nowrap'>
                      ≥ {BigInt(tier.min_driver).toLocaleString('zh-CN')}
                    </TableCell>
                    <TableCell className='py-2'>
                      {renderRatePairs(
                        tier.rates,
                        tier.reasoning_rate,
                        card.currency,
                        currencies
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {progressiveEntries.length > 0 && (
        <div className='space-y-1.5'>
          <div className='text-xs font-medium text-muted-foreground'>
            累进分段费率
          </div>
          <div className='space-y-1.5 rounded-md border p-2.5 text-xs'>
            {progressiveEntries.map(([dim, bands]) => (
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
                      <span className='text-muted-foreground'>
                        {rangeLabel}
                      </span>
                      <span>
                        {formatAtomRationalRate(
                          band.rate,
                          dim,
                          card.currency,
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

export function ModelPriceMatrix({
  pricing,
  orgCurrency,
  currencies,
  isPersonal = false,
}: ModelPriceMatrixProps) {
  const cards = pricing?.rate_cards?.length
    ? sortRateCards(pricing.rate_cards, orgCurrency)
    : (() => {
        const fallback = buildDisplayFallbackCard(pricing, currencies)
        return fallback ? [fallback] : []
      })()

  const modifiers = pricing?.time_window_modifiers ?? []
  const fxApplied = Boolean(pricing?.customer_rates?.fx_applied)
  const sourceCurrency = pricing?.customer_rates?.source_currency
  const scopeLabel = isPersonal ? '账户' : '组织'

  return (
    <SectionCard
      title='多模态价格矩阵'
      description={
        cards.length === 0
          ? '该模型暂未发布公开价目表。'
          : fxApplied && sourceCurrency
            ? `当前${scopeLabel}结算币种为 ${currencyBadgeLabel(orgCurrency, currencies)}，平台已自动按生效汇率将 ${sourceCurrency} 价卡折算结算。`
            : `按操作与规格展示全部生效价卡（当前${scopeLabel}币种：${currencyBadgeLabel(orgCurrency, currencies)}）。`
      }
    >
      <div className='space-y-4'>
        {modifiers.length > 0 && (
          <div className='space-y-2'>
            <div className='text-xs font-semibold text-foreground'>
              峰谷与时段调价规则
            </div>
            <div className='space-y-2'>
              {modifiers.map((mod) => (
                <TimeWindowModifierCard key={mod.id} modifier={mod} />
              ))}
            </div>
          </div>
        )}

        {cards.length === 0 ? (
          <p className='text-sm text-muted-foreground'>暂未配置计费单价。</p>
        ) : (
          <div className='space-y-3'>
            {cards.map((card) => (
              <RateCardBlock
                key={card.id}
                card={card}
                orgCurrency={orgCurrency}
                currencies={currencies}
                isPersonal={isPersonal}
              />
            ))}
          </div>
        )}
      </div>
    </SectionCard>
  )
}
