import { useCallback, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Search,
} from 'lucide-react'
import { type SummaryDimension } from '@/api/finance'
import {
  billingUnitLabel,
  formatAtoms,
  formatCompactAtoms,
  isNegativeAtoms,
} from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { Amount } from '@/components/display/amount'
import { SectionCard } from '@/components/page/section-card'
import {
  buildDimensionAnalytics,
  formatAxisAmount,
  formatCompactCount,
  formatSignedPercent,
  type DimensionBarRow,
  type DimensionSort,
  type SortDirection,
} from './overview-metrics'

type DimensionKey = 'model' | 'account' | 'channel'

const INITIAL_VISIBLE = 10

const sortLabels: Record<DimensionSort, string> = {
  revenue: '按净收入',
  margin: '按毛利',
  charges: '按费用笔数',
}

const chartColumnTitles: Record<DimensionSort, string> = {
  revenue: '盈利构成（上游成本 + 毛利 = 净收入）',
  margin: '毛利贡献对比',
  charges: '调用笔数分布',
}

function isDrillable(dimension: DimensionKey, rowKey: string) {
  return !(dimension === 'channel' && rowKey === 'unknown')
}

function DrilldownName({
  dimension,
  rowKey,
  label,
  from,
  to,
}: {
  dimension: DimensionKey
  rowKey: string
  label: string
  from?: string
  to?: string
}) {
  const inner = (
    <>
      <span className='truncate font-medium' title={label}>
        {label}
      </span>
      {isDrillable(dimension, rowKey) && (
        <ArrowUpRight className='size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100' />
      )}
    </>
  )
  if (dimension === 'account') {
    return (
      <Link
        to='/finance/flows'
        search={{ billing_account_id: rowKey, from, to } as never}
        className='inline-flex min-w-0 items-center gap-1 hover:underline'
      >
        {inner}
      </Link>
    )
  }
  if (dimension === 'channel' && rowKey !== 'unknown') {
    return (
      <Link
        to='/ops/health'
        search={{ channel_id: rowKey } as never}
        className='inline-flex min-w-0 items-center gap-1 hover:underline'
      >
        {inner}
      </Link>
    )
  }
  if (dimension === 'model') {
    return (
      <Link
        to='/ops/health'
        search={{ model: rowKey } as never}
        className='inline-flex min-w-0 items-center gap-1 hover:underline'
      >
        {inner}
      </Link>
    )
  }
  return <span className='inline-flex min-w-0 items-center gap-1'>{inner}</span>
}

function ScaleAxisHeader({
  sort,
  maxScale,
  maxAbsMargin,
  maxCharges,
  hasNegativeMargin,
  unit,
}: {
  sort: DimensionSort
  maxScale: number
  maxAbsMargin: number
  maxCharges: number
  hasNegativeMargin: boolean
  unit: string
}) {
  if (sort === 'margin' && hasNegativeMargin) {
    const cap = maxAbsMargin > 0 ? formatAxisAmount(maxAbsMargin) : '0'
    return (
      <div className='flex items-center justify-between font-mono text-[10px] text-muted-foreground/80 tabular-nums'>
        <span>-{cap}</span>
        <span>0 {unit}</span>
        <span>+{cap}</span>
      </div>
    )
  }
  if (sort === 'charges') {
    const mid = maxCharges > 0 ? formatCompactCount(maxCharges / 2) : '0'
    const top = maxCharges > 0 ? formatCompactCount(maxCharges) : '0'
    return (
      <div className='flex items-center justify-between font-mono text-[10px] text-muted-foreground/80 tabular-nums'>
        <span>0</span>
        <span>{mid} 笔</span>
        <span>{top} 笔</span>
      </div>
    )
  }
  const topVal = sort === 'margin' ? maxAbsMargin : maxScale
  const mid = topVal > 0 ? formatAxisAmount(topVal / 2) : '0'
  const top = topVal > 0 ? formatAxisAmount(topVal) : '0'
  return (
    <div className='flex items-center justify-between font-mono text-[10px] text-muted-foreground/80 tabular-nums'>
      <span>0</span>
      <span>{mid}</span>
      <span>
        {top} {unit}
      </span>
    </div>
  )
}

