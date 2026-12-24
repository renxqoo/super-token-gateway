import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { channelHealthApi, channelsApi } from '@/api'
import {
  Activity,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  type ChannelHealthSummaryItem,
  type ChannelTestResult,
  type UpstreamBalanceSnapshot,
} from '@/api/channel-health'
import { type Channel, type ProviderPresetItem } from '@/api/channels'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatBpsMultiplier, formatCurrencyAtoms } from '@/lib/money'
import { BUILTIN_PROVIDER_PRESETS } from '@/lib/provider-presets'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@/components/page/filter-toolbar'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { ChannelDialog } from './channel-dialog'
import { ChannelKeysSheet } from './channel-keys-sheet'

type ChannelTestOutcome =
  | { kind: 'result'; data: ChannelTestResult }
  | { kind: 'error'; message: string; code: string | null }

type ChannelQuickView = 'all' | 'enabled' | 'auto_disabled' | 'cooled' | 'zdr'

function isAutoDisabledOrBroken(
  channel: Channel,
  health?: ChannelHealthSummaryItem
): boolean {
  return (
    !channel.enabled ||
    Boolean(channel.auto_disabled_reason) ||
    health?.status === 'open' ||
    health?.status === 'auto_disabled'
  )
}

function renderBalanceLine(
  snapshot: UpstreamBalanceSnapshot | null | undefined
) {
  if (!snapshot) {
    return (
      <span className='text-[11.5px] text-[var(--text-muted)]'>余额未查询</span>
    )
  }
  if (snapshot.status === 'unsupported') {
    return (
      <span className='text-[11.5px] text-[var(--text-muted)]'>
        不支持余额查询
      </span>
    )
  }
  if (snapshot.status === 'error') {
    return (
      <span
        className='block max-w-44 truncate text-[11.5px] font-medium text-[var(--status-danger)]'
        title={snapshot.error_message ?? '余额查询失败'}
      >
        余额查询失败
        {snapshot.error_message ? `：${snapshot.error_message}` : ''}
      </span>
    )
  }
  if (snapshot.balances.length > 0) {
    return (
      <div
        className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'
        title={`更新于 ${formatDateTime(snapshot.checked_at)}`}
      >
        余额{' '}
        <span className='font-medium text-[var(--text-primary)]'>
          {snapshot.balances
            .map((item) => `${item.total} ${item.currency}`)
            .join(' · ')}
        </span>
      </div>
    )
  }
  if (snapshot.balance !== null) {
    return (
      <div
        className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'
        title={`更新于 ${formatDateTime(snapshot.checked_at)}`}
      >
        余额{' '}
        <span className='font-medium text-[var(--text-primary)]'>
          {snapshot.balance} {snapshot.currency ?? ''}
        </span>
      </div>
    )
  }
  return <span className='text-[11.5px] text-[var(--text-muted)]'>—</span>
}

function renderChannelProbeLine(
  channel: Channel,
  testOutcome: ChannelTestOutcome | undefined,
  health?: ChannelHealthSummaryItem
) {
  if (testOutcome) {
    if (testOutcome.kind === 'error') {
      return (
        <span className='inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-danger)]'>
          <span
            aria-hidden='true'
            className='size-1.5 shrink-0 rounded-full bg-[var(--status-danger)]'
          />
          <span className='max-w-72 truncate'>
            测活异常：{testOutcome.message}
          </span>
        </span>
      )
    }
    if (testOutcome.data.ok) {
      return (
        <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-success)]'>
          <span
            aria-hidden='true'
            className='size-1.5 shrink-0 rounded-full bg-[var(--status-success)]'
          />
          <span>
            测活通过 · HTTP {testOutcome.data.http_status ?? 200} ·{' '}
            {testOutcome.data.latency_ms}ms
            {typeof testOutcome.data.models_count === 'number'
              ? ` · ${testOutcome.data.models_count} 模型`
              : ''}
          </span>
        </span>
      )
    }
    return (
      <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-danger)]'>
        <span
          aria-hidden='true'
          className='size-1.5 shrink-0 rounded-full bg-[var(--status-danger)]'
        />
        <span className='max-w-72 truncate'>
          测活失败（HTTP {testOutcome.data.http_status ?? '—'} ·{' '}
          {testOutcome.data.latency_ms}ms）：
          {testOutcome.data.error_message ??
            testOutcome.data.error_code ??
            '错误'}
        </span>
      </span>
    )
  }

  if (channel.auto_disabled_reason) {
    return (
      <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-danger)]'>
        <span
          aria-hidden='true'
          className='size-1.5 shrink-0 rounded-full bg-[var(--status-danger)]'
        />
        <span>自动停用 · {channel.auto_disabled_reason}</span>
      </span>
    )
  }

  if (health && health.keys.cooled > 0) {
    return (
      <span className='font-mono-tabular inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-warning)]'>
        <span
          aria-hidden='true'
          className='size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]'
        />
        <span>
          冷却密钥 {health.keys.cooled}/{health.keys.enabled}
        </span>
      </span>
    )
  }

  return (
    <span
      className='font-mono-tabular block max-w-xs truncate text-[11.5px] text-[var(--text-muted)]'
      title={channel.base_url}
    >
      {channel.base_url}
    </span>
  )
}

