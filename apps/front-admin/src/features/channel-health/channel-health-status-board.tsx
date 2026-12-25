import { useState } from 'react'
import { cn } from '@gateway/console-ui/lib/utils'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import {
  type ChannelHealthStatusSlot,
  type ChannelHealthWindow,
  type ChannelRouteHealthSlaItem,
} from '@/api/channel-health'
import { ProviderBadge } from '@/components/display/provider-badge'
import {
  formatCount,
  formatPercent,
  formatStatusSlotRange,
  inferModelFamily,
  routeStatusChip,
  statusSlotLabel,
  type HealthSignalTone,
  type ModelFamilyKey,
} from './channel-health-format'

const FAMILY_BADGE_STYLE: Record<
  ModelFamilyKey,
  { badge: string; label: string }
> = {
  Claude: {
    badge: 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]',
    label: 'Claude',
  },
  GPT: {
    badge: 'bg-[var(--status-info-bg)] text-[var(--status-info)]',
    label: 'GPT',
  },
  Gemini: {
    badge: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
    label: 'Gemini',
  },
  DeepSeek: {
    badge: 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
    label: 'DeepSeek',
  },
  Other: {
    badge: 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
    label: '其他',
  },
}

const CHIP_TONE_CLASS: Record<HealthSignalTone, string> = {
  green: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  amber: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  red: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  neutral: 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
  standby:
    'border border-[var(--brand-border)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
}

const RAIL_HEX: Record<HealthSignalTone, string> = {
  green: '#10b981',
  amber: '#f59e0b',
  red: '#e11d48',
  neutral: 'var(--border-subtle)',
  standby: 'var(--border-strong)',
}

function slaTextTone(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return 'text-[var(--text-muted)]'
  }
  if (rate >= 0.95) return 'text-[var(--status-success)]'
  if (rate >= 0.7) return 'text-[var(--status-warning)]'
  return 'text-[var(--status-danger)]'
}

function slotFillColor(slot: ChannelHealthStatusSlot | null): string {
  if (!slot || slot.attempts <= 0) return 'var(--chart-bar-muted)'
  if (slot.status === 'outage') return '#e11d48'
  if (slot.rate_limited_429 > 0 || slot.status === 'degraded') return '#f59e0b'
  return '#10b981'
}

function cardBorderClass(route: ChannelRouteHealthSlaItem): string {
  if (route.status === 'open' || route.status === 'auto_disabled') {
    return 'border-[var(--status-danger-border)]'
  }
  if (route.status === 'degraded') {
    return 'border-[var(--status-warning-border)]'
  }
  return 'border-[var(--border-subtle)]'
}