function GridLines({ diverging }: { diverging: boolean }) {
  if (diverging) {
    return (
      <div className='pointer-events-none absolute inset-0'>
        <div className='absolute inset-y-0 left-1/4 border-l border-dashed border-border/50' />
        <div className='absolute inset-y-0 left-1/2 border-l border-border' />
        <div className='absolute inset-y-0 left-3/4 border-l border-dashed border-border/50' />
      </div>
    )
  }
  return (
    <div className='pointer-events-none absolute inset-0'>
      <div className='absolute inset-y-0 left-1/4 border-l border-dashed border-border/45' />
      <div className='absolute inset-y-0 left-1/2 border-l border-dashed border-border/55' />
      <div className='absolute inset-y-0 left-3/4 border-l border-dashed border-border/45' />
    </div>
  )
}

function MetricRowBar({
  row,
  sort,
  maxScale,
  maxAbsMargin,
  maxCharges,
  hasNegativeMargin,
  unit,
}: {
  row: DimensionBarRow
  sort: DimensionSort
  maxScale: number
  maxAbsMargin: number
  maxCharges: number
  hasNegativeMargin: boolean
  unit: string
}) {
  const isPending = row.cost === null || row.margin === null
  const isLoss = !isPending && row.margin! < 0
  const diverging = sort === 'margin' && hasNegativeMargin

  const renderBarBody = () => {
    if (sort === 'charges') {
      const safeMax = maxCharges > 0 ? maxCharges : 1
      const widthPct = Math.min(
        100,
        Math.max(row.chargeCount > 0 ? 3 : 0, (row.chargeCount / safeMax) * 100)
      )
      const labelText = `${row.chargeCount.toLocaleString('zh-CN')} 笔 · ${row.chargeSharePct.toFixed(1)}%`
      const inside = widthPct >= 34
      return (
        <div className='relative z-10 flex h-full w-full items-center'>
          <div
            className='flex h-full items-center justify-end overflow-hidden rounded-md bg-chart-1/85 px-2 transition-all'
            style={{ width: `${widthPct}%` }}
          >
            {inside && (
              <span className='truncate font-mono text-[11px] font-medium text-white tabular-nums'>
                {labelText}
              </span>
            )}
          </div>
          {!inside && (
            <span className='ms-2 truncate font-mono text-[11px] font-medium text-foreground tabular-nums'>
              {labelText}
            </span>
          )}
        </div>
      )
    }

    if (sort === 'margin') {
      if (isPending) {
        return (
          <div className='relative z-10 flex h-full w-full items-center justify-center rounded-md border border-dashed border-amber-500/45 bg-amber-500/10 px-2 font-mono text-[11px] text-amber-700 dark:text-amber-300'>
            缺汇率 · 毛利待折算
          </div>
        )
      }
      const safeMax = maxAbsMargin > 0 ? maxAbsMargin : 1
      const absVal = Math.abs(row.margin!)
      const signedText = `${row.margin! > 0 ? '+' : ''}${formatCompactAtoms(row.marginAtoms, 2)}${row.marginRatePct !== null ? ` (${formatSignedPercent(row.marginRatePct, 0)})` : ''}`

      if (diverging) {
        const halfPct = Math.min(
          50,
          Math.max(absVal > 0 ? 2 : 0, (absVal / safeMax) * 50)
        )
        if (isLoss) {
          const inside = halfPct >= 26
          return (
            <div className='relative z-10 flex h-full w-full items-center'>
              <div
                className='absolute inset-y-0 flex items-center justify-start overflow-hidden rounded-s-md bg-destructive/85 px-1.5 transition-all'
                style={{ left: `${50 - halfPct}%`, width: `${halfPct}%` }}
              >
                {inside && (
                  <span className='text-destructive-foreground truncate font-mono text-[11px] font-medium tabular-nums'>
                    {signedText}
                  </span>
                )}
              </div>
              {!inside && (
                <span
                  className='absolute font-mono text-[11px] font-semibold text-destructive tabular-nums'
                  style={{ left: '52%' }}
                >
                  {signedText}
                </span>
              )}
            </div>
          )
        }
        const inside = halfPct >= 26
        return (
          <div className='relative z-10 flex h-full w-full items-center'>
            <div
              className='absolute inset-y-0 left-1/2 flex items-center justify-end overflow-hidden rounded-e-md bg-emerald-500/80 px-1.5 transition-all dark:bg-emerald-500/75'
              style={{ width: `${halfPct}%` }}
            >
              {inside && (
                <span className='truncate font-mono text-[11px] font-medium text-white tabular-nums'>
                  {signedText}
                </span>
              )}
            </div>
            {!inside && (
              <span
                className='absolute font-mono text-[11px] font-medium text-emerald-700 tabular-nums dark:text-emerald-300'
                style={{ left: `${Math.min(72, 51 + halfPct)}%` }}
              >
                {signedText}
              </span>
            )}
          </div>
        )
      }

      const widthPct = Math.min(
        100,
        Math.max(absVal > 0 ? 3 : 0, (absVal / safeMax) * 100)
      )
      const inside = widthPct >= 34
      return (
        <div className='relative z-10 flex h-full w-full items-center'>
          <div
            className='flex h-full items-center justify-end overflow-hidden rounded-md bg-emerald-500/80 px-2 transition-all dark:bg-emerald-500/75'
            style={{ width: `${widthPct}%` }}
          >
            {inside && (
              <span className='truncate font-mono text-[11px] font-medium text-white tabular-nums'>
                {signedText}
              </span>
            )}
          </div>
          {!inside && (
            <span className='ms-2 truncate font-mono text-[11px] font-medium text-emerald-700 tabular-nums dark:text-emerald-300'>
              {signedText}
            </span>
          )}
        </div>
      )
    }

    const safeMax = maxScale > 0 ? maxScale : 1
    const revRatio = Math.max(
      0,
      Math.min(100, (Math.max(0, row.revenue) / safeMax) * 100)
    )
    const costRatio =
      row.cost === null
        ? 0
        : Math.max(0, Math.min(100, (Math.max(0, row.cost) / safeMax) * 100))
    const marginRatio =
      row.margin === null
        ? 0
        : Math.max(0, Math.min(100, (Math.max(0, row.margin) / safeMax) * 100))
    const lossRatio = isLoss
      ? Math.max(
          3,
          Math.min(100 - revRatio, (Math.abs(row.margin!) / safeMax) * 100)
        )
      : 0

    if (isPending) {
      return (
        <div className='relative z-10 flex h-full w-full items-center'>
          <div
            className='flex h-full items-center justify-end overflow-hidden rounded-md border border-dashed border-chart-1/70 bg-chart-1/18 px-2'
            style={{ width: `${Math.max(revRatio, row.revenue > 0 ? 8 : 0)}%` }}
          >
            {revRatio >= 26 && (
              <span className='truncate font-mono text-[11px] text-foreground'>
                净收 {formatCompactAtoms(row.revenueAtoms, 2)} · 待折算
              </span>
            )}
          </div>
          {revRatio < 26 && (
            <span className='ms-2 truncate font-mono text-[11px] text-muted-foreground'>
              待折算
            </span>
          )}
        </div>
      )
    }

    if (isLoss) {
      return (
        <div className='relative z-10 flex h-full w-full items-stretch'>
          {revRatio > 0 && (
            <div
              className='flex h-full items-center justify-center overflow-hidden rounded-s-md bg-slate-400/55 px-1.5 font-mono text-[11px] font-medium text-foreground dark:bg-slate-500/55'
              style={{ width: `${revRatio}%` }}
            >
              {revRatio >= 22 &&
                `收入 ${formatCompactAtoms(row.revenueAtoms, 2)}`}
            </div>
          )}
          <div
            className='text-destructive-foreground flex h-full items-center justify-center overflow-hidden rounded-e-md bg-destructive/85 px-1.5 font-mono text-[11px] font-medium'
            style={{ width: `${lossRatio}%` }}
          >
            {lossRatio >= 18 && `亏 ${formatCompactAtoms(row.marginAtoms, 2)}`}
          </div>
        </div>
      )
    }

    return (
      <div className='relative z-10 flex h-full w-full items-stretch'>
        {costRatio > 0 && (
          <div
            className='flex h-full items-center justify-center overflow-hidden rounded-s-md bg-slate-400/45 px-1.5 font-mono text-[11px] font-medium text-foreground transition-all dark:bg-slate-500/50'
            style={{ width: `${costRatio}%` }}
          >
            {costRatio >= 24 && `成本 ${formatCompactAtoms(row.costAtoms, 2)}`}
          </div>
        )}
        {marginRatio > 0 && (
          <div
            className='flex h-full items-center justify-center overflow-hidden rounded-e-md bg-emerald-500/80 px-1.5 font-mono text-[11px] font-medium text-white transition-all dark:bg-emerald-500/75'
            style={{ width: `${marginRatio}%` }}
          >
            {marginRatio >= 24 &&
              `毛利 +${formatCompactAtoms(row.marginAtoms, 2)}`}
          </div>
        )}
      </div>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          tabIndex={0}
          role='img'
          aria-label={`${row.label} ${chartColumnTitles[sort]}`}
          style={{ height: 28 }}
          className='relative flex h-7 w-full items-stretch overflow-hidden rounded-md bg-muted/55 outline-none focus-visible:ring-2 focus-visible:ring-ring'
        >
          <GridLines diverging={diverging} />
          {renderBarBody()}
        </div>
      </TooltipTrigger>
      <TooltipContent className='min-w-[220px] space-y-1.5 p-3 text-xs'>
        <div className='font-medium'>{row.label}</div>
        <div className='grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums'>
          <span className='opacity-75'>净收入</span>
          <span className='text-right font-semibold'>
            {formatAtoms(row.revenueAtoms)} {unit}（占比{' '}
            {row.sharePct.toFixed(1)}%）
          </span>
          <span className='opacity-75'>上游成本</span>
          <span className='text-right'>
            {row.costAtoms === null
              ? '待折算'
              : `${formatAtoms(row.costAtoms)} ${unit}`}
          </span>
          <span className='opacity-75'>毛利</span>
          <span className='text-right font-semibold'>
            {row.marginAtoms === null
              ? '待折算'
              : `${formatAtoms(row.marginAtoms)} ${unit}${row.marginRatePct !== null ? ` (${formatSignedPercent(row.marginRatePct, 1)})` : ''}`}
          </span>
          <span className='opacity-75'>费用笔数</span>
          <span className='text-right'>
            {row.chargeCount.toLocaleString('zh-CN')} 笔（占比{' '}
            {row.chargeSharePct.toFixed(1)}%）
          </span>
          {row.avgTicketAtoms && (
            <>
              <span className='opacity-75'>笔均净收入</span>
              <span className='text-right'>
                {formatAtoms(row.avgTicketAtoms)} {unit}
              </span>
            </>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

export function DimensionAnalytics({
  currency,
  byModel,
  byBillingAccount,
  byChannel,
  channelLabelOf,
  from,
  to,
}: {
  currency: string
  byModel: SummaryDimension[]
  byBillingAccount: SummaryDimension[]
  byChannel: SummaryDimension[]
  channelLabelOf: (key: string) => string
  from?: string
  to?: string
}) {
  const [dimension, setDimension] = useState<DimensionKey>('model')
  const [sort, setSort] = useState<DimensionSort>('revenue')
  const [direction, setDirection] = useState<SortDirection>('desc')
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [keyword, setKeyword] = useState('')

  const unit = billingUnitLabel(currency)

  const handleSortClick = (next: DimensionSort) => {
    if (sort === next) {
      setDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'))
    } else {
      setSort(next)
      setDirection('desc')
    }
  }

  const counts = useMemo(
    () => ({
      model: byModel.filter((r) => r.currency === currency).length,
      account: byBillingAccount.filter((r) => r.currency === currency).length,
      channel: byChannel.filter((r) => r.currency === currency).length,
    }),
    [byModel, byBillingAccount, byChannel, currency]
  )

  const accountNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const row of byBillingAccount) {
      if (row.currency === currency && row.billing_account_name) {
        names.set(
          row.key,
          row.org_name
            ? `${row.billing_account_name} · ${row.org_name}`
            : row.billing_account_name
        )
      }
    }
    return names
  }, [byBillingAccount, currency])

  const labelOf = useCallback(
    (key: string) => {
      if (dimension === 'model') return key
      if (dimension === 'channel') return channelLabelOf(key)
      return accountNames.get(key) ?? key
    },
    [dimension, channelLabelOf, accountNames]
  )

  const activeRows =
    dimension === 'model'
      ? byModel
      : dimension === 'account'
        ? byBillingAccount
        : byChannel

  const analytics = useMemo(
    () =>
      buildDimensionAnalytics(activeRows, currency, sort, labelOf, direction),
    [activeRows, currency, sort, labelOf, direction]
  )

  const shareColorByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const slice of analytics.donutSlices) {
      if (!slice.isOther) map.set(slice.key, slice.color)
    }
    return map
  }, [analytics.donutSlices])

  const normalizedKeyword = keyword.trim().toLowerCase()
  const filteredItems = useMemo(() => {
    if (!normalizedKeyword) return analytics.items
    return analytics.items.filter(
      (item) =>
        item.label.toLowerCase().includes(normalizedKeyword) ||
        item.key.toLowerCase().includes(normalizedKeyword)
    )
  }, [analytics.items, normalizedKeyword])

  const visibleItems = expanded
    ? filteredItems
    : filteredItems.slice(0, INITIAL_VISIBLE)
  const hasMore = filteredItems.length > INITIAL_VISIBLE

  const isRowHighlighted = useCallback(
    (rowKey: string) => {
      if (!activeKey) return false
      if (activeKey === '__other__') return !shareColorByKey.has(rowKey)
      return activeKey === rowKey
    },
    [activeKey, shareColorByKey]
  )

  const isRowDimmed = useCallback(
    (rowKey: string) => {
      if (!activeKey) return false
      return !isRowHighlighted(rowKey)
    },
    [activeKey, isRowHighlighted]
  )

  const DirIcon = direction === 'desc' ? ArrowDown : ArrowUp

  return (
    <SectionCard
      title='经营维度盈利拆解'
      description={`点击右侧指标可切换对比视角，再次点击切换升序/降序（单位 ${unit}，各维度最多返回前 50 项）。`}
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Tabs
            value={dimension}
            onValueChange={(value) => {
              setDimension(value as DimensionKey)
              setActiveKey(null)
              setExpanded(false)
              setKeyword('')
            }}
          >
            <TabsList>
              <TabsTrigger value='model'>
                模型
                <span className='ms-1 font-mono text-[11px] opacity-70'>
                  {counts.model}
                </span>
              </TabsTrigger>
              <TabsTrigger value='account'>
                计费账户
                <span className='ms-1 font-mono text-[11px] opacity-70'>
                  {counts.account}
                </span>
              </TabsTrigger>
              <TabsTrigger value='channel'>
                渠道
                <span className='ms-1 font-mono text-[11px] opacity-70'>
                  {counts.channel}
                </span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div
            className='inline-flex items-center rounded-lg bg-muted p-0.5'
            role='group'
            aria-label='排行排序方式'
          >
            {(['revenue', 'margin', 'charges'] as const).map((option) => {
              const isActive = sort === option
              return (
                <button
                  key={option}
                  type='button'
                  aria-pressed={isActive}
                  title={
                    isActive
                      ? `当前${direction === 'desc' ? '降序' : '升序'}，再次点击切换方向`
                      : `切换为${sortLabels[option]}对比`
                  }
                  onClick={() => handleSortClick(option)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <span>{sortLabels[option]}</span>
                  {isActive && <DirIcon className='size-3 text-chart-1' />}
                </button>
              )
            })}
          </div>
        </div>
      }
    >
      {analytics.items.length === 0 ? (
        <div className='flex min-h-[160px] flex-col items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground'>
          该计费单位下暂无维度拆解数据。
        </div>
      ) : (
        <div className='space-y-4'>
          <div className='space-y-2.5 rounded-xl border bg-muted/25 px-4 py-3'>
            <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
              <div className='flex flex-wrap items-center gap-x-4 gap-y-1'>
                <span className='text-muted-foreground'>
                  维度总净收入：
                  <Amount
                    atoms={analytics.totalRevenueAtoms}
                    currency={currency}
                    compact
                    className='ms-1 font-mono text-sm font-semibold text-foreground'
                  />
                </span>
                {analytics.overallMarginRatePct !== null && (
                  <span className='text-muted-foreground'>
                    {analytics.hasPendingFx ? '已折算毛利率：' : '综合毛利率：'}
                    <strong
                      className={cn(
                        'font-mono text-sm tabular-nums',
                        analytics.overallMarginRatePct < 0
                          ? 'text-destructive'
                          : 'text-emerald-600 dark:text-emerald-400'
                      )}
                    >
                      {formatSignedPercent(analytics.overallMarginRatePct, 1)}
                    </strong>
                  </span>
                )}
                <span className='font-mono text-muted-foreground tabular-nums'>
                  共 {analytics.totalCharges.toLocaleString('zh-CN')} 笔
                </span>
              </div>

              <div className='flex flex-wrap items-center gap-3 text-xs text-muted-foreground'>
                {sort === 'charges' ? (
                  <span className='inline-flex items-center gap-1.5'>
                    <span className='size-2.5 rounded-[2px] bg-chart-1/85' />
                    调用笔数与占比
                  </span>
                ) : sort === 'margin' ? (
                  <>
                    <span className='inline-flex items-center gap-1.5'>
                      <span className='size-2.5 rounded-[2px] bg-emerald-500/80' />
                      正毛利贡献
                    </span>
                    <span className='inline-flex items-center gap-1.5'>
                      <span className='size-2.5 rounded-[2px] bg-destructive/85' />
                      倒挂亏损
                    </span>
                  </>
                ) : (
                  <>
                    <span className='inline-flex items-center gap-1.5'>
                      <span className='size-2.5 rounded-[2px] bg-slate-400/50 dark:bg-slate-500/50' />
                      上游成本
                    </span>
                    <span className='inline-flex items-center gap-1.5'>
                      <span className='size-2.5 rounded-[2px] bg-emerald-500/80' />
                      毛利
                    </span>
                    <span className='inline-flex items-center gap-1.5'>
                      <span className='size-2.5 rounded-[2px] bg-destructive/85' />
                      倒挂亏损
                    </span>
                  </>
                )}
              </div>
            </div>

            {analytics.donutSlices.length > 0 && (
              <div
                role='img'
                aria-label={`营收份额分布条（${unit}）`}
                style={{ height: 8 }}
                className='flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-muted'
              >
                {analytics.donutSlices.map((slice) => (
                  <Tooltip key={slice.key}>
                    <TooltipTrigger asChild>
                      <div
                        onMouseEnter={() => setActiveKey(slice.key)}
                        onMouseLeave={() => setActiveKey(null)}
                        className='h-full cursor-pointer transition-opacity first:rounded-s-full last:rounded-e-full'
                        style={{
                          width: `${Math.max(slice.sharePct, 0.8)}%`,
                          backgroundColor: slice.color,
                          opacity:
                            activeKey && activeKey !== slice.key ? 0.3 : 1,
                        }}
                      />
                    </TooltipTrigger>
                    <TooltipContent className='text-xs'>
                      <p className='font-medium'>{slice.label}</p>
                      <p className='font-mono tabular-nums'>
                        {formatAtoms(slice.atoms)} {unit}（营收占比{' '}
                        {slice.sharePct.toFixed(1)}%）
                      </p>
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
            )}
          </div>

          {analytics.items.length > INITIAL_VISIBLE && (
            <div className='relative max-w-xs'>
              <Search className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground' />
              <Input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder='筛选名称…'
                aria-label='筛选维度条目'
                className='h-8 pl-8 text-xs'
              />
            </div>
          )}

          <div
            className='space-y-1'
            role='img'
            aria-label={`盈利构成排行（${unit}）`}
          >
            <div className='hidden grid-cols-12 items-end gap-3 border-b px-3 pb-2 text-xs text-muted-foreground md:grid'>
              <div className='col-span-3'>名称</div>
              <div className='col-span-4 space-y-1'>
                <div>{chartColumnTitles[sort]}</div>
                <ScaleAxisHeader
                  sort={sort}
                  maxScale={analytics.maxScale}
                  maxAbsMargin={analytics.maxAbsMargin}
                  maxCharges={analytics.maxCharges}
                  hasNegativeMargin={analytics.hasNegativeMargin}
                  unit={unit}
                />
              </div>
              <div className='col-span-2 text-right'>
                <button
                  type='button'
                  onClick={() => handleSortClick('revenue')}
                  className={cn(
                    'inline-flex items-center gap-0.5 hover:text-foreground',
                    sort === 'revenue' && 'font-semibold text-foreground'
                  )}
                >
                  <span>净收入 / 占比</span>
                  {sort === 'revenue' && (
                    <DirIcon className='size-3 text-chart-1' />
                  )}
                </button>
              </div>
              <div className='col-span-1 text-right'>
                <button
                  type='button'
                  onClick={() => handleSortClick('charges')}
                  className={cn(
                    'inline-flex items-center gap-0.5 hover:text-foreground',
                    sort === 'charges' && 'font-semibold text-foreground'
                  )}
                >
                  <span>{sort === 'charges' ? '费用笔数' : '上游成本'}</span>
                  {sort === 'charges' && (
                    <DirIcon className='size-3 text-chart-1' />
                  )}
                </button>
              </div>
              <div className='col-span-2 text-right'>
                <button
                  type='button'
                  onClick={() => handleSortClick('margin')}
                  className={cn(
                    'inline-flex items-center gap-0.5 hover:text-foreground',
                    sort === 'margin' && 'font-semibold text-foreground'
                  )}
                >
                  <span>毛利 · 毛利率</span>
                  {sort === 'margin' && (
                    <DirIcon className='size-3 text-chart-1' />
                  )}
                </button>
              </div>
            </div>

            {visibleItems.length === 0 ? (
              <p className='py-6 text-center text-xs text-muted-foreground'>
                没有匹配的条目。
              </p>
            ) : (
              <ol className='divide-y divide-border/50'>
                {visibleItems.map((row, index) => {
                  const dotColor = shareColorByKey.get(row.key)
                  const marginNeg =
                    row.marginAtoms !== null && isNegativeAtoms(row.marginAtoms)
                  const marginPending = row.marginAtoms === null
                  const highlighted = isRowHighlighted(row.key)
                  const dimmed = isRowDimmed(row.key)

                  return (
                    <li
                      key={row.key}
                      onMouseEnter={() =>
                        setActiveKey(dotColor ? row.key : '__other__')
                      }
                      onMouseLeave={() => setActiveKey(null)}
                      className={cn(
                        'group grid grid-cols-12 items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2.5 transition-all',
                        highlighted ? 'bg-accent/70' : 'hover:bg-accent/40',
                        dimmed && 'opacity-50'
                      )}
                    >
                      <div className='col-span-12 flex min-w-0 items-center gap-2 md:col-span-3'>
                        <span className='w-5 shrink-0 font-mono text-xs text-muted-foreground tabular-nums'>
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span
                          className='size-2 shrink-0 rounded-full'
                          style={{
                            backgroundColor: dotColor ?? 'var(--chart-neutral)',
                          }}
                        />
                        <div className='min-w-0 flex-1 text-sm'>
                          <DrilldownName
                            dimension={dimension}
                            rowKey={row.key}
                            label={row.label}
                            from={from}
                            to={to}
                          />
                        </div>
                      </div>

                      <div className='col-span-12 md:col-span-4'>
                        <MetricRowBar
                          row={row}
                          sort={sort}
                          maxScale={analytics.maxScale}
                          maxAbsMargin={analytics.maxAbsMargin}
                          maxCharges={analytics.maxCharges}
                          hasNegativeMargin={analytics.hasNegativeMargin}
                          unit={unit}
                        />
                      </div>

                      <div className='col-span-4 text-right font-mono tabular-nums md:col-span-2'>
                        <div
                          className={cn(
                            'text-sm',
                            sort === 'revenue'
                              ? 'font-bold text-foreground'
                              : 'font-medium text-foreground/85'
                          )}
                        >
                          <Amount atoms={row.revenueAtoms} compact />
                        </div>
                        <div className='text-[11px] text-muted-foreground'>
                          占比 {row.sharePct.toFixed(1)}%
                        </div>
                      </div>

                      <div className='col-span-3 text-right font-mono text-xs tabular-nums md:col-span-1'>
                        {sort === 'charges' ? (
                          <div>
                            <div className='text-sm font-bold text-chart-1'>
                              {row.chargeCount.toLocaleString('zh-CN')}
                            </div>
                            <div className='text-[11px] text-muted-foreground'>
                              {row.chargeSharePct.toFixed(1)}%
                            </div>
                          </div>
                        ) : row.costAtoms === null ? (
                          <span className='text-muted-foreground'>待折算</span>
                        ) : (
                          <span className='text-muted-foreground'>
                            <Amount atoms={row.costAtoms} compact />
                          </span>
                        )}
                      </div>

                      <div className='col-span-5 flex items-center justify-end gap-2 font-mono tabular-nums md:col-span-2'>
                        <div className='text-right'>
                          <div
                            className={cn(
                              sort === 'margin'
                                ? 'text-sm font-bold'
                                : 'text-xs font-semibold',
                              marginPending
                                ? 'font-normal text-muted-foreground'
                                : marginNeg
                                  ? 'text-destructive'
                                  : 'text-emerald-600 dark:text-emerald-400'
                            )}
                          >
                            {marginPending ? (
                              '待折算'
                            ) : (
                              <>
                                {!marginNeg && BigInt(row.marginAtoms!) > 0n
                                  ? '+'
                                  : ''}
                                <Amount atoms={row.marginAtoms} compact />
                              </>
                            )}
                          </div>
                          <div className='text-[11px] text-muted-foreground'>
                            {sort === 'charges'
                              ? row.avgTicketAtoms
                                ? `均 ${formatCompactAtoms(row.avgTicketAtoms, 2)}`
                                : '—'
                              : `${row.chargeCount.toLocaleString('zh-CN')} 笔`}
                          </div>
                        </div>
                        <Badge
                          variant={
                            marginPending
                              ? 'outline'
                              : marginNeg
                                ? 'destructive'
                                : 'secondary'
                          }
                          className={cn(
                            'min-w-[54px] justify-center px-1.5 py-0 font-mono text-[11px] tabular-nums',
                            marginPending &&
                              'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                            !marginPending &&
                              !marginNeg &&
                              'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                          )}
                        >
                          {row.marginRatePct === null
                            ? '缺汇率'
                            : formatSignedPercent(row.marginRatePct, 1)}
                        </Badge>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
          </div>

          {hasMore && (
            <div className='flex justify-center border-t pt-3'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='h-8 text-xs text-muted-foreground hover:text-foreground'
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? (
                  <>
                    <ChevronUp className='mr-1 size-3.5' />
                    收起至前 {INITIAL_VISIBLE} 项
                  </>
                ) : (
                  <>
                    <ChevronDown className='mr-1 size-3.5' />
                    展开全部 {filteredItems.length} 项
                  </>
                )}
              </Button>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  )
}
