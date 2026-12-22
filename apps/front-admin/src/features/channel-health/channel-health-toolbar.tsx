import {
  type ChannelHealthOverall,
  type ChannelHealthStatus,
  type ChannelHealthSummaryCounts,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/channel-health'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  formatPercent,
  formatSubsidyLossByCurrency,
  type ModelFamilyKey,
} from './channel-health-format'

const CHANNEL_HEALTH_WINDOWS: {
  value: ChannelHealthWindow
  label: string
}[] = [
  { value: '15m', label: '近 15 分钟' },
  { value: '1h', label: '近 1 小时' },
  { value: '6h', label: '近 6 小时' },
  { value: '24h', label: '近 24 小时' },
  { value: '7d', label: '近 7 天' },
]

const FAMILY_ORDER: ModelFamilyKey[] = [
  'Claude',
  'GPT',
  'Gemini',
  'DeepSeek',
  'Other',
]

const FAMILY_PILL_TONE: Record<ModelFamilyKey, string> = {
  Claude:
    'bg-orange-100/90 text-orange-800 hover:bg-orange-200/80 dark:bg-orange-950/70 dark:text-orange-200',
  GPT: 'bg-sky-100/90 text-sky-800 hover:bg-sky-200/80 dark:bg-sky-950/70 dark:text-sky-200',
  Gemini:
    'bg-violet-100/90 text-violet-800 hover:bg-violet-200/80 dark:bg-violet-950/70 dark:text-violet-200',
  DeepSeek:
    'bg-indigo-100/90 text-indigo-800 hover:bg-indigo-200/80 dark:bg-indigo-950/70 dark:text-indigo-200',
  Other:
    'bg-emerald-100/90 text-emerald-800 hover:bg-emerald-200/80 dark:bg-emerald-950/70 dark:text-emerald-200',
}

const FAMILY_LABEL: Record<ModelFamilyKey, string> = {
  Claude: 'Claude',
  GPT: 'GPT',
  Gemini: 'Gemini',
  DeepSeek: 'DeepSeek',
  Other: '其他',
}

type ChannelHealthToolbarProps = {
  channels: ChannelHealthSummaryItem[]
  totalRoutes: number
  filteredRoutesCount: number
  filteredChannelsCount: number
  sampledCount: number
  counts: ChannelHealthSummaryCounts
  overall?: ChannelHealthOverall
  familyCounts: Record<ModelFamilyKey, number>
  presetOptions: string[]
  modelOptions: string[]
  activeWindow: ChannelHealthWindow
  searchModel?: string
  familyFilter: 'ALL' | ModelFamilyKey
  presetFilter: string
  channelFilter: string
  statusFilter: 'ALL' | ChannelHealthStatus
  sampleFilter: 'ALL' | 'SAMPLED' | 'EMPTY'
  keyword: string
  showDisabled: boolean
  viewMode: 'cards' | 'table'
  onFamilyFilterChange: (next: 'ALL' | ModelFamilyKey) => void
  onPresetFilterChange: (next: string) => void
  onChannelFilterChange: (next: string) => void
  onModelChange: (next: string | undefined) => void
  onStatusFilterChange: (next: 'ALL' | ChannelHealthStatus) => void
  onSampleFilterChange: (next: 'ALL' | 'SAMPLED' | 'EMPTY') => void
  onWindowChange: (next: ChannelHealthWindow) => void
  onKeywordChange: (next: string) => void
  onShowDisabledChange: (next: boolean) => void
  onViewModeChange: (next: 'cards' | 'table') => void
}

