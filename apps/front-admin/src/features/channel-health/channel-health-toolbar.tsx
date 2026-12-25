import { cn } from '@gateway/console-ui/lib/utils'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Search } from 'lucide-react'
import {
  type ChannelHealthOverall,
  type ChannelHealthSummaryCounts,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/channel-health'
import {
  formatPercent,
  formatSubsidyLossByCurrency,
  type EffectiveChannelHealthStatus,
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

const FAMILY_LABEL: Record<ModelFamilyKey, string> = {
  Claude: 'Claude',
  GPT: 'GPT',
  Gemini: 'Gemini',
  DeepSeek: 'DeepSeek',
  Other: '其他',
}

function overallRateColor(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return 'text-[var(--text-muted)]'
  }
  if (rate >= 0.95) return 'text-[var(--status-success)]'
  if (rate >= 0.7) return 'text-[var(--status-warning)]'
  return 'text-[var(--status-danger)]'
}

type ChannelHealthToolbarProps = {
  channels: ChannelHealthSummaryItem[]
  totalRoutes: number
  filteredRoutesCount: number
  filteredChannelsCount: number
  sampledCount: number
  verifiedHealthyCount: number
  standbyCount: number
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
  statusFilter: 'ALL' | EffectiveChannelHealthStatus
  sampleFilter: 'ALL' | 'SAMPLED' | 'EMPTY'
  keyword: string
  showDisabled: boolean
  activeTab: 'cards' | 'matrix'
  onFamilyFilterChange: (next: 'ALL' | ModelFamilyKey) => void
  onPresetFilterChange: (next: string) => void
  onChannelFilterChange: (next: string) => void
  onModelChange: (next: string | undefined) => void
  onStatusFilterChange: (next: 'ALL' | EffectiveChannelHealthStatus) => void
  onSampleFilterChange: (next: 'ALL' | 'SAMPLED' | 'EMPTY') => void
  onWindowChange: (next: ChannelHealthWindow) => void
  onKeywordChange: (next: string) => void
  onShowDisabledChange: (next: boolean) => void
}

export function ChannelHealthToolbar({
  channels,
  totalRoutes,
  filteredRoutesCount,
  filteredChannelsCount,
  sampledCount,
  verifiedHealthyCount,
  standbyCount,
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
  activeTab,
  onFamilyFilterChange,
  onPresetFilterChange,
  onChannelFilterChange,
  onModelChange,
  onStatusFilterChange,
  onSampleFilterChange,
  onWindowChange,
  onKeywordChange,
  onShowDisabledChange,
}: ChannelHealthToolbarProps) {
  const activeWindowLabel =
    CHANNEL_HEALTH_WINDOWS.find((w) => w.value === activeWindow)?.label ??
    '近 1 小时'

  return (
    <div className='space-y-3.5'>
      <div className='token-well flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-5 py-3'>
        <div className='font-mono-tabular flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]'>
          <span>
            {channels.length} 渠道 · {totalRoutes} 路由
          </span>
          <span className='text-[12px] font-normal text-[var(--text-muted)]'>
            ({sampledCount} 有样本)
          </span>
        </div>

        <div className='hidden h-4 w-px bg-[var(--border-subtle)] sm:block' />

        <div className='flex items-center gap-2 text-[13px]'>
          <span className='text-[var(--text-muted)]'>完成率</span>
          <span
            className={cn(
              'font-kpi-tabular text-[15px] font-bold',
              overallRateColor(overall?.complete_rate)
            )}
          >
            {formatPercent(overall?.complete_rate ?? null)}
          </span>
        </div>

        <div className='hidden h-4 w-px bg-[var(--border-subtle)] md:block' />

        <div className='flex flex-wrap items-center gap-4 text-[12.5px]'>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-full bg-[var(--status-success)]'
            />
            <span className='text-[var(--text-secondary)]'>有样本健康</span>
            <strong className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
              {verifiedHealthyCount}
            </strong>
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-full bg-[var(--brand-border)]'
            />
            <span className='text-[var(--text-secondary)]'>无样本待命</span>
            <strong className='font-mono-tabular font-semibold text-[var(--text-secondary)]'>
              {standbyCount}
            </strong>
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-full bg-[var(--status-warning)]'
            />
            <span className='text-[var(--text-secondary)]'>降级</span>
            <strong className='font-mono-tabular font-semibold text-[var(--status-warning)]'>
              {counts.degraded}
            </strong>
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-full bg-[var(--status-danger)]'
            />
            <span className='text-[var(--text-secondary)]'>熔断</span>
            <strong className='font-mono-tabular font-semibold text-[var(--status-danger)]'>
              {counts.open}
            </strong>
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-full bg-[var(--text-muted)]'
            />
            <span className='text-[var(--text-secondary)]'>摘流</span>
            <strong className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
              {counts.draining + counts.deweighted}
            </strong>
          </span>
        </div>

        <div className='hidden h-4 w-px bg-[var(--border-subtle)] xl:block' />

        <div className='font-mono-tabular flex flex-wrap items-center gap-2.5 text-[12.5px] text-[var(--text-secondary)]'>
          <span>
            切出{' '}
            <strong className='font-semibold text-[var(--text-primary)]'>
              {overall?.failover_out_total ?? 0}
            </strong>
          </span>
          <span className='text-[var(--border-strong)]'>·</span>
          <span>
            429{' '}
            <strong className='font-semibold text-[var(--status-warning)]'>
              {overall?.rate_limited_429 ?? 0}
            </strong>
          </span>
          <span className='text-[var(--border-strong)]'>·</span>
          <span>
            补贴{' '}
            <strong className='font-semibold text-[var(--text-primary)]'>
              {formatSubsidyLossByCurrency(overall?.subsidy_loss_by_currency)}
            </strong>
          </span>
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div
          className='flex flex-wrap items-center gap-2'
          role='group'
          aria-label='模型家族筛选'
        >
          <button
            type='button'
            aria-pressed={familyFilter === 'ALL'}
            onClick={() => onFamilyFilterChange('ALL')}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] transition-colors',
              familyFilter === 'ALL'
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
            )}
          >
            <span>全部</span>{' '}
            <span className='font-mono-tabular text-[11.5px] opacity-80'>
              {totalRoutes}
            </span>
          </button>
          {FAMILY_ORDER.filter((key) => familyCounts[key] > 0).map((key) => (
            <button
              key={key}
              type='button'
              aria-pressed={familyFilter === key}
              onClick={() =>
                onFamilyFilterChange(familyFilter === key ? 'ALL' : key)
              }
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] transition-colors',
                familyFilter === key
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
              )}
            >
              <span>{FAMILY_LABEL[key]}</span>{' '}
              <span className='font-mono-tabular text-[11.5px] opacity-75'>
                {familyCounts[key]}
              </span>
            </button>
          ))}
        </div>

        <div className='flex flex-wrap items-center gap-3.5 text-[12px] text-[var(--text-muted)]'>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-[2px] bg-[#10b981]'
            />
            成功
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-[2px] bg-[#f59e0b]'
            />
            限流429
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-[2px] bg-[#e11d48]'
            />
            失败
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <span
              aria-hidden='true'
              className='size-2 rounded-[2px] bg-[var(--border-subtle)]'
            />
            无流量
          </span>
          <span className='font-mono-tabular hidden border-l border-[var(--border-subtle)] pl-3 text-[11.5px] md:inline'>
            {activeTab === 'cards'
              ? `${filteredRoutesCount} / ${totalRoutes} 路由`
              : `${filteredChannelsCount} / ${channels.length} 渠道`}{' '}
            · {activeWindowLabel}
          </span>
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5'>
        <div className='flex flex-wrap items-center gap-2'>
          <Select value={presetFilter} onValueChange={onPresetFilterChange}>
            <SelectTrigger
              size='sm'
              className='h-8 w-36 bg-[var(--bg-surface)] text-[12px]'
              aria-label='供应商预设筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>供应商: 全部</SelectItem>
              {presetOptions.map((preset) => (
                <SelectItem key={preset} value={preset}>
                  {preset}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={channelFilter} onValueChange={onChannelFilterChange}>
            <SelectTrigger
              size='sm'
              className='h-8 w-40 bg-[var(--bg-surface)] text-[12px]'
              aria-label='渠道筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>渠道: 全部</SelectItem>
              {channels.map((ch) => (
                <SelectItem key={ch.channel_id} value={ch.channel_id}>
                  {ch.channel_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={searchModel ?? 'ALL'}
            onValueChange={(next) =>
              onModelChange(next === 'ALL' ? undefined : next)
            }
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-40 bg-[var(--bg-surface)] text-[12px]'
              aria-label='按模型筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>模型: 全部</SelectItem>
              {modelOptions.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={statusFilter}
            onValueChange={(v) =>
              onStatusFilterChange(v as 'ALL' | EffectiveChannelHealthStatus)
            }
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-36 bg-[var(--bg-surface)] text-[12px]'
              aria-label='实时状态筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>状态: 全部</SelectItem>
              <SelectItem value='healthy'>有样本健康</SelectItem>
              <SelectItem value='standby'>无样本待命</SelectItem>
              <SelectItem value='degraded'>部分冷却 / 降级</SelectItem>
              <SelectItem value='open'>熔断中</SelectItem>
              <SelectItem value='draining'>摘流中</SelectItem>
              <SelectItem value='disabled'>已停用</SelectItem>
              <SelectItem value='auto_disabled'>自动停用</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={sampleFilter}
            onValueChange={(v) =>
              onSampleFilterChange(v as 'ALL' | 'SAMPLED' | 'EMPTY')
            }
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-32 bg-[var(--bg-surface)] text-[12px]'
              aria-label='样本状态筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>样本: 全部</SelectItem>
              <SelectItem value='SAMPLED'>仅有样本</SelectItem>
              <SelectItem value='EMPTY'>仅无样本</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={activeWindow}
            onValueChange={(v) => onWindowChange(v as ChannelHealthWindow)}
          >
            <SelectTrigger
              size='sm'
              className='h-8 w-36 bg-[var(--bg-surface)] text-[12px]'
              aria-label='统计窗口'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CHANNEL_HEALTH_WINDOWS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  时间窗: {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='flex flex-wrap items-center gap-3'>
          <div className='relative w-56'>
            <Search
              aria-hidden='true'
              className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
            />
            <Input
              aria-label='搜索渠道或模型'
              placeholder='搜索模型 ID 或渠道…'
              className='h-8 bg-[var(--bg-surface)] pl-8 text-[12px]'
              value={keyword}
              onChange={(e) => onKeywordChange(e.target.value)}
            />
          </div>
          <label className='inline-flex cursor-pointer items-center gap-2 text-[12.5px] whitespace-nowrap text-[var(--text-secondary)] select-none'>
            <input
              type='checkbox'
              className='size-4 cursor-pointer rounded border-[var(--border-strong)] accent-[var(--brand-primary)]'
              checked={showDisabled}
              onChange={(e) => onShowDisabledChange(e.target.checked)}
            />
            <span>显示停用</span>
          </label>
        </div>
      </div>
    </div>
  )
}
