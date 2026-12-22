import { useState } from 'react'
import {
  type ChannelHealthStatusSlot,
  type ChannelHealthWindow,
  type ChannelRouteHealthSlaItem,
} from '@/api/channel-health'
import { cn } from '@/lib/utils'
import {
  formatBalanceSummary,
  formatCount,
  formatLatencyMs,
  formatPercent,
  formatStatusSlotRange,
  inferModelFamily,
  routeStatusChip,
  statusSlotLabel,
  type HealthSignalTone,
  type ModelFamilyKey,
} from './channel-health-format'

const familyStyles: Record<
  ModelFamilyKey,
  { border: string; badge: string; label: string }
> = {
  Claude: {
    border: 'border-l-orange-400',
    badge:
      'bg-orange-100/90 text-orange-800 dark:bg-orange-950/70 dark:text-orange-300',
    label: 'Claude',
  },
  GPT: {
    border: 'border-l-sky-500',
    badge: 'bg-sky-100/90 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300',
    label: 'GPT',
  },
  Gemini: {
    border: 'border-l-violet-500',
    badge:
      'bg-violet-100/90 text-violet-800 dark:bg-violet-950/70 dark:text-violet-300',
    label: 'Gemini',
  },
  DeepSeek: {
    border: 'border-l-indigo-500',
    badge:
      'bg-indigo-100/90 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300',
    label: 'DeepSeek',
  },
  Other: {
    border: 'border-l-emerald-500',
    badge:
      'bg-emerald-100/90 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300',
    label: 'Model',
  },
}

const chipToneClass: Record<HealthSignalTone, string> = {
  green:
    'bg-emerald-100/80 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  amber:
    'bg-amber-100/85 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  red: 'bg-rose-100/85 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
  neutral: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
}

const railToneClass: Record<HealthSignalTone, string> = {
  green: 'bg-emerald-500/75',
  amber: 'bg-amber-400/85',
  red: 'bg-rose-500/85',
  neutral: 'bg-slate-300 dark:bg-slate-600',
}

function slaTextTone(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return 'text-muted-foreground/70'
  }
  if (rate >= 0.95) return 'text-emerald-600 dark:text-emerald-400'
  if (rate >= 0.7) return 'text-amber-600 dark:text-amber-400'
  return 'text-rose-600 dark:text-rose-400'
}

