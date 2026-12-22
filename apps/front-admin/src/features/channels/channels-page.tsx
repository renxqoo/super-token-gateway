import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { channelHealthApi, channelsApi } from '@/api'
import {
  Activity,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  type ChannelTestResult,
  type UpstreamBalanceSnapshot,
} from '@/api/channel-health'
import { type Channel, type ProviderPresetItem } from '@/api/channels'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatBpsMultiplier, formatCurrencyAtoms } from '@/lib/money'
import { BUILTIN_PROVIDER_PRESETS } from '@/lib/provider-presets'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { ChannelDialog } from './channel-dialog'
import { ChannelKeysSheet } from './channel-keys-sheet'

type ChannelTestOutcome =
  | { kind: 'result'; data: ChannelTestResult }
  | { kind: 'error'; message: string; code: string | null }

function renderBalanceCell(
  snapshot: UpstreamBalanceSnapshot | null | undefined
) {
  if (!snapshot) {
    return <span className='text-xs text-muted-foreground'>未查询</span>
  }
  if (snapshot.status === 'unsupported') {
    return <Badge variant='outline'>不支持查询</Badge>
  }
  if (snapshot.status === 'error') {
    return (
      <div className='space-y-0.5'>
        <Badge variant='destructive' className='text-[11px]'>
          查询失败
        </Badge>
        {snapshot.error_message && (
          <div className='max-w-44 truncate text-[11px] text-destructive'>
            {snapshot.error_message}
          </div>
        )}
      </div>
    )
  }
  if (snapshot.balances.length > 0) {
    return (
      <div className='space-y-0.5 text-xs tabular-nums'>
        {snapshot.balances.map((item) => (
          <div key={item.currency} className='font-mono font-medium'>
            {item.total} {item.currency}
          </div>
        ))}
        <div className='text-[11px] text-muted-foreground'>
          {formatDateTime(snapshot.checked_at)}
        </div>
      </div>
    )
  }
  if (snapshot.balance !== null) {
    return (
      <div className='space-y-0.5 text-xs tabular-nums'>
        <div className='font-mono font-medium'>
          {snapshot.balance} {snapshot.currency ?? ''}
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {formatDateTime(snapshot.checked_at)}
        </div>
      </div>
    )
  }
  return <span className='text-xs text-muted-foreground'>—</span>
}

