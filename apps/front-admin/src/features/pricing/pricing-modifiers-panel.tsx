import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, channelsApi, opsApi, pricingApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import {
  type ModifierKind,
  type ModifierLayer,
  type TimeWindow,
} from '@gateway/kernel'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  type PricingModifierMatch,
  type PricingModifierView,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import {
  formatMinuteOfDay,
  formatRationalDisplay,
  formatTimeWindowsSummary,
} from '@/lib/pricing'
import { StatusBadge } from '@/components/display/status-badge'
import { PricingModifierDialog } from './pricing-modifier-dialog'

function formatMatchSummary(match: PricingModifierMatch): string[] {
  const badges: string[] = []
  if (match.side) badges.push(`侧别:${match.side}`)
  if (match.currency) badges.push(`币种:${match.currency}`)
  if (match.model) badges.push(`模型:${match.model}`)
  if (match.operation) badges.push(`操作:${match.operation}`)
  if (match.execution_mode) badges.push(`mode=${match.execution_mode}`)
  if (match.organization_id || match.billing_account_id) badges.push('定向组织')
  if (match.channel_id) badges.push('定向渠道')
  if (match.customer_group_id) badges.push(`客户组:${match.customer_group_id}`)
  return badges.length > 0 ? badges : ['全局匹配']
}

const STACKING_META: Record<
  string,
  { label: string; variant: 'success' | 'warning' | 'info' | 'secondary' }
> = {
  MULTIPLY: { label: '累乘叠加 MULTIPLY', variant: 'success' },
  BEST_FOR_CUSTOMER: { label: '客户最优 BEST', variant: 'info' },
  EXCLUSIVE: { label: '独占 EXCLUSIVE', variant: 'warning' },
}

function TimeWindowRibbon({
  windows,
  kind,
}: {
  windows: readonly TimeWindow[]
  kind: ModifierKind
}) {
  if (windows.length === 0) {
    return (
      <div className='w-64 space-y-1.5'>
        <div className='font-mono-tabular flex items-center justify-between text-[11px] text-[var(--text-secondary)]'>
          <span>全天 00:00–24:00</span>
          <span className='text-[var(--text-muted)]'>全局生效</span>
        </div>
        <div className='relative h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'>
          <div
            className={cn(
              'absolute inset-0 rounded-full',
              kind === 'EXACT_RATE_CARD'
                ? 'bg-[var(--status-success)]'
                : 'bg-[var(--chart-series-2)]'
            )}
          />
        </div>
      </div>
    )
  }

  const primaryTz = windows[0]?.timezone ?? 'UTC'
  const rangeLabel = windows
    .map(
      (tw) =>
        `${formatMinuteOfDay(tw.start_minute)}–${formatMinuteOfDay(tw.end_minute)}`
    )
    .join(' / ')

  return (
    <div className='w-64 space-y-1.5' title={formatTimeWindowsSummary(windows)}>
      <div className='font-mono-tabular flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]'>
        <span className='truncate'>{rangeLabel}</span>
        <span className='shrink-0 text-[var(--text-muted)]'>{primaryTz}</span>
      </div>
      <div className='relative h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'>
        {windows.map((tw, idx) => {
          const leftPct = (Math.max(0, tw.start_minute) / 1440) * 100
          const widthPct =
            (Math.max(15, tw.end_minute - tw.start_minute) / 1440) * 100
          return (
            <div
              key={`${tw.timezone}-${tw.start_minute}-${tw.end_minute}-${idx}`}
              className='absolute inset-y-0 rounded-full bg-[var(--brand-primary)]'
              style={{
                left: `${leftPct}%`,
                width: `${Math.min(100 - leftPct, widthPct)}%`,
              }}
            />
          )
        })}
      </div>
    </div>
  )
}