export function ChannelsPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [search, setSearch] = useState('')
  const [quickView, setQuickView] = useState<ChannelQuickView>('all')
  const [presetFilter, setPresetFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Channel | null>(null)
  const [keysChannel, setKeysChannel] = useState<Channel | null>(null)
  const [deleting, setDeleting] = useState<Channel | null>(null)
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null)
  const [refreshingChannelId, setRefreshingChannelId] = useState<string | null>(
    null
  )
  const [testResults, setTestResults] = useState<
    Record<string, ChannelTestOutcome>
  >({})

  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })

  const presetsQuery = useQuery({
    queryKey: ['provider-presets'],
    queryFn: () => channelsApi.listPresets(),
  })

  const healthSummaryQuery = useQuery({
    queryKey: ['admin-channel-health-summary', '1h', undefined],
    queryFn: () => channelHealthApi.getSummary({ window: '1h' }),
    retry: false,
  })

  const presets: readonly ProviderPresetItem[] = useMemo(() => {
    if (presetsQuery.data?.items && presetsQuery.data.items.length > 0) {
      return presetsQuery.data.items
    }
    return BUILTIN_PROVIDER_PRESETS
  }, [presetsQuery.data])

  const presetLabelMap = useMemo(
    () => new Map(presets.map((item) => [item.key, item.display_name])),
    [presets]
  )

  const healthByChannelId = useMemo(
    () =>
      new Map(
        (healthSummaryQuery.data?.items ?? []).map((item) => [
          item.channel_id,
          item,
        ])
      ),
    [healthSummaryQuery.data]
  )

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      channelsApi.update(id, { enabled }),
    onSuccess: () => {
      toast.success('渠道状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => channelsApi.remove(id),
    onSuccess: () => {
      toast.success('渠道已删除')
      setDeleting(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const testMutation = useMutation({
    mutationFn: (channelId: string) => channelHealthApi.testChannel(channelId),
    onMutate: (channelId) => setTestingChannelId(channelId),
    onSuccess: ({ data }, channelId) => {
      setTestResults((prev) => ({
        ...prev,
        [channelId]: { kind: 'result', data },
      }))
      if (data.ok) {
        const modelsPart =
          typeof data.models_count === 'number'
            ? ` · 发现 ${data.models_count} 个模型`
            : ''
        toast.success(
          `渠道连通正常（HTTP ${data.http_status ?? 200} · ${data.latency_ms}ms${modelsPart}）`
        )
      } else {
        toast.error(
          `渠道测活失败（HTTP ${data.http_status ?? '—'}）：${data.error_message ?? data.error_code ?? '未知错误'}`
        )
      }
    },
    onError: (err, channelId) => {
      const info = describeError(err)
      setTestResults((prev) => ({
        ...prev,
        [channelId]: {
          kind: 'error',
          message: info.message,
          code: info.code,
        },
      }))
      toast.error(info.message)
    },
    onSettled: () => setTestingChannelId(null),
  })

  const refreshBalanceMutation = useMutation({
    mutationFn: (channelId: string) =>
      channelHealthApi.refreshBalance(channelId),
    onMutate: (channelId) => setRefreshingChannelId(channelId),
    onSuccess: ({ data }) => {
      if (data.upstream_balance_snapshot.status === 'ok') {
        toast.success('上游余额已刷新')
      } else if (data.upstream_balance_snapshot.status === 'unsupported') {
        toast.info('当前供应商暂不支持上游余额查询')
      } else {
        toast.error(
          data.upstream_balance_snapshot.error_message ?? '上游余额刷新失败'
        )
      }
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
    },
    onError: (err) => toast.error(describeError(err).message),
    onSettled: () => setRefreshingChannelId(null),
  })

  return (
    <PageLayout
      title='渠道与多密钥池'
      description={`统一管理上游供应商渠道（内置 ${presets.length} 个预设）、区域路由策略、软预算熔断与 AES-256-GCM 加密多密钥池。`}
      actions={
        <Button
          onClick={() => {
            setEditing(null)
            setDialogOpen(true)
          }}
        >
          <Plus className='size-4' /> 新建渠道
        </Button>
      }
    >
      <QueryContent query={channelsQuery}>
        {({ items }) => {
          const enabledCount = items.filter((item) => item.enabled).length
          const autoDisabledCount = items.filter((item) =>
            isAutoDisabledOrBroken(item, healthByChannelId.get(item.id))
          ).length
          const cooledCount = items.filter(
            (item) => (healthByChannelId.get(item.id)?.keys.cooled ?? 0) > 0
          ).length
          const zdrCount = items.filter((item) =>
            Boolean(item.routing_policy.zdr)
          ).length

          const availablePresets = Array.from(
            new Set(items.map((item) => item.provider_preset))
          ).sort()

          const quickViews: QuickViewItem[] = [
            {
              key: 'all',
              label: '全部',
              count: items.length,
              tone: 'brand',
              active: quickView === 'all',
              onClick: () => setQuickView('all'),
            },
            {
              key: 'enabled',
              label: '启用中',
              count: enabledCount,
              tone: 'success',
              active: quickView === 'enabled',
              onClick: () => setQuickView('enabled'),
            },
            {
              key: 'auto_disabled',
              label: '自动熔断/停用',
              count: autoDisabledCount,
              tone: 'danger',
              active: quickView === 'auto_disabled',
              onClick: () => setQuickView('auto_disabled'),
            },
            {
              key: 'cooled',
              label: '含冷却密钥',
              count: cooledCount,
              tone: 'warning',
              active: quickView === 'cooled',
              onClick: () => setQuickView('cooled'),
            },
            {
              key: 'zdr',
              label: 'ZDR 合规',
              count: zdrCount,
              tone: 'default',
              active: quickView === 'zdr',
              onClick: () => setQuickView('zdr'),
            },
          ]

          const term = search.trim().toLowerCase()
          const filtered = items.filter((item) => {
            const health = healthByChannelId.get(item.id)
            if (quickView === 'enabled' && !item.enabled) return false
            if (
              quickView === 'auto_disabled' &&
              !isAutoDisabledOrBroken(item, health)
            ) {
              return false
            }
            if (quickView === 'cooled' && (health?.keys.cooled ?? 0) <= 0) {
              return false
            }
            if (quickView === 'zdr' && !item.routing_policy.zdr) return false
            if (
              presetFilter !== 'ALL' &&
              item.provider_preset !== presetFilter
            ) {
              return false
            }
            if (statusFilter === 'enabled' && !item.enabled) return false
            if (statusFilter === 'disabled' && item.enabled) return false
            if (statusFilter === 'zdr' && !item.routing_policy.zdr) return false
            if (
              term &&
              !(
                item.name.toLowerCase().includes(term) ||
                item.provider_preset.toLowerCase().includes(term) ||
                item.base_url.toLowerCase().includes(term) ||
                (presetLabelMap.get(item.provider_preset) ?? '')
                  .toLowerCase()
                  .includes(term)
              )
            ) {
              return false
            }
            return true
          })

          return (
            <div className='space-y-4'>
              <FilterToolbar quickViews={quickViews}>
                <div className='relative min-w-56 flex-1 sm:max-w-xs'>
                  <Search
                    aria-hidden='true'
                    className='pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
                  />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder='按名称、预设或 Base URL 搜索…'
                    aria-label='搜索渠道'
                    className='h-9 bg-[var(--bg-surface)] pl-8.5 text-[12.5px]'
                  />
                </div>
                <Select value={presetFilter} onValueChange={setPresetFilter}>
                  <SelectTrigger
                    aria-label='筛选供应商预设'
                    className='h-9 w-40 bg-[var(--bg-surface)] text-[12.5px]'
                  >
                    <SelectValue placeholder='全部供应商' />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='ALL'>全部供应商</SelectItem>
                    {availablePresets.map((preset) => (
                      <SelectItem key={preset} value={preset}>
                        {presetLabelMap.get(preset) ?? preset}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger
                    aria-label='筛选状态'
                    className='h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
                  >
                    <SelectValue placeholder='全部状态' />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='ALL'>全部状态</SelectItem>
                    <SelectItem value='enabled'>仅启用</SelectItem>
                    <SelectItem value='disabled'>仅停用</SelectItem>
                    <SelectItem value='zdr'>仅 ZDR 合规</SelectItem>
                  </SelectContent>
                </Select>
              </FilterToolbar>

              <DataTableCard
                isEmpty={filtered.length === 0}
                emptyTitle='暂无匹配的渠道'
                emptyDescription={
                  items.length === 0
                    ? '点击右上角「新建渠道」开始接入上游供应商。'
                    : '尝试切换快捷视图或清空搜索关键词。'
                }
                emptyAction={
                  items.length > 0 ? (
                    <Button
                      size='sm'
                      variant='outline'
                      onClick={() => {
                        setQuickView('all')
                        setPresetFilter('ALL')
                        setStatusFilter('ALL')
                        setSearch('')
                      }}
                    >
                      重置筛选
                    </Button>
                  ) : undefined
                }
                countLabel={`显示 ${filtered.length} / 共 ${items.length} 条渠道`}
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
                    {filtered.map((channel) => {
                      const testOutcome = testResults[channel.id]
                      const health = healthByChannelId.get(channel.id)
                      const keyCount = health?.keys.total
                      const budgetCurrency =
                        channel.soft_budget_currency ?? 'USD'
                      const isKeysOpen = keysChannel?.id === channel.id
                      return (
                        <TableRow
                          key={channel.id}
                          data-state={isKeysOpen ? 'selected' : undefined}
                        >
                          <TableCell>
                            <div className='flex items-center gap-2'>
                              <ProviderBadge
                                provider={channel.provider_preset}
                              />
                              <span className='font-semibold text-[var(--text-primary)]'>
                                {channel.name}
                              </span>
                            </div>
                            <div className='mt-1'>
                              {renderChannelProbeLine(
                                channel,
                                testOutcome,
                                health
                              )}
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
                                {formatBpsMultiplier(
                                  channel.cost_multiplier_bps
                                )}
                              </Badge>
                              {channel.routing_policy.zdr && (
                                <Badge variant='brand'>ZDR</Badge>
                              )}
                              {channel.routing_policy.region && (
                                <Badge
                                  variant='outline'
                                  className='font-mono-tabular'
                                >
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
                                {renderBalanceLine(
                                  channel.upstream_balance_snapshot
                                )}
                              </div>
                              <Button
                                type='button'
                                size='icon'
                                variant='ghost'
                                className='size-7 shrink-0 text-[var(--text-muted)]'
                                aria-label={`刷新余额 ${channel.name}`}
                                disabled={refreshingChannelId === channel.id}
                                onClick={() =>
                                  refreshBalanceMutation.mutate(channel.id)
                                }
                              >
                                <RefreshCw
                                  className={cn(
                                    'size-3.5',
                                    refreshingChannelId === channel.id &&
                                      'animate-spin'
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
                                disabled={toggleMutation.isPending}
                                onCheckedChange={(checked) =>
                                  toggleMutation.mutate({
                                    id: channel.id,
                                    enabled: checked,
                                  })
                                }
                              />
                              <StatusBadge
                                domain='enabled'
                                value={channel.enabled}
                                dot
                              />
                            </div>
                          </TableCell>
                          <TableCell className='w-px text-right whitespace-nowrap'>
                            <div className='inline-flex items-center gap-1'>
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                disabled={testingChannelId === channel.id}
                                onClick={() => testMutation.mutate(channel.id)}
                              >
                                <Activity className='size-3.5' />
                                {testingChannelId === channel.id
                                  ? '测试中…'
                                  : '测活'}
                              </Button>
                              <Button
                                type='button'
                                size='sm'
                                variant={isKeysOpen ? 'soft' : 'outline'}
                                onClick={() => setKeysChannel(channel)}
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
                                onClick={() => {
                                  setEditing(channel)
                                  setDialogOpen(true)
                                }}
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
                                onClick={() => setDeleting(channel)}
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
            </div>
          )
        }}
      </QueryContent>

      {dialogOpen && (
        <ChannelDialog
          key={editing?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          channel={editing}
          presets={presets}
        />
      )}

      {keysChannel ? (
        <ChannelKeysSheet
          key={keysChannel.id}
          channel={keysChannel}
          onClose={() => setKeysChannel(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title='删除渠道'
        desc={`确定删除渠道「${deleting?.name ?? ''}」？关联的密钥与模型路由也将被级联移除。`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
      />
    </PageLayout>
  )
}