export function ChannelsPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [search, setSearch] = useState('')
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

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      channelsApi.update(id, { enabled }),
    onSuccess: () => {
      toast.success('渠道状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => channelsApi.remove(id),
    onSuccess: () => {
      toast.success('渠道已删除')
      setDeleting(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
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
      description={`管理上游供应商渠道（内置 ${presets.length} 个预设）、一键连通测活、上游余额探针、多币种软预算与加密多密钥池。`}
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
      <div className='flex flex-wrap items-center gap-3'>
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder='按名称、预设或 Base URL 筛选…'
          className='max-w-sm'
        />
      </div>

      <QueryContent query={channelsQuery}>
        {({ items }) => {
          const term = search.trim().toLowerCase()
          const filtered = term
            ? items.filter(
                (item) =>
                  item.name.toLowerCase().includes(term) ||
                  item.provider_preset.toLowerCase().includes(term) ||
                  item.base_url.toLowerCase().includes(term)
              )
            : items

          if (filtered.length === 0) {
            return (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的渠道，点击右上角「新建渠道」开始接入上游供应商。
              </div>
            )
          }

          return (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>渠道名称 / 地址</TableHead>
                    <TableHead>供应商预设</TableHead>
                    <TableHead>策略与倍率</TableHead>
                    <TableHead>软预算</TableHead>
                    <TableHead>上游余额</TableHead>
                    <TableHead>优先级 / 权重</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((channel) => {
                    const testOutcome = testResults[channel.id]
                    const budgetCurrency = channel.soft_budget_currency ?? 'USD'
                    return (
                      <TableRow key={channel.id}>
                        <TableCell>
                          <div className='font-medium'>{channel.name}</div>
                          <div className='max-w-xs truncate font-mono text-xs text-muted-foreground'>
                            {channel.base_url}
                          </div>
                          {channel.auto_disabled_reason && (
                            <Badge
                              variant='destructive'
                              className='mt-1 text-[11px]'
                            >
                              自动停用：{channel.auto_disabled_reason}
                            </Badge>
                          )}
                          {testOutcome && (
                            <div className='mt-1 text-xs'>
                              {testOutcome.kind === 'error' ? (
                                <Badge
                                  variant='destructive'
                                  className='text-[11px]'
                                >
                                  测活异常：{testOutcome.message}
                                </Badge>
                              ) : testOutcome.data.ok ? (
                                <Badge
                                  variant='outline'
                                  className='border-emerald-600/30 bg-emerald-500/10 font-mono text-[11px] text-emerald-800 dark:text-emerald-300'
                                >
                                  测活通过 · HTTP{' '}
                                  {testOutcome.data.http_status ?? 200} ·{' '}
                                  {testOutcome.data.latency_ms}ms
                                  {typeof testOutcome.data.models_count ===
                                  'number'
                                    ? ` · ${testOutcome.data.models_count} 模型`
                                    : ''}
                                </Badge>
                              ) : (
                                <Badge
                                  variant='destructive'
                                  className='text-[11px]'
                                >
                                  测活失败（HTTP{' '}
                                  {testOutcome.data.http_status ?? '—'} ·{' '}
                                  {testOutcome.data.latency_ms}ms）：
                                  {testOutcome.data.error_message ??
                                    testOutcome.data.error_code ??
                                    '错误'}
                                </Badge>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant='secondary'>
                            {presetLabelMap.get(channel.provider_preset) ??
                              channel.provider_preset}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-1'>
                            <Badge
                              variant='outline'
                              className='font-mono text-xs'
                            >
                              {formatBpsMultiplier(channel.cost_multiplier_bps)}
                            </Badge>
                            {channel.routing_policy.zdr && (
                              <Badge variant='outline' className='text-xs'>
                                ZDR
                              </Badge>
                            )}
                            {channel.routing_policy.region && (
                              <Badge variant='outline' className='text-xs'>
                                {channel.routing_policy.region}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className='text-sm tabular-nums'>
                          {channel.soft_budget_usd_atoms ? (
                            <span>
                              {formatCurrencyAtoms(
                                channel.soft_budget_usd_atoms,
                                budgetCurrency,
                                { registry }
                              )}{' '}
                              <span className='text-xs text-muted-foreground'>
                                /
                                {channel.soft_budget_window === 'DAILY'
                                  ? '日'
                                  : '月'}
                              </span>
                            </span>
                          ) : (
                            <span className='text-muted-foreground'>不限</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className='flex items-start gap-1.5'>
                            <div>
                              {renderBalanceCell(
                                channel.upstream_balance_snapshot
                              )}
                            </div>
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              className='size-7 shrink-0'
                              aria-label={`刷新余额 ${channel.name}`}
                              disabled={refreshingChannelId === channel.id}
                              onClick={() =>
                                refreshBalanceMutation.mutate(channel.id)
                              }
                            >
                              <RefreshCw
                                className={
                                  refreshingChannelId === channel.id
                                    ? 'size-3.5 animate-spin'
                                    : 'size-3.5'
                                }
                              />
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell className='font-mono text-xs tabular-nums'>
                          P{channel.priority} / W{channel.weight}
                        </TableCell>
                        <TableCell>
                          <div className='flex items-center gap-2'>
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
                            />
                          </div>
                        </TableCell>
                        <TableCell className='text-right'>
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
                                : '一键测试'}
                            </Button>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setKeysChannel(channel)}
                            >
                              <KeyRound className='size-3.5' /> 密钥池
                            </Button>
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              aria-label={`编辑渠道 ${channel.name}`}
                              onClick={() => {
                                setEditing(channel)
                                setDialogOpen(true)
                              }}
                            >
                              <Pencil className='size-4' />
                            </Button>
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              aria-label={`删除渠道 ${channel.name}`}
                              onClick={() => setDeleting(channel)}
                            >
                              <Trash2 className='size-4 text-destructive' />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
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