export function PricingModifiersPanel() {
  const queryClient = useQueryClient()
  const [layerFilter, setLayerFilter] = useState<'all' | ModifierLayer>('all')
  const [kindFilter, setKindFilter] = useState<'all' | ModifierKind>('all')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<PricingModifierView | null>(null)
  const [deleting, setDeleting] = useState<PricingModifierView | null>(null)

  const modifiersQuery = useQuery({
    queryKey: ['admin-pricing-modifiers', layerFilter, kindFilter],
    queryFn: () =>
      pricingApi.listModifiers({
        ...(layerFilter !== 'all' ? { layer: layerFilter } : {}),
        ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
      }),
  })

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const orgsQuery = useQuery({
    queryKey: ['admin-orgs-selector', ''],
    queryFn: () => opsApi.listOrgs({ limit: 100 }),
    staleTime: 30_000,
  })
  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })
  const versionsQuery = useQuery({
    queryKey: ['admin-pricing-versions', 'select-all'],
    queryFn: () =>
      pricingApi.listPriceVersions({
        latest_only: false,
        include_override_cards: true,
        limit: 200,
      }),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      pricingApi.updateModifier(id, { enabled }),
    onSuccess: () => {
      toast.success('调价规则状态已更新')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-modifiers'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => pricingApi.deleteModifier(id),
    onSuccess: () => {
      toast.success('调价规则已删除')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-modifiers'],
      })
      setDeleting(null)
    },
    onError: (err) => {
      toast.error(describeError(err).message)
      setDeleting(null)
    },
  })

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <Button
            onClick={() => {
              setEditing(null)
              setDialogOpen(true)
            }}
          >
            <Plus className='size-4' /> 新建调价规则
          </Button>
        }
      >
        <Select
          value={layerFilter}
          onValueChange={(value) =>
            setLayerFilter(value as 'all' | ModifierLayer)
          }
        >
          <SelectTrigger
            className='w-auto min-w-44 bg-[var(--bg-surface)]'
            aria-label='按层级筛选调价规则'
          >
            <SelectValue placeholder='全部层级' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部层级 (PRODUCT / COMMERCIAL)</SelectItem>
            <SelectItem value='PRODUCT'>产品层 (PRODUCT)</SelectItem>
            <SelectItem value='COMMERCIAL'>商业层 (COMMERCIAL)</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={kindFilter}
          onValueChange={(value) =>
            setKindFilter(value as 'all' | ModifierKind)
          }
        >
          <SelectTrigger
            className='w-auto min-w-52 bg-[var(--bg-surface)]'
            aria-label='按类型筛选调价规则'
          >
            <SelectValue placeholder='全部类型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>
              全部类型 (MULTIPLIER / EXACT_RATE_CARD)
            </SelectItem>
            <SelectItem value='MULTIPLIER'>倍率调价 (MULTIPLIER)</SelectItem>
            <SelectItem value='EXACT_RATE_CARD'>
              切换价卡 (EXACT_RATE_CARD)
            </SelectItem>
          </SelectContent>
        </Select>
      </FilterToolbar>

      <QueryContent query={modifiersQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无峰谷或调价规则'
            emptyDescription='点击右上角「新建调价规则」可一键应用 DeepSeek 闲时五折、夜间八折或 Batch 折扣模板。'
            footerLeft={<span>24h 峰谷时间窗 · 精确有理数倍率</span>}
            countLabel={`共 ${items.length} 条调价规则`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>规则名称 & 层级</TableHead>
                  <TableHead>24h 生效时间窗</TableHead>
                  <TableHead>调价方式与精确倍率</TableHead>
                  <TableHead>叠加策略</TableHead>
                  <TableHead>启用</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const stackingMeta = STACKING_META[item.stacking] ?? {
                    label: item.stacking,
                    variant: 'secondary' as const,
                  }
                  const matchBadges = formatMatchSummary(item.match)
                  const multText =
                    item.kind === 'MULTIPLIER' &&
                    item.multiplier_numerator &&
                    item.multiplier_denominator
                      ? (() => {
                          const fmt = formatRationalDisplay(
                            item.multiplier_numerator,
                            item.multiplier_denominator
                          )
                          return `${fmt.decimal}x (${fmt.fraction})`
                        })()
                      : null
                  return (
                    <TableRow key={item.id} className='h-[68px]'>
                      <TableCell className='py-3.5'>
                        <div className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                          {item.name}
                        </div>
                        <div className='mt-1.5 flex flex-wrap items-center gap-1.5'>
                          <StatusBadge
                            domain='modifierLayer'
                            value={item.layer}
                          />
                          <span className='font-mono-tabular rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]'>
                            P{item.priority}
                          </span>
                          {matchBadges.slice(0, 3).map((label) => (
                            <span
                              key={label}
                              className='font-mono-tabular rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-[11px] whitespace-nowrap text-[var(--text-muted)]'
                            >
                              {label}
                            </span>
                          ))}
                          {matchBadges.length > 3 && (
                            <span className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                              +{matchBadges.length - 3}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell className='py-3.5'>
                        <TimeWindowRibbon
                          windows={item.time_windows}
                          kind={item.kind}
                        />
                      </TableCell>

                      <TableCell className='py-3.5'>
                        {multText ? (
                          <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap text-[var(--brand-on-soft)]'>
                            {multText}
                          </span>
                        ) : (
                          <div className='flex flex-col gap-1'>
                            <span className='font-mono-tabular inline-flex w-fit items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                              EXACT_RATE_CARD
                            </span>
                            <span className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                              价卡{' '}
                              {item.rate_card_price_version_id?.slice(0, 8) ??
                                '—'}
                            </span>
                          </div>
                        )}
                      </TableCell>

                      <TableCell className='py-3.5'>
                        <Badge
                          variant={stackingMeta.variant}
                          className='font-mono-tabular text-[11.5px] font-medium'
                        >
                          {stackingMeta.label}
                        </Badge>
                      </TableCell>

                      <TableCell className='py-3.5'>
                        <Switch
                          aria-label={`切换调价规则 ${item.name} 状态`}
                          checked={item.enabled}
                          disabled={toggleMutation.isPending}
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              id: item.id,
                              enabled: checked,
                            })
                          }
                        />
                      </TableCell>

                      <TableCell className='w-px py-3.5 text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1'>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={`编辑调价规则 ${item.name}`}
                            onClick={() => {
                              setEditing(item)
                              setDialogOpen(true)
                            }}
                          >
                            <Pencil className='size-4' />
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                            aria-label={`删除调价规则 ${item.name}`}
                            onClick={() => setDeleting(item)}
                          >
                            <Trash2 className='size-4' />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {dialogOpen && (
        <PricingModifierDialog
          key={editing?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          modifier={editing}
          models={modelsQuery.data?.items ?? []}
          orgs={orgsQuery.data?.items ?? []}
          channels={channelsQuery.data?.items ?? []}
          priceVersions={versionsQuery.data?.items ?? []}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`删除调价规则：${deleting?.name ?? ''}`}
        desc='删除后新请求将立即停止匹配该规则，历史账单不受影响。'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.id)
        }}
      />
    </div>
  )
}
