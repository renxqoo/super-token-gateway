import {
  formatBpsMultiplier,
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Activity, KeyRound, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { type ChannelHealthSummaryItem } from '@/api/channel-health'
import { type Channel } from '@/api/channels'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ChannelBalanceLine,
  ChannelProbeLine,
  type ChannelTestOutcome,
} from './channel-table-cells'

export function ChannelsTable({
  items,
  totalCount,
  registry,
  presetLabelMap,
  healthByChannelId,
  testResults,
  keysChannelId,
  testingChannelIds,
  refreshingChannelIds,
  togglePending,
  onResetFilters,
  onRefreshBalance,
  onToggleChannel,
  onTestChannel,
  onOpenKeys,
  onEditChannel,
  onDeleteChannel,
}: {
  items: readonly Channel[]
  totalCount: number
  registry: CurrencyRegistry
  presetLabelMap: ReadonlyMap<string, string>
  healthByChannelId: ReadonlyMap<string, ChannelHealthSummaryItem>
  testResults: Readonly<Record<string, ChannelTestOutcome>>
  keysChannelId: string | null
  testingChannelIds: ReadonlySet<string>
  refreshingChannelIds: ReadonlySet<string>
  togglePending: boolean
  onResetFilters: () => void
  onRefreshBalance: (channelId: string) => void
  onToggleChannel: (channelId: string, enabled: boolean) => void
  onTestChannel: (channelId: string) => void
  onOpenKeys: (channelId: string) => void
  onEditChannel: (channel: Channel) => void
  onDeleteChannel: (channel: Channel) => void
}) {
  return (
    <DataTableCard
      isEmpty={items.length === 0}
      emptyTitle='暂无匹配的渠道'
      emptyDescription={
        totalCount === 0
          ? '点击右上角「新建渠道」开始接入上游供应商。'
          : '尝试切换快捷视图或清空搜索关键词。'
      }
      emptyAction={
        totalCount > 0 ? (
          <Button size='sm' variant='outline' onClick={onResetFilters}>
            重置筛选
          </Button>
        ) : undefined
      }
      countLabel={`显示 ${items.length} / 共 ${totalCount} 条渠道`}
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>渠道名称 / 测活状态</TableHead>
            <TableHead>供应商预设</TableHead>
            <TableHead>策略与倍率</TableHead>
            <TableHead>软预算 / 上游余额</TableHead>
            <TableHead>优先级 / 状态</TableHead>
            <TableHead className='w-px text-right'>操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((channel) => {
            const testOutcome = testResults[channel.id]
            const health = healthByChannelId.get(channel.id)
            const keyCount = health?.keys.total
            const budgetCurrency = channel.soft_budget_currency ?? 'USD'
            const isKeysOpen = keysChannelId === channel.id
            const isTesting = testingChannelIds.has(channel.id)
            const isRefreshing = refreshingChannelIds.has(channel.id)
            return (
              <TableRow
                key={channel.id}
                data-state={isKeysOpen ? 'selected' : undefined}
              >
                <TableCell>
                  <div className='flex items-center gap-2'>
                    <ProviderBadge provider={channel.provider_preset} />
                    <span className='font-semibold text-[var(--text-primary)]'>
                      {channel.name}
                    </span>
                  </div>
                  <div className='mt-1'>
                    <ChannelProbeLine
                      channel={channel}
                      testOutcome={testOutcome}
                      health={health}
                    />
                  </div>
                </TableCell>
                <TableCell className='whitespace-nowrap'>
                  <Badge variant='secondary'>
                    {presetLabelMap.get(channel.provider_preset) ??
                      channel.provider_preset}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className='flex flex-wrap items-center gap-1.5'>
                    <Badge
                      variant='outline'
                      className='font-mono-tabular text-[11.5px]'
                    >
                      {formatBpsMultiplier(channel.cost_multiplier_bps)}
                    </Badge>
                    {channel.routing_policy.zdr && (
                      <Badge variant='brand'>ZDR</Badge>
                    )}
                    {channel.routing_policy.region && (
                      <Badge variant='outline' className='font-mono-tabular'>
                        {channel.routing_policy.region}
                      </Badge>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  <div className='inline-flex items-center gap-2'>
                    <div className='min-w-0 space-y-0.5'>
                      <div className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]'>
                        {channel.soft_budget_usd_atoms ? (
                          <>
                            {formatCurrencyAtoms(
                              channel.soft_budget_usd_atoms,
                              budgetCurrency,
                              { registry }
                            )}
                            <span className='text-[11.5px] font-normal text-[var(--text-muted)]'>
                              /
                              {channel.soft_budget_window === 'DAILY'
                                ? '日'
                                : '月'}
                            </span>
                          </>
                        ) : (
                          <span className='font-normal text-[var(--text-muted)]'>
                            预算不限
                          </span>
                        )}
                      </div>
                      <ChannelBalanceLine
                        snapshot={channel.upstream_balance_snapshot}
                      />
                    </div>
                    <Button
                      type='button'
                      size='icon'
                      variant='ghost'
                      className='size-7 shrink-0 text-[var(--text-muted)]'
                      aria-label={`刷新余额 ${channel.name}`}
                      disabled={isRefreshing}
                      onClick={() => onRefreshBalance(channel.id)}
                    >
                      <RefreshCw
                        className={cn(
                          'size-3.5',
                          isRefreshing && 'animate-spin'
                        )}
                      />
                    </Button>
                  </div>
                </TableCell>
                <TableCell className='whitespace-nowrap'>
                  <div className='flex items-center gap-2.5'>
                    <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-secondary)]'>
                      P{channel.priority} / W{channel.weight}
                    </span>
                    <Switch
                      aria-label={`切换渠道 ${channel.name} 启用状态`}
                      checked={channel.enabled}
                      disabled={togglePending}
                      onCheckedChange={(checked) =>
                        onToggleChannel(channel.id, checked)
                      }
                    />
                    <StatusBadge domain='enabled' value={channel.enabled} dot />
                  </div>
                </TableCell>
                <TableCell className='w-px text-right whitespace-nowrap'>
                  <div className='inline-flex items-center gap-1'>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={isTesting}
                      onClick={() => onTestChannel(channel.id)}
                    >
                      <Activity className='size-3.5' />
                      {isTesting ? '测试中…' : '测活'}
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant={isKeysOpen ? 'soft' : 'outline'}
                      onClick={() => onOpenKeys(channel.id)}
                    >
                      <KeyRound className='size-3.5' />
                      {typeof keyCount === 'number'
                        ? `密钥池 (${keyCount})`
                        : '密钥池'}
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      aria-label={`编辑渠道 ${channel.name}`}
                      onClick={() => onEditChannel(channel)}
                    >
                      <Pencil className='size-3.5' />
                      编辑
                    </Button>
                    <Button
                      type='button'
                      size='icon'
                      variant='ghost'
                      className='size-8 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                      aria-label={`删除渠道 ${channel.name}`}
                      onClick={() => onDeleteChannel(channel)}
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
  )
}