export function ChannelHealthBarcodeStrip({
  slots,
  window,
  railTone,
  tall = false,
}: {
  slots: ChannelHealthStatusSlot[]
  window: ChannelHealthWindow
  railTone?: HealthSignalTone
  tall?: boolean
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const bucketCount = Math.max(slots.length, 30)
  const padLeft = bucketCount - slots.length
  const hoveredSlot =
    hoveredIdx !== null && hoveredIdx >= padLeft
      ? (slots[hoveredIdx - padLeft] ?? null)
      : null

  const viewWidth = tall ? 560 : 300
  const barHeight = tall ? 30 : 22
  const viewHeight = tall ? 38 : 28
  const gap = tall ? 3 : 2
  const barWidth = Math.max(
    2,
    (viewWidth - gap * (bucketCount - 1)) / bucketCount
  )
  const railY = barHeight + 3

  return (
    <div
      className='relative space-y-1.5'
      onMouseLeave={() => setHoveredIdx(null)}
    >
      {hoveredSlot && (
        <div
          style={{
            left: `${Math.min(72, Math.max(2, ((hoveredIdx ?? 0) / bucketCount) * 100 - 14))}%`,
          }}
          className='font-mono-tabular pointer-events-none absolute bottom-full z-20 mb-1.5 flex items-center gap-2 rounded-lg border border-[var(--chart-tooltip-border)] bg-[var(--chart-tooltip-bg)] px-2.5 py-1.5 text-[11px] whitespace-nowrap text-white shadow-lg'
        >
          <span
            aria-hidden='true'
            className='size-1.5 shrink-0 rounded-full'
            style={{ backgroundColor: slotFillColor(hoveredSlot) }}
          />
          <span>
            {formatStatusSlotRange(
              hoveredSlot.bucket_start,
              hoveredSlot.bucket_end,
              window
            )}
          </span>
          <span className='font-semibold'>
            {hoveredSlot.attempts > 0
              ? `完成率 ${formatPercent(hoveredSlot.complete_rate)}`
              : '无流量'}
          </span>
          {hoveredSlot.attempts > 0 && (
            <span className='text-amber-300'>
              {hoveredSlot.attempts} 尝试 · {hoveredSlot.channel_failures} 失败
              {hoveredSlot.rate_limited_429 > 0
                ? ` · ${hoveredSlot.rate_limited_429}×429`
                : ''}
            </span>
          )}
        </div>
      )}

      <svg
        className={cn('w-full select-none', tall ? 'h-10' : 'h-7')}
        viewBox={`0 0 ${viewWidth} ${viewHeight}`}
        preserveAspectRatio='none'
        role='img'
        aria-label='时间片 SLA 红绿状态条'
      >
        {Array.from({ length: bucketCount }).map((_, idx) => {
          const slot = idx >= padLeft ? (slots[idx - padLeft] ?? null) : null
          const x = idx * (barWidth + gap)
          const isHovered = hoveredIdx === idx
          const fill = slotFillColor(slot)
          const range = slot
            ? formatStatusSlotRange(slot.bucket_start, slot.bucket_end, window)
            : '无流量'
          const label = slot
            ? `${range} ${statusSlotLabel(slot.status)}，完成率 ${formatPercent(slot.complete_rate)}，尝试 ${slot.attempts}，失败 ${slot.channel_failures}`
            : '无流量时间片'

          const total = slot
            ? Math.max(
                slot.attempts,
                slot.complete_deliveries + slot.channel_failures
              )
            : 0
          const nonRateFailures = slot
            ? Math.max(0, slot.channel_failures - slot.rate_limited_429)
            : 0
          const failH = total > 0 ? (nonRateFailures / total) * barHeight : 0
          const rateH =
            slot && total > 0 ? (slot.rate_limited_429 / total) * barHeight : 0
          const okH =
            slot && total > 0
              ? (slot.complete_deliveries / total) * barHeight
              : 0

          return (
            <g
              key={slot ? slot.bucket_start : `pad-${idx}`}
              tabIndex={slot ? 0 : undefined}
              aria-label={label}
              className={cn(slot && 'cursor-pointer outline-none')}
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx(null)}
            >
              <title>{label}</title>
              {!slot || slot.attempts <= 0 ? (
                <rect
                  x={x}
                  y={isHovered ? 0 : 1}
                  width={barWidth}
                  height={isHovered ? barHeight + 1 : barHeight - 1}
                  rx={1.5}
                  fill='var(--chart-bar-muted)'
                  stroke={isHovered ? 'var(--text-primary)' : undefined}
                  strokeWidth={isHovered ? 1 : 0}
                />
              ) : (
                <>
                  {okH > 0 && (
                    <rect
                      x={x}
                      y={barHeight - okH}
                      width={barWidth}
                      height={okH}
                      rx={1.2}
                      fill='#10b981'
                    />
                  )}
                  {rateH > 0 && (
                    <rect
                      x={x}
                      y={barHeight - okH - rateH}
                      width={barWidth}
                      height={rateH}
                      rx={1.2}
                      fill='#f59e0b'
                    />
                  )}
                  {failH > 0 && (
                    <rect
                      x={x}
                      y={0}
                      width={barWidth}
                      height={Math.max(1.5, failH)}
                      rx={1.2}
                      fill='#e11d48'
                    />
                  )}
                  {isHovered && (
                    <rect
                      x={x}
                      y={0}
                      width={barWidth}
                      height={barHeight}
                      rx={1.5}
                      fill='none'
                      stroke='var(--text-primary)'
                      strokeWidth={1.2}
                    />
                  )}
                </>
              )}
              <rect
                x={x}
                y={railY}
                width={barWidth}
                height={tall ? 3 : 2}
                rx={1}
                fill={
                  slot && slot.attempts > 0
                    ? fill
                    : RAIL_HEX[railTone ?? 'neutral']
                }
                opacity={slot && slot.attempts > 0 ? 0.9 : 0.4}
              />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function ChannelSlaCardGrid({
  routes,
  window,
  onSelectChannel,
}: {
  routes: ChannelRouteHealthSlaItem[]
  window: ChannelHealthWindow
  onSelectChannel: (channelId: string) => void
}) {
  if (routes.length === 0) {
    return (
      <EmptyState
        title='暂无匹配的渠道路由'
        description='调整上方模型家族、状态或时间窗筛选条件后重试。'
      />
    )
  }

  return (
    <section
      className='grid grid-cols-1 items-stretch gap-5 md:grid-cols-2 xl:grid-cols-3'
      aria-label='路由 SLA 卡片墙'
    >
      {routes.map((route) => {
        const family =
          FAMILY_BADGE_STYLE[
            inferModelFamily(route.model, route.provider_preset)
          ]
        const chip = routeStatusChip(route)

        return (
          <article
            key={`${route.route_id}-${route.model}`}
            onClick={() => onSelectChannel(route.channel_id)}
            className={cn(
              'group flex cursor-pointer flex-col justify-between gap-4 rounded-xl border bg-[var(--bg-surface)] p-5 text-left shadow-[var(--shadow-card)] transition-all hover:border-[var(--brand-border)] hover:shadow-[var(--shadow-card-hover)]',
              cardBorderClass(route),
              !route.enabled && 'opacity-70'
            )}
          >
            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <div className='flex min-w-0 items-center gap-2'>
                  <span
                    className={cn(
                      'shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      family.badge
                    )}
                  >
                    {family.label}
                  </span>
                  <ProviderBadge provider={route.provider_preset} />
                  <span
                    className='font-mono-tabular truncate text-[13.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--brand-text)]'
                    title={route.model}
                  >
                    {route.model}
                  </span>
                </div>
                <span
                  className={cn(
                    'font-kpi-tabular shrink-0 text-[17px] font-bold',
                    slaTextTone(route.complete_rate)
                  )}
                >
                  {route.attempts_total > 0
                    ? formatPercent(route.complete_rate)
                    : '—'}
                </span>
              </div>

              <div className='flex items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]'>
                <button
                  type='button'
                  className='truncate text-left transition-colors hover:text-[var(--text-primary)] hover:underline'
                  title={route.channel_name}
                  onClick={(event) => {
                    event.stopPropagation()
                    onSelectChannel(route.channel_id)
                  }}
                >
                  {route.channel_name}
                </button>
                <span className='font-mono-tabular shrink-0 text-[11.5px]'>
                  P{route.priority} · 密钥 {route.keys.healthy}/
                  {route.keys.enabled} · W{route.weight}
                </span>
              </div>
            </div>

            <ChannelHealthBarcodeStrip
              slots={route.timeline}
              window={window}
              railTone={chip.tone}
            />

            <div className='flex items-center justify-between gap-2 border-t border-[var(--bg-surface-muted)] pt-3'>
              <div className='font-mono-tabular truncate text-[12px] text-[var(--text-muted)]'>
                {route.attempts_total > 0 ? (
                  <>
                    <span>{formatCount(route.attempts_total)} 样本</span>
                    <span> · </span>
                    <span
                      className={
                        route.channel_failures_total > 0
                          ? 'font-medium text-[var(--status-danger)]'
                          : ''
                      }
                    >
                      {formatCount(route.channel_failures_total)} 失败
                    </span>
                  </>
                ) : (
                  <span>窗口无样本</span>
                )}
              </div>
              <span
                className={cn(
                  'font-mono-tabular shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                  CHIP_TONE_CLASS[chip.tone]
                )}
              >
                {chip.label}
              </span>
            </div>
          </article>
        )
      })}
    </section>
  )
}