function slotRailColor(slot: ChannelHealthStatusSlot): string {
  if (slot.attempts <= 0) return 'bg-slate-200/70 dark:bg-slate-700/40'
  if (slot.status === 'outage') return 'bg-rose-500'
  if (slot.rate_limited_429 > 0 || slot.status === 'degraded') {
    return 'bg-amber-400'
  }
  return 'bg-emerald-500/80'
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
  const hovered = hoveredIdx !== null ? slots[hoveredIdx] : null

  return (
    <div
      className='relative'
      style={{ position: 'relative' }}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      {hovered && (
        <div
          style={{ position: 'absolute', bottom: '100%', left: 0 }}
          className='pointer-events-none z-20 mb-1 flex max-w-full items-center gap-1.5 truncate rounded border bg-popover px-2 py-0.5 font-mono text-[10px] text-popover-foreground shadow-sm'
        >
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              hovered.status === 'ok'
                ? 'bg-emerald-500'
                : hovered.status === 'degraded'
                  ? 'bg-amber-400'
                  : hovered.status === 'outage'
                    ? 'bg-rose-500'
                    : 'bg-slate-400'
            )}
          />
          <span>
            {formatStatusSlotRange(
              hovered.bucket_start,
              hovered.bucket_end,
              window
            )}
          </span>
          <span className='font-semibold'>
            {hovered.attempts > 0
              ? formatPercent(hovered.complete_rate)
              : '无流量'}
          </span>
          {hovered.attempts > 0 && (
            <span className='text-muted-foreground'>
              {hovered.attempts}次/{hovered.channel_failures}败
              {hovered.rate_limited_429 > 0
                ? `/429:${hovered.rate_limited_429}`
                : ''}
            </span>
          )}
        </div>
      )}

      <div
        className={cn(
          'flex items-stretch gap-[1px]',
          tall ? 'h-5' : 'h-[16px]'
        )}
        role='img'
        aria-label='时间片 SLA 红绿状态条'
      >
        {slots.length > 0 ? (
          slots.map((slot, index) => {
            const range = formatStatusSlotRange(
              slot.bucket_start,
              slot.bucket_end,
              window
            )
            const label = `${range} ${statusSlotLabel(slot.status)}，完成率 ${formatPercent(slot.complete_rate)}，尝试 ${slot.attempts}，失败 ${slot.channel_failures}`
            const total = Math.max(
              slot.attempts,
              slot.complete_deliveries + slot.channel_failures
            )
            const nonRateFailures = Math.max(
              0,
              slot.channel_failures - slot.rate_limited_429
            )
            const failPct = total > 0 ? (nonRateFailures / total) * 100 : 0
            const ratePct =
              total > 0 ? (slot.rate_limited_429 / total) * 100 : 0
            const okPct =
              total > 0 ? (slot.complete_deliveries / total) * 100 : 0
            const isHovered = hoveredIdx === index

            return (
              <div
                key={slot.bucket_start}
                role='img'
                tabIndex={0}
                aria-label={label}
                title={label}
                onMouseEnter={() => setHoveredIdx(index)}
                onFocus={() => setHoveredIdx(index)}
                onBlur={() => setHoveredIdx(null)}
                style={{ height: tall ? 20 : 16 }}
                className={cn(
                  'flex min-w-[2px] flex-1 flex-col justify-end overflow-hidden rounded-[1px] transition-opacity',
                  slot.attempts <= 0 && 'bg-slate-200/75 dark:bg-slate-700/45',
                  isHovered && 'ring-1 ring-foreground/60'
                )}
              >
                {slot.attempts > 0 && (
                  <>
                    {failPct > 0 && (
                      <span
                        className='w-full bg-rose-500'
                        style={{ height: `${failPct}%` }}
                      />
                    )}
                    {ratePct > 0 && (
                      <span
                        className='w-full bg-amber-400'
                        style={{ height: `${ratePct}%` }}
                      />
                    )}
                    {okPct > 0 && (
                      <span
                        className='w-full bg-emerald-500'
                        style={{ height: `${okPct}%` }}
                      />
                    )}
                  </>
                )}
              </div>
            )
          })
        ) : (
          <div className='h-full w-full rounded-[1px] bg-slate-200/75 dark:bg-slate-700/45' />
        )}
      </div>

      <div className='mt-[2px] flex h-[2px] items-stretch gap-[1px]'>
        {slots.length > 0 ? (
          slots.map((slot) => (
            <span
              key={`rail-${slot.bucket_start}`}
              className={cn(
                'min-w-[2px] flex-1 rounded-[0.5px]',
                slotRailColor(slot)
              )}
            />
          ))
        ) : (
          <span
            className={cn(
              'h-full w-full rounded-full',
              railToneClass[railTone ?? 'neutral']
            )}
          />
        )}
      </div>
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
      <div className='rounded-lg border border-dashed bg-card p-8 text-center text-sm text-muted-foreground'>
        当前筛选条件下暂无匹配的渠道路由
      </div>
    )
  }

  return (
    <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'>
      {routes.map((route) => {
        const family =
          familyStyles[inferModelFamily(route.model, route.provider_preset)]
        const chip = routeStatusChip(route)
        const balance = formatBalanceSummary(route.upstream_balance_snapshot)
        const rightMeta =
          route.p99_latency_ms !== null
            ? `P99 ${formatLatencyMs(route.p99_latency_ms)}`
            : balance
              ? balance
              : route.enabled
                ? `密钥 ${route.keys.healthy}/${route.keys.enabled} · W${route.weight}`
                : '已停用'

        return (
          <article
            key={`${route.route_id}-${route.model}`}
            onClick={() => onSelectChannel(route.channel_id)}
            className={cn(
              'group cursor-pointer rounded-lg border border-l-[3px] bg-card px-3 py-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-accent/20',
              family.border,
              !route.enabled && 'opacity-70'
            )}
          >
            <div className='flex items-center justify-between gap-2'>
              <div className='flex min-w-0 items-center gap-1.5'>
                <span
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-none font-semibold',
                    family.badge
                  )}
                >
                  {family.label}
                </span>
                <span
                  className='truncate font-mono text-[13px] font-semibold text-foreground group-hover:underline'
                  title={route.model}
                >
                  {route.model}
                </span>
              </div>
              <span
                className={cn(
                  'shrink-0 font-mono text-[13px] font-bold tabular-nums',
                  slaTextTone(route.complete_rate)
                )}
              >
                {route.attempts_total > 0
                  ? formatPercent(route.complete_rate)
                  : '—'}
              </span>
            </div>

            <div className='mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground'>
              <div className='flex min-w-0 items-center gap-1'>
                <span className='shrink-0 font-mono text-[10px] font-medium text-foreground/70'>
                  P{route.priority}
                </span>
                <button
                  type='button'
                  className='truncate text-left hover:text-foreground hover:underline'
                  title={route.channel_name}
                  onClick={(event) => {
                    event.stopPropagation()
                    onSelectChannel(route.channel_id)
                  }}
                >
                  {route.channel_name}
                </button>
              </div>
              <span className='shrink-0 font-mono text-[10px] text-muted-foreground'>
                {rightMeta}
              </span>
            </div>

            <div className='mt-2'>
              <ChannelHealthBarcodeStrip
                slots={route.timeline}
                window={window}
                railTone={chip.tone}
              />
            </div>

            <div className='mt-2 flex items-center justify-between gap-2 text-[11px]'>
              <div className='truncate font-mono text-[10.5px] text-muted-foreground'>
                {route.attempts_total > 0 ? (
                  <>
                    <span>{formatCount(route.attempts_total)} 样本</span>
                    <span> · </span>
                    <span
                      className={
                        route.channel_failures_total > 0
                          ? 'font-medium text-rose-600 dark:text-rose-400'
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
                  'shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-none font-medium',
                  chipToneClass[chip.tone]
                )}
              >
                {chip.label}
              </span>
            </div>
          </article>
        )
      })}
    </div>
  )
}