export function ChannelHealthToolbar({
  channels,
  totalRoutes,
  filteredRoutesCount,
  filteredChannelsCount,
  sampledCount,
  counts,
  overall,
  familyCounts,
  presetOptions,
  modelOptions,
  activeWindow,
  searchModel,
  familyFilter,
  presetFilter,
  channelFilter,
  statusFilter,
  sampleFilter,
  keyword,
  showDisabled,
  viewMode,
  onFamilyFilterChange,
  onPresetFilterChange,
  onChannelFilterChange,
  onModelChange,
  onStatusFilterChange,
  onSampleFilterChange,
  onWindowChange,
  onKeywordChange,
  onShowDisabledChange,
  onViewModeChange,
}: ChannelHealthToolbarProps) {
  const activeWindowLabel =
    CHANNEL_HEALTH_WINDOWS.find((w) => w.value === activeWindow)?.label ??
    '近 1 小时'

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
        <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground'>
          <span>
            <strong className='font-semibold text-foreground'>
              {channels.length}
            </strong>{' '}
            渠道
          </span>
          <span>
            <strong className='font-semibold text-foreground'>
              {totalRoutes}
            </strong>{' '}
            条路由
          </span>
          <span>
            <strong className='font-semibold text-foreground'>
              {sampledCount}
            </strong>{' '}
            条有样本
          </span>
          <span>
            完成率{' '}
            <strong className='font-mono font-semibold text-foreground'>
              {formatPercent(overall?.complete_rate ?? null)}
            </strong>
          </span>
          <span>
            健康{' '}
            <strong className='text-emerald-600 dark:text-emerald-400'>
              {counts.healthy}
            </strong>
            {' · '}降级{' '}
            <strong className='text-amber-600 dark:text-amber-400'>
              {counts.degraded}
            </strong>
            {' · '}熔断{' '}
            <strong className='text-rose-600 dark:text-rose-400'>
              {counts.open}
            </strong>
            {' · '}摘流/调权{' '}
            <strong className='text-foreground'>
              {counts.draining + counts.deweighted}
            </strong>
          </span>
          <span className='font-mono'>
            切出 {overall?.failover_out_total ?? 0} · 429{' '}
            {overall?.rate_limited_429 ?? 0} · 补贴{' '}
            {formatSubsidyLossByCurrency(overall?.subsidy_loss_by_currency)}
          </span>
        </div>

        <div
          className='flex flex-wrap items-center gap-1.5'
          role='group'
          aria-label='模型家族筛选'
        >
          <button
            type='button'
            onClick={() => onFamilyFilterChange('ALL')}
            className={cn(
              'rounded-md px-2 py-1 text-xs font-medium transition-colors',
              familyFilter === 'ALL'
                ? 'bg-foreground text-background'
                : 'bg-muted text-muted-foreground hover:text-foreground'
            )}
          >
            全部 {totalRoutes}
          </button>
          {FAMILY_ORDER.filter((key) => familyCounts[key] > 0).map((key) => (
            <button
              key={key}
              type='button'
              onClick={() =>
                onFamilyFilterChange(familyFilter === key ? 'ALL' : key)
              }
              className={cn(
                'rounded-md px-2 py-1 text-xs font-medium transition-colors',
                familyFilter === key
                  ? 'bg-foreground text-background'
                  : FAMILY_PILL_TONE[key]
              )}
            >
              {FAMILY_LABEL[key]} {familyCounts[key]}
            </button>
          ))}
        </div>
      </div>

      <div className='grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-7'>
        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            供应商预设
          </label>
          <Select value={presetFilter} onValueChange={onPresetFilterChange}>
            <SelectTrigger
              size='sm'
              className='h-8 w-full text-xs'
              aria-label='供应商预设筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部供应商</SelectItem>
              {presetOptions.map((preset) => (
                <SelectItem key={preset} value={preset}>
                  {preset}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            渠道
          </label>
          <Select value={channelFilter} onValueChange={onChannelFilterChange}>
            <SelectTrigger
              size='sm'
              className='h-8 w-full text-xs'
              aria-label='渠道筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部渠道</SelectItem>
              {channels.map((ch) => (
                <SelectItem key={ch.channel_id} value={ch.channel_id}>
                  {ch.channel_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            模型
          </label>
          <Select
            value={searchModel ?? 'ALL'}
            onValueChange={(next) =>
              onModelChange(next === 'ALL' ? undefined : next)
            }
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-full text-xs'
              aria-label='按模型筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部模型</SelectItem>
              {modelOptions.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            实时状态
          </label>
          <Select
            value={statusFilter}
            onValueChange={(v) =>
              onStatusFilterChange(v as 'ALL' | ChannelHealthStatus)
            }
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-full text-xs'
              aria-label='实时状态筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部状态</SelectItem>
              <SelectItem value='healthy'>健康</SelectItem>
              <SelectItem value='degraded'>部分冷却 / 降级</SelectItem>
              <SelectItem value='open'>熔断中</SelectItem>
              <SelectItem value='draining'>摘流中</SelectItem>
              <SelectItem value='disabled'>已停用</SelectItem>
              <SelectItem value='auto_disabled'>自动停用</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            样本
          </label>
          <Select
            value={sampleFilter}
            onValueChange={(v) =>
              onSampleFilterChange(v as 'ALL' | 'SAMPLED' | 'EMPTY')
            }
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-full text-xs'
              aria-label='样本状态筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部样本状态</SelectItem>
              <SelectItem value='SAMPLED'>仅有样本</SelectItem>
              <SelectItem value='EMPTY'>仅无样本</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            统计窗口
          </label>
          <Select
            value={activeWindow}
            onValueChange={(v) => onWindowChange(v as ChannelHealthWindow)}
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-full text-xs'
              aria-label='统计窗口'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CHANNEL_HEALTH_WINDOWS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='space-y-1'>
          <label className='block text-[11px] text-muted-foreground'>
            搜索
          </label>
          <Input
            aria-label='搜索渠道或模型'
            placeholder='渠道、模型或预设'
            className='h-8 text-xs'
            value={keyword}
            onChange={(e) => onKeywordChange(e.target.value)}
          />
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-2 border-y py-1.5 text-xs text-muted-foreground'>
        <div>
          显示{' '}
          <span className='font-mono font-medium text-foreground'>
            {viewMode === 'cards'
              ? `${filteredRoutesCount} / ${totalRoutes}`
              : `${filteredChannelsCount} / ${channels.length}`}
          </span>{' '}
          {viewMode === 'cards' ? '条路由' : '个渠道'} · {activeWindowLabel}
        </div>

        <div className='flex flex-wrap items-center gap-3 text-[11px]'>
          <span className='font-mono font-semibold text-foreground'>
            {activeWindow}
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-[2px] bg-emerald-500' />
            成功
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-[2px] bg-rose-500' />
            失败
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-[2px] bg-amber-400' />
            限流(429)
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-[2px] bg-slate-200 dark:bg-slate-700' />
            无流量
          </span>
          <span className='hidden border-l pl-2.5 text-muted-foreground md:inline'>
            下沿：时间片实时轨
          </span>
        </div>

        <div className='flex items-center gap-3'>
          <label className='inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground'>
            <input
              type='checkbox'
              className='size-3.5 rounded accent-foreground'
              checked={showDisabled}
              onChange={(e) => onShowDisabledChange(e.target.checked)}
            />
            显示停用
          </label>

          <div
            className='inline-flex items-center rounded-md border bg-muted/60 p-0.5'
            role='group'
            aria-label='视图切换'
          >
            <button
              type='button'
              aria-pressed={viewMode === 'cards'}
              onClick={() => onViewModeChange('cards')}
              className={cn(
                'rounded px-2.5 py-0.5 text-xs font-medium transition-colors',
                viewMode === 'cards'
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              卡片
            </button>
            <button
              type='button'
              aria-pressed={viewMode === 'table'}
              onClick={() => onViewModeChange('table')}
              className={cn(
                'rounded px-2.5 py-0.5 text-xs font-medium transition-colors',
                viewMode === 'table'
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              表格
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
